#!/usr/bin/python3
"""Turn a project into a finished video.

export(project, analysis, out, say, quality="draft|final", start=None, end=None, cancelled=None, what="vlog") -> path

`what` is "vlog" (montages marked "front", then the intro, then the vlog) or the id of one montage.
`say(msg, pct)` gets pct from 0 to 100. `cancelled` is a function returning True, or a threading.Event;
when it trips, every child process is stopped, temporary files go, and Cancelled is raised.
The source is only ever read. An existing file is never replaced: the returned path may end in " (2)".

How it works: the sound is cut first, counted in samples from the start so it can't drift, and music and
effects are laid over it. Graphics and captions are drawn by graphics.mjs as transparent pictures. Short ffmpeg
jobs then grade each group of kept pieces, add what goes on top, and feed raw frames, one after another, to a
single encoder. Stretches with nothing on top skip that step completely.
"""
import array, audioop, bisect, ctypes, errno, json, math, os, re, shutil, signal, subprocess, sys, tempfile, threading, time, uuid
from fractions import Fraction

HERE = os.path.dirname(os.path.abspath(__file__))
RATE, FRAME = 48000, 8              # audio samples per second, bytes per stereo 32-bit sample
JOIN = 240                          # 5 ms fade on each side of a cut
RAMP = 480                          # volume changes ease over 10 ms either side
DB_MIN, DB_MAX = -40.0, 20.0        # limits on the total volume change at any moment, after adding up overlaps
RECORDS = os.path.join(HERE, "cache", ".exports")   # one note per running export, so a crash can be tidied up
MARKER = ".vlog-studio-export"
SWS = "flags=bicubic+accurate_rnd+full_chroma_int+full_chroma_inp"
GRADE_KEYS = ("exposure", "contrast", "highlights", "shadows", "warmth", "tint", "saturation", "vibrance", "fade", "denoise", "strength")


class ExportError(Exception):
    """Something the person should read; the message is in plain words."""


class Cancelled(ExportError):
    pass


def tool(name):
    for p in (shutil.which(name), "/opt/homebrew/bin/" + name, "/usr/local/bin/" + name):
        if p and os.path.exists(p):
            return p
    raise ExportError("%s is not installed on this Mac." % name)


# ---------- planning (pure functions) ----------

def probe(path):
    if not os.path.isfile(path):
        raise ExportError("Can't find the video: %s" % path)
    r = subprocess.run([tool("ffprobe"), "-v", "error", "-show_streams", "-show_format", "-of", "json", path], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    info = json.loads(r.stdout or b"{}")
    streams = info.get("streams", [])
    v = next((s for s in streams if s.get("codec_type") == "video" and not s.get("disposition", {}).get("attached_pic")), None)
    if not v:
        raise ExportError("There is no picture in %s" % os.path.basename(path))
    real, avg = (Fraction(v.get(k)) if v.get(k, "0/0")[-2:] != "/0" else Fraction(0) for k in ("r_frame_rate", "avg_frame_rate"))
    fps = real if 0 < real <= 120 and (not avg or abs(real - avg) / real < 0.02) else avg or Fraction(30)
    if fps != real:                 # uneven phone footage: settle on the nearest normal rate
        usual = [Fraction(24000, 1001), Fraction(24), Fraction(25), Fraction(30000, 1001), Fraction(30), Fraction(50), Fraction(60000, 1001), Fraction(60)]
        near = min(usual, key=lambda f: abs(f - fps))
        fps = real if real in usual and avg * 2 > real > avg else near if abs(near - fps) / fps < 0.05 else fps
    duration = float(v.get("duration") or info.get("format", {}).get("duration") or 0)
    w, h = v["width"], v["height"]
    sar = v.get("sample_aspect_ratio", "1:1").split(":")
    if len(sar) == 2 and sar[0] not in ("0", "N/A") and sar[0] != sar[1]:
        w = int(round(w * int(sar[0]) / float(sar[1])))
    turn = next((int(d["rotation"]) for d in v.get("side_data_list", []) if "rotation" in d), 0)
    if turn % 180:
        w, h = h, w
    return {"fps": fps, "duration": duration, "frames": int(round(duration * fps)), "width": w, "height": h, "pix_fmt": v.get("pix_fmt"),
            "video": v["index"], "audio": next((s["index"] for s in streams if s.get("codec_type") == "audio"), None),
            "mono": next((s.get("channels") == 1 for s in streams if s.get("codec_type") == "audio"), False),
            # Untagged video: Safari and Chrome read small pictures the old TV way (601) and everything else as HD (709). Measured in both.
            "matrix": {"smpte170m": "bt601", "bt470bg": "bt601", "bt2020nc": "bt2020", "bt709": "bt709"}.get(
                v.get("color_space"), "bt601" if v.get("color_space", "unknown") == "unknown" and v["width"] < 720 and v["height"] <= 576 else "bt709"),
            "range": "pc" if v.get("color_range") == "pc" else "tv", "streams": streams, "hdr": v.get("color_transfer") in ("smpte2084", "arib-std-b67")}


def refuse_hdr(info, path):
    if info["hdr"]:
        raise ExportError("\u201c%s\u201d is an HDR video, and Vlog Studio can't get its colors right. Export a standard (SDR) copy from iMovie or Final Cut and use that. "
                          "To avoid this next time, turn off HDR Video on your iPhone in Settings > Camera > Record Video." % os.path.basename(path))


def number(v, default):
    try:
        v = float(v)
        return v if math.isfinite(v) else default
    except (TypeError, ValueError):
        return default


def clean_grade(g):
    g = g or {}
    return tuple(max(0 if k in ("denoise", "strength") else -100, min(100, number(g.get(k), 100 if k == "strength" else 0))) for k in GRADE_KEYS)


def neutral(grade):
    return grade[-1] == 0 or not any(grade[:9])


def to_frame(t, fps):
    return int(math.floor(float(t) * fps + 0.5))


def plan(project, analysis, fps, total, start=None, end=None):
    """Kept pieces as [first frame, end frame, grade], in order; neighbours with the same grade are joined."""
    lo = 0 if start is None else max(0, to_frame(start, fps))
    hi = total if end is None else min(total, to_frame(end, fps))
    if hi <= lo:
        raise ExportError("That part of the video is empty. Pick an end that comes after the start.")
    keep, at = [], lo
    for a, b in sorted((to_frame(c["start"], fps), to_frame(c["end"], fps)) for c in project.get("cuts") or []):
        if b <= at or b <= a:
            continue
        if a >= hi:
            break
        if a > at:
            keep.append((at, a))
        at = b
    if at < hi:
        keep.append((at, hi))
    if not keep:
        raise ExportError("Everything here is cut, so there is nothing to export.")
    return graded(keep, project, analysis, fps)


def graded(keep, project, analysis, fps):
    """Split stretches of source frames wherever the color changes."""
    base, own = clean_grade(project.get("grade")), project.get("shot_grades") or {}
    marks = [(0, base)]
    for s in sorted(analysis.get("shots") or [], key=lambda s: s["start"]):
        marks.append((to_frame(s["start"], fps), clean_grade(own[s["id"]]) if own.get(s["id"]) else base))
    starts, pieces = [m[0] for m in marks], []
    for a, b in keep:
        while a < b:
            i = max(0, bisect.bisect_right(starts, a) - 1)
            stop = min(b, starts[i + 1]) if i + 1 < len(marks) else b
            if pieces and pieces[-1][1] == a and pieces[-1][2] == marks[i][1]:
                pieces[-1][1] = stop
            else:
                pieces.append([a, stop, marks[i][1]])
            a = stop
    return pieces


def runs_of(pieces):
    """Stretches of source with nothing removed inside: [first, end, first output frame]."""
    runs, out = [], 0
    for a, b, _ in pieces:
        if runs and runs[-1][1] == a:
            runs[-1][1] = b
        else:
            runs.append([a, b, out])
        out += b - a
    return runs


def groups_of(pieces, fps, cues=(), seconds=40, most=12, out=0, before=None):
    """Split the work into ffmpeg jobs: pieces close together, all graded or all untouched, and never more than
    `seconds` of source or `most` things on top each. Long pieces are divided at exact frames. `cues` are
    [first, end) output frames of what goes on top; `before` is the piece that came just before these."""
    groups, span = [], int(seconds * fps)
    def crowded(at):                # first output frame that would need one thing too many
        live = sorted(c[0] for c in cues if c[1] > at)
        return live[most] if len(live) > most and live[most] > at else float("inf")
    for a, b, grade in pieces:
        while a < b:
            g = groups[-1] if groups else None
            if (g and 0 <= a - g["pieces"][-1][1] <= 2 * fps and b - g["pieces"][0][0] <= span and len(g["pieces"]) < 24
                    and neutral(grade) == neutral(g["pieces"][0][2]) and out + b - a <= g["stop"]):
                g["pieces"].append([a, b, grade])
                out += b - a
                before = [a, b, grade]
                break
            stop = crowded(out)
            n = min(b - a, span, stop - out)
            # carrying on mid-shot: replay a second first, so the denoiser is already settled
            warm = min(30, before[1] - before[0]) if before and before[1] == a and before[2] == grade and grade[9] else 0
            groups.append({"pieces": [[a, a + n, grade]], "out": out, "stop": stop, "warm": warm})
            before = [a, a + n, grade]
            a, out = a + n, out + n
    return groups


def frames_before(runs, f):
    """How many kept frames come before source frame f."""
    i = bisect.bisect_right([r[0] for r in runs], f) - 1
    return 0 if i < 0 else runs[i][2] + min(f, runs[i][1]) - runs[i][0]


def source_at(runs, n):
    """The source frame shown at output frame n."""
    i = bisect.bisect_right([r[2] for r in runs], n) - 1
    return runs[i][0] + n - runs[i][2]


# ---------- running things ----------

class Job:
    """Child processes for one export, stopped together."""

    def __init__(self, work, cancelled):
        self.work, self.children = work, []
        self.stop = cancelled.is_set if hasattr(cancelled, "is_set") else cancelled or (lambda: False)

    def check(self):
        if self.stop():
            raise Cancelled("Export cancelled.")

    def spawn(self, args, **kw):
        self.check()
        log = tempfile.TemporaryFile()
        p = subprocess.Popen(args, cwd=self.work, stderr=log, stdin=kw.pop("stdin", subprocess.DEVNULL), **kw)   # same process group: stopping the group stops these too
        p.log = log
        self.children.append(p)
        return p

    def error(self, p, what):
        p.log.seek(0)
        lines = [l for l in p.log.read().decode("utf-8", "replace").strip().splitlines() if l.strip()]
        return ExportError("%s (%s)" % (what, lines[-1][-300:] if lines else "stopped with code %s" % p.returncode))

    def wait(self, p, what, others=()):
        while p.poll() is None:
            self.check()
            for o, msg in others:
                if o.poll() not in (None, 0):
                    raise self.error(o, msg)
            time.sleep(0.03)
        if p.returncode:
            self.check()            # stopped on purpose, not broken
            for o, msg in others:   # a dead encoder breaks the decoder's pipe: blame the right one
                time.sleep(0.2)
                if o.poll() not in (None, 0):
                    raise self.error(o, msg)
            raise self.error(p, what)
        self.children.remove(p)
        p.log.close()

    def run(self, args, what, **kw):
        self.wait(self.spawn(args, **kw), what)

    def close(self):
        for p in self.children:
            if p.poll() is None:
                p.kill()
        for p in self.children:
            p.wait()
            p.log.close()
            if p.stdout:
                p.stdout.close()
        self.children = []
        self.close_chrome()

    def close_chrome(self):
        """Chrome quits when graphics.mjs goes away. Wait for that, and make sure."""
        try:
            with open(os.path.join(self.work, "chrome.pid")) as f:
                pid, profile = f.read().split("\n")
            pid = int(pid)
        except (OSError, ValueError):
            return
        for i in range(60):
            ps = subprocess.run(["/bin/ps", "-p", str(pid), "-o", "command="], stdout=subprocess.PIPE).stdout.decode("utf-8", "replace")
            if profile not in ps:       # gone, or the number now belongs to someone else
                return
            if i == 30:
                os.kill(pid, signal.SIGKILL)
            time.sleep(0.1)


# ---------- sound ----------

def sample_at(frame, fps):
    return int((frame * RATE * fps.denominator * 2 + fps.numerator) // (2 * fps.numerator))


def volume_spans(changes, lo, hi):
    """[(from, to, gain before, gain after)] covering lo..hi in source samples. Overlapping changes add up, within DB_MIN..DB_MAX."""
    marks = sorted({lo, hi} | {min(hi, max(lo, x)) for a, b, _ in changes for x in (a, b)})
    flat = []
    for a, b in zip(marks, marks[1:]):
        gain = 10 ** (max(DB_MIN, min(DB_MAX, sum(d for s, e, d in changes if s <= a and b <= e))) / 20)
        if flat and abs(flat[-1][2] - gain) < 1e-9:
            flat[-1][1] = b
        else:
            flat.append([a, b, gain])
    spans, at = [], lo
    for i, (a, b, g) in enumerate(flat):
        nxt = flat[i + 1] if i + 1 < len(flat) else None
        ease = min(RAMP, (b - a) // 2, (nxt[1] - nxt[0]) // 2) if nxt else 0
        if b - ease > at:
            spans.append((at, b - ease, g, g))
        if ease:
            spans.append((b - ease, b + ease, g, nxt[2]))
        at = b + ease
    return spans


def copy_sound(src, dst, base, first, count, spans, fade_in, fade_out, job):
    """Copy `count` samples from source sample `first`, applying volume and the tiny fades at cuts."""
    last = first + count
    edges = {first, last}
    if fade_in: edges.add(min(last, first + JOIN))
    if fade_out: edges.add(max(first, last - JOIN))
    for a, b, _, _ in spans:
        edges.update(x for x in (a, b) if first < x < last)
    edges = sorted(edges)
    si = 0
    for a, b in zip(edges, edges[1:]):
        while si + 1 < len(spans) and spans[si][1] <= a:
            si += 1
        s0, s1, g0, g1 = spans[si]
        fading = (fade_in and a < first + JOIN) or (fade_out and b > last - JOIN)
        at = a
        while at < b:
            n = min(b - at, RATE * 4)
            src.seek((at - base) * FRAME)
            data = src.read(n * FRAME)
            data += b"\0" * (n * FRAME - len(data))
            if fading or g0 != g1:
                buf = array.array("i", data)
                for i in range(n):
                    p = at + i
                    g = g0 + (g1 - g0) * (p - s0) / (s1 - s0) if g0 != g1 else g0
                    if fade_in: g *= min(1.0, (p - first) / JOIN)
                    if fade_out: g *= min(1.0, (last - 1 - p) / JOIN)
                    buf[2 * i] = int(buf[2 * i] * g); buf[2 * i + 1] = int(buf[2 * i + 1] * g)
                data = buf.tobytes()
            elif g0 != 1:
                data = audioop.mul(data, 4, g0)
            dst.write(data)
            at += n
        job.check()


def decode_sound(job, path, info, name, head, start=0.0, length=None):
    """Stereo 32-bit sound, turned down by `head` dB so boosts can't clip before the limiter."""
    full = os.path.join(job.work, name)
    if info["audio"] is None:
        open(full, "wb").close()    # copy_sound pads with silence
        return full
    args = [tool("ffmpeg"), "-v", "error", "-nostdin"]
    if start: args += ["-ss", "%.6f" % start]
    if length: args += ["-t", "%.6f" % length]
    both = "pan=stereo|c0=c0|c1=c0," if info["mono"] else ""       # ffmpeg's own mono to stereo is 3 dB quieter
    job.run(args + ["-i", path, "-map", "0:%d" % info["audio"], "-af", both + "aresample=%d:async=1:first_pts=0,volume=%.4fdB:precision=double" % (RATE, -head),
                    "-ac", "2", "-f", "s32le", name], "Couldn't read the sound")
    return full


def kit(path):
    """A sound inside kit/, or a file the person picked."""
    if os.path.isabs(path):
        full = path
    else:
        root = os.path.realpath(os.path.join(HERE, "kit"))
        full = os.path.realpath(os.path.join(root, path[4:] if path.startswith("kit/") else path))
        if not full.startswith(root + os.sep):
            raise ExportError("That sound isn't in the kit: %s" % path)
    if not os.path.isfile(full):
        raise ExportError("Can't find the sound \u201c%s\u201d. Pick it again or remove it." % os.path.basename(path))
    return full


def probe_sound(path):
    r = subprocess.run([tool("ffprobe"), "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=index,channels", "-of", "json", path], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    found = json.loads(r.stdout or b"{}").get("streams") or []
    if not found:
        raise ExportError("There is no sound in \u201c%s\u201d." % os.path.basename(path))
    return {"audio": found[0]["index"], "mono": found[0].get("channels") == 1}


def lay_sound(track, dst, at, count, curve, job, skip=0):
    """Mix a decoded track into `dst` at output sample `at`, following `curve` ([[sample from `at`, gain], ...]).
    `skip` leaves out the beginning. A track that runs out starts again when it has a whole curve to fill."""
    size = os.path.getsize(track.name) // FRAME
    if not size:
        return
    dst.seek(0, 2)
    count = min(count, dst.tell() // FRAME - at)
    for (a, g0), (b, g1) in zip(curve, curve[1:]):
        a, b = max(0, int(a)), min(count, int(b))
        step = 120 if g0 != g1 else RATE * 4        # slopes move in 2.5 ms steps, far too fine to hear
        n0, n1 = a, max(b, a + 1)
        while a < b:
            pos = (a + skip) % size
            n = min(step, b - a, size - pos)
            g = g0 + (g1 - g0) * (a + n / 2 - n0) / (n1 - n0)
            if g > 0:
                track.seek(pos * FRAME)
                new = audioop.mul(track.read(n * FRAME), 4, g)
                dst.seek((at + a) * FRAME)
                old = dst.read(len(new))
                dst.seek((at + a) * FRAME)
                dst.write(audioop.add(old, new[:len(old)], 4))
            a += n
        job.check()


# ---------- picture ----------

def between(ranges):
    return "+".join("between(n,%d,%d)" % (a, b - 1) for a, b in ranges)


def camera(moves):
    """ffmpeg settings for a zoom, from [[scale, x, y]] per frame. The point x,y stays put; edges never show."""
    cut = [1 - 1 / max(1.0, m[0]) for m in moves]       # how much of the width is out of view, and how much of it on the left and top
    values = [(u, u * m[1], u * m[2]) for u, m in zip(cut, moves)]
    knots, i = [0], 0                   # straight lines that stay within a hundredth of a percent of the real curve
    while i < len(values) - 1:
        j = i + 1
        while j + 1 < len(values) and all(abs(a + (b - a) * (k - i) / (j + 1 - i) - v) < 1e-4 for k in range(i + 1, j + 1) for a, b, v in zip(values[i], values[j + 1], values[k])):
            j += 1
        knots.append(j)
        i = j
    def expr(c, lo, hi):
        if hi - lo <= 1:
            a, b = knots[lo], knots[min(hi, len(knots) - 1)]
            p, q = values[a][c], values[b][c]
            return "%.6f" % p if a == b or p == q else "(%.6f+%.8f*(on-%d))" % (p, (q - p) / (b - a), a + 1)
        mid = (lo + hi) // 2
        return "if(lt(on,%d),%s,%s)" % (knots[mid] + 1, expr(c, lo, mid), expr(c, mid, hi))
    u, x, y = (expr(c, 0, max(1, len(knots) - 1)) for c in range(3))
    left, top, right, bottom = "W*%s" % x, "H*%s" % y, "W*(1+%s-%s)" % (x, u), "H*(1+%s-%s)" % (y, u)
    return "perspective=x0='%s':y0='%s':x1='%s':y1='%s':x2='%s':y2='%s':x3='%s':y3='%s':interpolation=cubic:eval=frame" % (left, top, right, top, left, bottom, right, bottom)


def decoder_args(source, info, group, size, luts, layers=(), hold=0, moves=None):
    """One ffmpeg job: seek, keep the wanted frames, denoise, grade, zoom, add what goes on top, write raw frames.
    layers: [{"files", "first", "at", "n", "x", "y"}]: pictures numbered from `first`, shown for `n` frames from `at`.
    hold: show the group's single frame for this many frames instead."""
    fps, (w, h), pieces = info["fps"], size, group["pieces"]
    warm, count = group["warm"], hold or sum(b - a for a, b, _ in pieces)
    first = pieces[0][0] - warm
    rate = "%d/%d" % (fps.numerator, fps.denominator)
    args = [tool("ffmpeg"), "-v", "error", "-nostdin"]
    if first:                       # keep what comes before the seek point: in uneven footage that frame may still be showing
        args += ["-noaccurate_seek", "-ss", "%.6f" % float(first / fps)]
    args += ["-i", source]
    chain = ["fps=%s:start_time=0" % rate]      # time 0 is `first`; earlier frames only fill in until the next one
    runs = runs_of(pieces)
    if len(runs) > 1:
        chain.append("select='%s'" % between([(a - first - (warm if i == 0 else 0), b - first) for i, (a, b, _) in enumerate(runs)]))
    chain.append("setpts=N/(%s*TB)" % rate)
    noise, looks, at = {}, {}, 0
    for a, b, g in pieces:
        d = round(g[9] / 100 * g[10] / 100, 3)
        for key, box in ((d, noise), (g, looks)):
            box.setdefault(key, []).append((at, at + b - a))
        at += b - a
    for d, where in noise.items():
        if d:
            chain.append("hqdn3d=%.3f:%.3f:%.3f:%.3f:enable='%s'" % (5 * d, 4 * d, 8 * d, 6 * d, between([(a + warm if a else 0, b + warm) for a, b in where])))
    if warm:
        chain.append("trim=start_frame=%d,setpts=N/(%s*TB)" % (warm, rate))
    into = "in_color_matrix=%s:in_range=%s" % (info["matrix"], info["range"])
    busy = bool(layers or moves)                # work at full color detail while something is placed or moved
    kind = "yuv444p" if busy else "yuv420p"
    if not neutral(pieces[0][2]):
        chain.append("scale=%d:%d:%s:%s,format=gbrp16le" % (w, h, into, SWS))
        for g, where in looks.items():
            chain.append("lut3d=%s:interp=tetrahedral:enable='%s'" % (luts[g], between(where)))
        chain.append("scale=out_color_matrix=bt709:out_range=tv:%s,format=%s" % (SWS, kind))
    elif (w, h) != (info["width"], info["height"]) or info["pix_fmt"] != kind or info["matrix"] != "bt709" or info["range"] != "tv":
        chain.append("scale=%d:%d:%s:out_color_matrix=bt709:out_range=tv:%s,format=%s" % (w, h, into, SWS, kind))
    if hold:
        chain.append("trim=end_frame=1,tpad=stop=%d:stop_mode=clone" % hold)
    else:
        chain.append("tpad=stop=5:stop_mode=clone")  # a file can end a frame or two before it says it does
    if moves:
        chain.append(camera(moves))
    graph, tag = "[0:%d]%s[v0]" % (info["video"], ",".join(chain)), "v0"
    for i, l in enumerate(layers):
        args += ["-framerate", rate, "-start_number", str(l["first"]), "-i", l["files"]]
        graph += ";[%d:v]trim=end_frame=%d,scale=out_color_matrix=bt709:out_range=tv:%s,format=yuva444p,setpts=(N+%d)/(%s*TB)[p%d]" % (i + 1, l["n"], SWS, l["at"], rate, i)
        graph += ";[%s][p%d]overlay=%d:%d:format=yuv444:eof_action=pass:enable='between(n,%d,%d)'[v%d]" % (tag, i, l["x"], l["y"], l["at"], l["at"] + l["n"] - 1, i + 1)
        tag = "v%d" % (i + 1)
    graph += ";[%s]%sformat=nv12[out]" % (tag, "scale=in_color_matrix=bt709:in_range=tv:out_color_matrix=bt709:out_range=tv:%s," % SWS if busy else "")
    return args + ["-filter_complex", graph, "-map", "[out]", "-frames:v", str(count), "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1"]


def intro_args(path, info, fps, size, frames):
    w, h = size
    graph = ("fps=%d/%d:start_time=0,scale=%d:%d:force_original_aspect_ratio=decrease:force_divisible_by=2:in_color_matrix=%s:in_range=%s:out_color_matrix=bt709:out_range=tv:%s,"
             "pad=%d:%d:-1:-1,setsar=1,tpad=stop=5:stop_mode=clone,format=nv12") % (fps.numerator, fps.denominator, w, h, info["matrix"], info["range"], SWS, w, h)
    return [tool("ffmpeg"), "-v", "error", "-nostdin", "-i", path, "-map", "0:%d" % info["video"], "-vf", graph, "-frames:v", str(frames),
            "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1"]


def draw_layers(job, info, size, sections, project, analysis, say):
    """Draw every graphic and caption. Fills in each section's `layers` and `moves`, and returns how loud its sounds are."""
    fps, entries, owners = info["fps"], [], []
    style = project.get("caption_style") or {}
    for s in sections:
        s["layers"], s["moves"] = [], []
        for g in s["graphics"]:
            a, b = max(0, g["at"]), min(s["frames"], g["at"] + g["n"])
            if b > a:
                entries.append({"item": dict(g["item"], dur=float(g["n"] / fps)), "from": a - g["at"], "to": b - g["at"], "at": g["at"], "part": sections.index(s)})
                owners.append((s, g["at"]))
        if s["captions"]:
            entries.append({"captions": {"analysis": {"words": analysis.get("words") or [], "lines": analysis.get("lines") or []}, "kept": s["kept"], "separate": s["montage"],
                                         "style": style.get("id") or "clean", "params": style.get("params") or {},
                                         "items": [{"item": dict(g["item"], dur=float(g["n"] / fps)), "start": float((g["at"] + s["skip"]) / fps), "end": float((g["at"] + g["n"] + s["skip"]) / fps)} for g in s["graphics"]]}, "from": s["skip"], "to": s["skip"] + s["frames"]})
            owners.append((s, -s["skip"]))
    if not entries:
        return
    say("Drawing graphics and captions", 5)
    with open(os.path.join(job.work, "graphics.json"), "w") as f:
        json.dump({"W": size[0], "H": size[1], "fps": [fps.numerator, fps.denominator], "dir": job.work, "items": entries}, f)
    lines = []
    with open(os.path.join(job.work, "graphics.json")) as f:
        p = job.spawn([tool("node"), os.path.join(HERE, "graphics.mjs"), "render"], stdin=f, stdout=subprocess.PIPE)
    def watch():
        for line in p.stdout:
            if line.startswith(b"P "):
                _, done, every = line.split()
                say("Drawing graphics and captions: %d of %d" % (int(done), int(every)), round(5 + 15.0 * int(done) / int(every), 1))
            else:
                lines.append(line)
    reader = threading.Thread(target=watch, daemon=True)
    reader.start()
    job.wait(p, "Couldn't draw the graphics")
    reader.join(5)
    p.stdout.close()
    for k, (made, entry, (s, at)) in enumerate(zip(json.loads(lines[-1]), entries, owners)):
        if made["crop"]:
            for a, b in made["shown"] or [(entry["from"], entry["to"])]:
                s["layers"].append({"files": "g%d-%%06d.png" % k, "first": a, "a": a + at, "b": b + at, "x": made["crop"][0], "y": made["crop"][1], "top": bool(made["shown"])})
        if made["picture"]:
            s["moves"].append({"a": entry["from"] + at, "b": entry["to"] + at, "values": [m[2:] for m in made["picture"]], "holds": [m[1] for m in made["picture"]], "k": k, "start": at})
    for s in sections:                          # captions stay on top
        s["layers"].sort(key=lambda l: l["top"])


def jobs_of(section, fps):
    """The ffmpeg jobs for a section, in order: (group, options for decoder_args)."""
    layers, moves, pieces = section["layers"], section["moves"], section["pieces"]
    # Join captions that nearly touch, so a pause between two of them doesn't start a new job.
    busy = []
    for a, b in sorted((l["a"], l["b"]) for l in layers):
        if busy and a - busy[-1][1] < fps:
            busy[-1][1] = max(busy[-1][1], b)
        else:
            busy.append([a, b])
    marks = {0, section["frames"]} | {x for b in busy for x in b} | {x for m in moves for x in (m["a"], m["b"])}
    marks = sorted(x for x in marks if 0 <= x <= section["frames"])
    full, before, queue, out = section["runs"], None, [list(p) for p in pieces], 0
    for a, b in zip(marks, marks[1:]):
        here, need = [], b - a
        while need:                             # take the pieces that fill a..b
            p = queue[0]
            n = min(need, p[1] - p[0])
            here.append([p[0], p[0] + n, p[2]])
            p[0] += n
            need -= n
            if p[0] == p[1]:
                queue.pop(0)
        active = [m for m in moves if m["a"] <= a and m["b"] >= b]
        # every move that is on carries the same combined values: camera() in graphics.js settled them
        zoom = active[0] if active else None
        held = next((m for m in active if m["k"] == zoom["holds"][a - zoom["a"]]), None) if zoom else None
        over = [l for l in layers if l["a"] < b and l["b"] > a]
        if held:                                # one source frame, shown for the whole stretch
            f = source_at(full, section["skip"] + held["start"])
            piece = section["grade_at"](f)
            most = int(40 * fps)
            groups = [{"pieces": [piece], "out": x, "warm": min(30, f) if piece[2][9] else 0, "hold": min(most, b - x)} for x in range(a, b, most)]
        else:
            groups = groups_of(here, fps, [(l["a"], l["b"]) for l in over], out=a, before=before)
        before = here[-1]
        for g in groups:
            o = g["out"]
            n = g.get("hold") or sum(y - x for x, y, _ in g["pieces"])
            mine = [dict(l, first=l["first"] + max(0, o - l["a"]), at=max(0, l["a"] - o), n=min(l["b"], o + n) - max(l["a"], o)) for l in over if l["a"] < o + n and l["b"] > o]
            yield g, {"layers": mine, "hold": g.get("hold", 0), "moves": zoom["values"][o - zoom["a"]:o - zoom["a"] + n] if zoom else None}


# ---------- export ----------

def rename_new(src, dst):
    """Rename that fails with EEXIST instead of ever replacing `dst`, checked by macOS in one step."""
    libc = ctypes.CDLL(None, use_errno=True)
    if not hasattr(libc, "renamex_np"):
        raise OSError(errno.ENOTSUP, "no exclusive rename")
    if libc.renamex_np(os.fsencode(src), os.fsencode(dst), 4):      # 4 = RENAME_EXCL
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code), dst)


def claim(partial, out):
    """Give the finished file its name without ever replacing another file."""
    stem, ext = os.path.splitext(out)
    n = 1
    while True:
        path = out if n == 1 else "%s (%d)%s" % (stem, n, ext)
        try:
            rename_new(partial, path)
            return path
        except OSError as e:
            if e.errno != errno.EEXIST:
                raise ExportError("Couldn't save the finished video in %s (%s)." % (os.path.dirname(out), e.strerror))
            n += 1


def open_work(folder):
    """A private work folder beside the output, marked and noted down as ours."""
    work, token = tempfile.mkdtemp(prefix=".vlog-export-", dir=folder), uuid.uuid4().hex
    record = os.path.join(RECORDS, token + ".json")
    try:
        with open(os.path.join(work, MARKER), "x") as f:
            f.write(token)
        os.makedirs(RECORDS, exist_ok=True)
        with open(record, "x") as f:
            json.dump({"path": work, "pid": os.getpid()}, f)
        # Check now, not after a long export, that this drive can save without any risk of replacing a file.
        test = os.path.join(work, "test")
        open(test, "x").close()
        try:
            rename_new(test, test + "2")
        except OSError:
            raise ExportError("This drive can't guarantee your other files stay safe while saving (common on USB sticks). Export to a folder on this Mac, then copy the video over.")
        return work, record
    except BaseException:
        close_work(work, record)
        raise


def close_work(work, record):
    """Marker last, so a cleanup cut short can still be finished later."""
    for name in os.listdir(work) if os.path.isdir(work) else []:
        path = os.path.join(work, name)
        if name.startswith("chrome-") and os.path.isdir(path) and not os.path.islink(path):
            shutil.rmtree(path, ignore_errors=True)
        elif name != MARKER:
            os.unlink(path)                         # everything else in here is a plain file of ours
    shutil.rmtree(work, ignore_errors=True)
    if os.path.exists(record) and not os.path.exists(work):
        os.unlink(record)


def sweep():
    """Finish cleaning up after exports that were killed. Only folders this app noted down and marked are touched."""
    for name in os.listdir(RECORDS) if os.path.isdir(RECORDS) else []:
        record = os.path.join(RECORDS, name)
        try:
            with open(record) as f:
                note = json.load(f)
            work, pid = note["path"], int(note["pid"])
        except (OSError, ValueError, KeyError, TypeError):
            continue
        try:
            os.kill(pid, 0)
            continue                                # still running
        except ProcessLookupError:
            pass
        except OSError:
            continue
        try:
            with open(os.path.join(work, MARKER)) as f:
                ours = f.read() == name[:-5] and not os.path.islink(work)
        except OSError:
            ours = False
        try:
            if ours:
                close_work(work, record)
            elif os.path.isdir(os.path.dirname(work)):      # gone or not ours; if the drive is away, keep the note
                os.unlink(record)
        except OSError:
            pass


def clock(s):
    return "%d:%02d" % (int(s) // 60, int(s) % 60)


def verify(path, size, frames, fps):
    info = probe(path)
    v = next(s for s in info["streams"] if s["index"] == info["video"])
    a = next((s for s in info["streams"] if s.get("codec_type") == "audio"), None)
    want = float(frames / fps)
    if v["codec_name"] != "h264" or (v["width"], v["height"]) != tuple(size) or not a or a["codec_name"] != "aac":
        raise ExportError("The finished file didn't come out right, so it was thrown away. Try again.")
    if int(v.get("nb_frames", 0)) != frames or abs(float(v["duration"]) - want) > 0.05 or abs(float(a["duration"]) - want) > 0.08:
        raise ExportError("The finished file is the wrong length (%s frames, expected %d), so it was thrown away. Try again." % (v.get("nb_frames"), frames))


def export(project, analysis, out, say=lambda msg, pct: None, quality="final", start=None, end=None, cancelled=None, what="vlog"):
    source = os.path.abspath(os.path.expanduser(project["source"]))
    out = os.path.abspath(os.path.expanduser(out))
    if not out.lower().endswith((".mp4", ".mov")):
        out += ".mp4"
    folder = os.path.dirname(out)
    if not os.path.isdir(folder):
        raise ExportError("The folder for the finished video doesn't exist: %s" % folder)
    if quality not in ("draft", "final"):
        raise ExportError("Quality must be draft or final.")
    say("Getting ready", 0)
    info = probe(source)
    refuse_hdr(info, source)
    fps = info["fps"]
    short = min(info["width"], info["height"])
    shrink = min(1.0, 720.0 / short) if quality == "draft" else 1.0
    size = tuple(int(round(x * shrink / 2)) * 2 for x in (info["width"], info["height"]))
    pixels = size[0] * size[1] / 2073600.0
    rate = max(4, 12 * pixels) if quality == "draft" else min(80, max(8, 20 * pixels * max(1.0, float(fps) / 30) ** 0.5))

    # The parts of the finished video, in order. Recap and intro go in front, but a test piece is only the piece.
    grade_at = lambda f: graded([(f, f + 1)], project, analysis, fps)[0]
    partial = start is not None or end is not None
    if what == "vlog":
        front = [m for m in project.get("montages") or [] if m.get("use") == "front" and m.get("clips")] if not partial else []
        intro = os.path.abspath(os.path.expanduser(project["intro"])) if project.get("intro") and not partial else None
    else:
        front, intro, start, end = [m for m in project.get("montages") or [] if m.get("id") == what], None, None, None
        if not front:
            raise ExportError("That montage isn't in this project any more.")
    intro_info = probe(intro) if intro else None
    if intro:
        refuse_hdr(intro_info, intro)
    seconds_of = lambda runs: [{"start": float(a / fps), "end": float(b / fps)} for a, b, _ in runs]
    sections = []
    for m in front:
        keep = [(max(0, to_frame(c["start"], fps)), min(info["frames"], to_frame(c["end"], fps))) for c in m.get("clips") or []]
        keep = [k for k in keep if k[1] > k[0]]
        if not keep:
            raise ExportError("The montage \u201c%s\u201d has no clips left." % (m.get("name") or "Montage"))
        pieces = []
        for k in keep:                          # clips stay apart even when they touch, so every join is a real one
            pieces += graded([k], project, analysis, fps)
        runs, n = [], 0
        for a, b in keep:
            runs.append([a, b, n]); n += b - a
        sections.append({"montage": True, "spec": m, "pieces": pieces, "runs": runs, "frames": n, "skip": 0, "kept": seconds_of(runs),
                         "voice": m.get("voice") is not False, "captions": bool(project.get("captions")) and m.get("voice") is not False})
    if intro:
        sections.append({"intro": True, "frames": int(round(intro_info["duration"] * fps))})
    if what == "vlog":
        pieces = plan(project, analysis, fps, info["frames"], start, end)
        whole = runs_of(plan(project, analysis, fps, info["frames"]))
        sections.append({"montage": False, "pieces": pieces, "runs": whole, "frames": sum(b - a for a, b, _ in pieces), "skip": frames_before(whole, pieces[0][0]),
                         "kept": seconds_of(whole), "voice": True, "captions": bool(project.get("captions"))})
    total = 0
    for s in sections:
        s["out"], s["grade_at"] = total, grade_at
        total += s["frames"]
    shown = [s for s in sections if not s.get("intro")]
    seconds = float(total / fps)
    need = seconds * (rate * 1e6 / 8 * 1.2 + RATE * FRAME * 2) + 2e8
    if shutil.disk_usage(folder).free < need:
        raise ExportError("Not enough free space: this export needs about %.1f GB." % (need / 1e9))

    sweep()
    work, record = open_work(folder)
    job = Job(work, cancelled)
    pipe_in = pipe_out = None
    try:
        # Color
        grades = [g for g in dict.fromkeys([p[2] for s in shown for p in s["pieces"]] + [grade_at(r[0])[2] for s in shown for r in s["runs"]]
                                           + [clean_grade(g) for g in [project.get("grade")] + list((project.get("shot_grades") or {}).values())]) if not neutral(g)]
        luts = {g: "look%d.cube" % i for i, g in enumerate(grades)}
        if luts:
            with open(os.path.join(work, "looks.json"), "w") as f:
                json.dump([{"grade": dict(zip(GRADE_KEYS, g)), "out": name} for g, name in luts.items()], f)
            with open(os.path.join(work, "looks.json")) as f:
                job.run([tool("node"), os.path.join(HERE, "lut.mjs")], "Couldn't work out the colors", stdin=f)

        # What goes on top, and music: where each thing lands on the finished timeline
        ask = {"montages": [dict(s["spec"], clips=s["kept"]) for s in shown if s["montage"]], "sounds": [], "music": []}
        words = {"words": analysis.get("words") or [], "lines": analysis.get("lines") or []}
        tracks = []
        for s in shown:
            if s["montage"]:
                m = s["spec"]
                if m.get("music"):
                    tracks.append((s, m["music"], 0))
                    ask["music"].append({"track": {"start": 0, "end": float(s["frames"] / fps), "db": number(m.get("music_db"), -12), "duck": s["voice"]}, "analysis": words, "kept": s["kept"]})
            else:
                for t in project.get("music") or []:
                    a = frames_before(s["runs"], to_frame(t.get("start") or 0, fps))
                    b = frames_before(s["runs"], to_frame(t["end"], fps) if t.get("end") else info["frames"])
                    if t.get("path") and b > a:
                        tracks.append((s, t["path"], a))
                        ask["music"].append({"track": {"start": float(a / fps), "end": float(b / fps), "db": number(t.get("db"), -18), "duck": t.get("duck") is not False}, "analysis": words, "kept": s["kept"]})
        items = [g for g in project.get("graphics") or [] if number(g.get("end"), 0) > number(g.get("start"), 0)]
        ask["sounds"] = [g["sound"] for g in items + [g for m in ask["montages"] for g in m.get("graphics") or []] if g.get("sound")]
        answer = {"montages": [], "sounds": [], "music": []}
        if ask["montages"] or ask["sounds"] or ask["music"]:
            with open(os.path.join(work, "plan.json"), "w") as f:
                json.dump(ask, f)
            with open(os.path.join(work, "plan.json")) as f, open(os.path.join(work, "planned.json"), "wb") as o:
                job.run([tool("node"), os.path.join(HERE, "graphics.mjs"), "plan"], "Couldn't plan the graphics", stdin=f, stdout=o)
            with open(os.path.join(work, "planned.json")) as f:
                answer = json.load(f)
        level, montages = dict(zip(ask["sounds"], answer["sounds"])), iter(answer["montages"])
        effects = []
        for s in shown:
            s["graphics"], s["clean"] = [], 0
            for g in next(montages) if s["montage"] else items:
                a, b = to_frame(g["start"], fps), to_frame(g["end"], fps)
                a, b = (max(0, a), min(s["frames"], b)) if s["montage"] else (frames_before(s["runs"], a), frames_before(s["runs"], b))
                if b > a:
                    at = a - s["skip"]
                    s["graphics"].append({"item": {k: g.get(k) for k in ("id", "type", "text", "params", "seed") if g.get(k) is not None}, "at": at, "n": b - a})
                    if g.get("sound") and 0 <= at < s["frames"]:
                        effects.append((s["out"] + at, g["sound"], level[g["sound"]]))

        # Sound
        say("Cutting the sound", 2)
        def louder(base, stop):
            found = [(int(float(v["start"]) * RATE), int(float(v["end"]) * RATE), number(v.get("db"), 0)) for v in project.get("volume") or []]
            return volume_spans([(max(a, base), min(b, stop), d) for a, b, d in found if d and min(b, stop) > max(a, base)], base, stop)
        for s in shown:
            s["cutout"] = [list(r) for r in s["runs"]] if s["montage"] else runs_of(s["pieces"])
            lo, hi = min(r[0] for r in s["cutout"]), max(r[1] for r in s["cutout"])
            s["spans"] = louder(sample_at(lo, fps), sample_at(hi, fps))
        head = max(0.0, 20 * math.log10(max([1.0] + [g for s in shown if s["voice"] for _, _, g, _ in s["spans"]])))
        if tracks or effects:
            head += 10                          # room for everything playing at once; the limiter has the last word
        with open(os.path.join(work, "out.pcm"), "wb") as dst:
            for i, s in enumerate(sections):
                samples = lambda a, b: sample_at(s["out"] + b, fps) - sample_at(s["out"] + a, fps)
                if s.get("intro"):
                    with open(decode_sound(job, intro, intro_info, "intro.pcm", head), "rb") as src:
                        n = samples(0, s["frames"])
                        copy_sound(src, dst, 0, 0, n, [(0, n, 1.0, 1.0)], i > 0, True, job)
                    continue
                if not s["voice"]:
                    left = samples(0, s["frames"]) * FRAME
                    while left:
                        left -= dst.write(b"\0" * min(left, 1 << 22))
                    continue
                # a montage reads each clip by itself; the vlog reads one long stretch
                loads = [[r] for r in s["cutout"]] if s["montage"] else [s["cutout"]]
                for k, load in enumerate(loads):
                    lo, hi = load[0][0], load[-1][1]
                    raw = decode_sound(job, source, info, "in%d-%d.pcm" % (i, k), head, float(lo / fps), float((hi - lo) / fps) + 0.05)
                    with open(raw, "rb") as src:
                        for a, b, at in load:
                            copy_sound(src, dst, sample_at(lo, fps), sample_at(a, fps), samples(at, at + b - a), s["spans"], a > 0 or s["out"] + at > 0, b < info["frames"] or s is not sections[-1], job)
                    os.unlink(raw)
        if tracks or effects:
            say("Mixing music and sounds", 4)
            ready = {}
            def track(path):
                full = kit(path)
                if full not in ready:
                    ready[full] = decode_sound(job, full, probe_sound(full), "track%d.pcm" % len(ready), head)
                return open(ready[full], "rb")
            with open(os.path.join(work, "out.pcm"), "r+b") as dst:
                for (s, path, a), curve in zip(tracks, answer["music"]):
                    # curve times are on the part's whole timeline; a partial export starts `skip` frames in
                    origin, zero = sample_at(s["out"], fps), sample_at(s["skip"], fps)
                    first = max(zero, sample_at(a, fps))
                    with track(path) as t:
                        lay_sound(t, dst, origin + first - zero, max(0, sample_at(s["frames"] + s["skip"], fps) - first), [[x * RATE - first, g] for x, g in curve], job, first - sample_at(a, fps))
                for at, path, db in effects:
                    with track(path) as t:
                        n, g = os.path.getsize(t.name) // FRAME, 10 ** (db / 20)
                        lay_sound(t, dst, sample_at(at, fps), n, [[0, g], [n, g]], job)

        draw_layers(job, info, size, shown, project, analysis, say)
        begin = 20 if any(s["layers"] or s["moves"] for s in shown) else 5

        # Picture
        say("Starting the picture", begin)
        pipe_in, pipe_out = os.pipe()
        boost = ["-af", "volume=%.4fdB:precision=float,alimiter=limit=0.89:level=false:latency=true" % head] if head else []
        encoder = job.spawn([tool("ffmpeg"), "-v", "error", "-y", "-nostats", "-progress", "pipe:1", "-stats_period", "0.3",
                             "-f", "rawvideo", "-pix_fmt", "nv12", "-video_size", "%dx%d" % size, "-framerate", "%d/%d" % (fps.numerator, fps.denominator), "-i", "pipe:0",
                             "-f", "s32le", "-ar", str(RATE), "-ac", "2", "-i", "out.pcm", "-map", "0:v", "-map", "1:a",
                             "-vf", "setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709"] + boost +
                            ["-c:v", "h264_videotoolbox", "-allow_sw", "1", "-profile:v", "high", "-b:v", "%dk" % (rate * 1000), "-g", str(int(round(2 * fps)))] +
                            (["-prio_speed", "1"] if quality == "draft" else []) +
                            ["-c:a", "aac", "-b:a", "320k", "-movflags", "+faststart", "-f", "mp4", "partial.mp4"], stdin=pipe_in, stdout=subprocess.PIPE)
        os.close(pipe_in); pipe_in = None
        began = time.time()

        def watch():
            for line in encoder.stdout:
                if line.startswith(b"frame="):
                    done = int(line[6:] or 0)
                    took = time.time() - began
                    left = took / done * (total - done) if done and took > 4 else 0
                    note = ", about %s left" % (("%d min" % round(left / 60)) if left >= 90 else "%d sec" % left) if left >= 1 else ""
                    say("Making your video: %s of %s%s" % (clock(done / fps), clock(seconds), note), round(begin + (97.0 - begin) * min(1, done / total), 1))
        watcher = threading.Thread(target=watch, daemon=True)
        watcher.start()
        bad = [(encoder, "Couldn't save the video")]
        for s in sections:
            if s.get("intro"):
                job.wait(job.spawn(intro_args(intro, intro_info, fps, size, s["frames"]), stdout=pipe_out), "Couldn't read the intro", bad)
                continue
            for group, extra in jobs_of(s, fps):
                job.wait(job.spawn(decoder_args(source, info, group, size, luts, **extra), stdout=pipe_out), "Couldn't read part of the video", bad)
        os.close(pipe_out); pipe_out = None
        job.wait(encoder, "Couldn't save the video")
        watcher.join(5)
        encoder.stdout.close()

        say("Checking the finished video", 98)
        partial = os.path.join(work, "partial.mp4")
        verify(partial, size, total, fps)
        job.check()
        path = claim(partial, out)
        say("Done", 100)
        return path
    finally:
        job.close()
        for fd in (pipe_in, pipe_out):
            if fd is not None:
                os.close(fd)
        close_work(work, record)


def main():
    import argparse
    p = argparse.ArgumentParser(description="Export a Vlog Studio project")
    p.add_argument("project"); p.add_argument("analysis"); p.add_argument("out")
    p.add_argument("--draft", action="store_true", help="720p and fast")
    p.add_argument("--start", type=float, help="seconds in the source"); p.add_argument("--end", type=float)
    p.add_argument("--what", default="vlog", help="vlog, or a montage id")
    a = p.parse_args()
    stop = threading.Event()
    for s in (signal.SIGINT, signal.SIGTERM):
        signal.signal(s, lambda *_: stop.set())
    with open(a.project) as f: project = json.load(f)
    with open(a.analysis) as f: analysis = json.load(f)
    try:
        print(export(project, analysis, a.out, lambda m, pct: print("%5.1f%%  %s" % (pct, m), file=sys.stderr, flush=True),
                     "draft" if a.draft else "final", a.start, a.end, stop, a.what))
    except ExportError as e:
        sys.exit(str(e))


if __name__ == "__main__":
    main()
