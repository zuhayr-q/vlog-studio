#!/usr/bin/env python3
"""Vlog Studio: a private web app on this Mac. Run it, then use http://127.0.0.1:8770"""
import errno, hashlib, json, math, os, queue, re, signal, subprocess, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

HERE = Path(__file__).resolve().parent
PORT = int(os.environ.get("VLOG_PORT", 8770))
CACHE = Path(os.environ.get("VLOG_CACHE", HERE / "cache")).resolve()
ENGINE = os.environ.get("VLOG_ENGINE", str(HERE))  # tests point this at stand-ins
VLOGS = Path(os.environ.get("VLOG_FOLDER", Path.home() / "Movies"))  # where the vlogs are kept
FIRST = os.environ.get("VLOG_FIRST", "Birthday.mov")
INTRO = VLOGS / "intro/ishq-e-be-sabab-intro-v2-4k.mp4"
MADE = re.compile(r"( - (edited|edited draft|test piece)|^Ishq-e-Be-Sabab - Episode \d+)( \(\d+\))?$", re.I)  # finished videos, not ones to edit
VIDEO = {".mov", ".mp4", ".m4v", ".mkv", ".avi", ".webm"}
TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
         ".mp4": "video/mp4", ".m4a": "audio/mp4", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".aac": "audio/aac", ".aif": "audio/aiff", ".aiff": "audio/aiff",
         ".flac": "audio/flac", ".json": "application/json", ".svg": "image/svg+xml", ".webp": "image/webp", ".ttf": "font/ttf", ".jpg": "image/jpeg", ".png": "image/png"}
PAGES = {"/": "app.html", "/app.js": "app.js", "/app.css": "app.css", "/app.create.js": "app.create.js", "/app.edits.js": "app.edits.js", "/words.js": "words.js", "/grade.js": "grade.js", "/graphics.js": "graphics.js", "/caption_styles.js": "caption_styles.js"}
SOUNDS = {".m4a", ".mp3", ".wav", ".aac", ".aif", ".aiff", ".flac"}
KIT = HERE / "kit"
GRADE = ("exposure", "contrast", "highlights", "shadows", "warmth", "tint", "saturation", "vibrance", "fade", "denoise", "strength")
HOSTS = {f"127.0.0.1:{PORT}", f"localhost:{PORT}"}
BUSY = ("queued", "running")
LEASE = float(os.environ.get("VLOG_LEASE", 10))  # seconds a silent tab keeps the right to edit
FULL = "This Mac's disk is full. Free up some space, then try again."


class Oops(Exception):
    """A problem to show in plain words."""
    def __init__(self, msg, code=400, **more):
        super().__init__(msg)
        self.code, self.more = code, more


def read(p, default=None):
    try:
        return json.loads(Path(p).read_text())
    except (OSError, ValueError):
        return default


def read_project(pid):
    """The saved project, or None if there isn't one yet. One that is there but can't be read is never treated as new: that would wipe the edits."""
    try:
        p = json.loads((CACHE / pid / "project.json").read_text())
    except FileNotFoundError:
        return None
    except (OSError, ValueError) as e:
        print("can't read a project:", pid, repr(e), file=sys.stderr)
        p = None
    if not isinstance(p, dict) or not p.get("source"):
        raise Oops("I can't read the saved edits for this video, so I left them alone. Restart Vlog Studio and try again.", 500)
    return p


def write(p, data):
    p = Path(p)
    p.parent.mkdir(parents=True, exist_ok=True)
    t = p.with_name(f".{p.name}.{os.getpid()}.{threading.get_ident()}.tmp")
    with open(t, "w") as f:
        json.dump(data, f, ensure_ascii=False)
        f.flush()
        os.fsync(f.fileno())
    os.replace(t, p)


# ---------- projects ----------

def folder(pid):
    d = CACHE / pid
    if not re.fullmatch(r"[0-9a-f]{12}", pid or "") or not (d / "project.json").is_file():
        raise Oops("That project isn't here any more.", 404)
    return d


def project_id(p):
    """From the file's size and date, not its name or folder, so a moved or renamed video keeps its project."""
    s = p.stat()
    return hashlib.sha1(f"{s.st_size}:{int(s.st_mtime)}".encode()).hexdigest()[:12]


PRINTS, MB = {}, 1 << 20


def fingerprint(path):
    """What's inside the video: its size and five 1 MB samples. Quick even for a 14 GB file."""
    st = os.stat(path)
    k = (str(path), st.st_ino, st.st_size, st.st_mtime_ns)
    if k not in PRINTS:
        h = hashlib.sha1()
        with open(path, "rb") as f:
            for i in range(5):
                f.seek(max(0, st.st_size - MB) * i // 4)
                h.update(f.read(MB))
        PRINTS[k] = f"{st.st_size}:{h.hexdigest()}"
    return PRINTS[k]


def same_video(path, p):
    """Is the file at `path` really the one this project was made from? An early project has no fingerprint, only its id,
    which came from the video's size and date. If those don't fit, only the person can say (open_video)."""
    try:
        return Path(path).is_file() and (fingerprint(path) == p["print"] if p.get("print") else project_id(Path(path)) == p["id"])
    except OSError:
        return False


def right_length(path, p):
    long, now = (read(CACHE / p["id"] / "analysis.json") or {}).get("duration"), seconds_in(path)
    return bool(long and now and abs(long - now) < .15)


def videos():
    """Videos in the vlogs folder and one folder deep (Episode 1, Episode 2...), but not the intro."""
    try:
        return [f for f in [*VLOGS.iterdir(), *VLOGS.glob("[!.]*/*")] if f.suffix.lower() in VIDEO and not f.name.startswith(".")
                and f.is_file() and f.parent != VLOGS / "intro"]
    except OSError:
        return []


def source_of(pid, p):
    """Where the original is now. If it was moved within the vlogs folder, find it and remember."""
    if same_video(p["source"], p):
        if not p.get("print"):
            point_at(pid, p["source"])
        return p["source"]
    size = int((p.get("print") or "0:").split(":")[0])
    for f in sorted(videos(), key=lambda f: project_id(f) != pid):  # same date first, in case there are copies
        try:
            if (f.stat().st_size == size if size else project_id(f) == pid) and same_video(f, p):
                return point_at(pid, os.path.realpath(f))
        except OSError:
            continue
    return None


def point_at(pid, src):
    with SAVE:
        p = read_project(pid)
        if p["source"] != str(src) or not p.get("print"):      # an early project gets its fingerprint while the original is here
            write(CACHE / pid / "project.json", {**p, "source": str(src), "print": p.get("print") or fingerprint(src)})
    return str(src)


def neutral():
    return {k: 100 if k == "strength" else 0 for k in GRADE}


def num(v, lo, hi, what="number"):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise Oops(f"Bad {what}.")
    return min(hi, max(lo, v))


def clean_grade(g):
    if not isinstance(g, dict):
        raise Oops("Bad color settings.")
    base = neutral()
    return {k: num(g.get(k, base[k]), 0 if k in ("denoise", "strength") else -100, 100, k) for k in GRADE}


def clean_ranges(items, extra):
    out = []
    if not isinstance(items, list) or len(items) > 5000:
        raise Oops("Bad list of edits.")
    for x in items:
        if not isinstance(x, dict) or not isinstance(x.get("id"), str) or not 0 < len(x["id"]) < 100:
            raise Oops("Bad edit.")
        a, b = num(x.get("start"), 0, 1e6, "start"), num(x.get("end"), 0, 1e6, "end")
        if b > a:
            out.append({"id": x["id"], "start": a, "end": b, **extra(x)})
    return sorted(out, key=lambda x: (x["start"], x["id"]))


def clean_intro(p):
    if p in (None, ""):
        return None
    f = Path(str(p))
    if not f.is_absolute() or f.suffix.lower() not in VIDEO:
        raise Oops("The intro has to be a video file.")
    return str(f)


def plain(v, depth=0):
    """Settings for a graphic: simple values only, of a sensible size."""
    if v is None or isinstance(v, bool):
        return v
    if isinstance(v, (int, float)):
        return num(v, -1e7, 1e7)
    if isinstance(v, str):
        return v[:2000]
    if depth < 8 and isinstance(v, list) and len(v) <= 500:
        return [plain(x, depth + 1) for x in v]
    if depth < 8 and isinstance(v, dict) and len(v) <= 100:
        return {str(k)[:60]: plain(x, depth + 1) for k, x in v.items()}
    raise Oops("That graphic is too complicated to save.")


def sound(p):
    """A sound from the kit, or one the person picked in the file chooser. Nothing else."""
    if p in (None, ""):
        return None
    if isinstance(p, str) and (kit_file(p) or p in read(CACHE / "picked.json", {}).values()):
        return p
    raise Oops("I don't know that sound file. Pick it again.")


def kit_file(p):
    """`kit/sfx/pop-1.wav`, or the same without `kit/`."""
    f = (KIT / re.sub(r"^kit/", "", p)).resolve()
    return f if KIT.resolve() in f.parents and f.suffix.lower() in TYPES and f.is_file() else None


def ident(x):
    if not isinstance(x, dict) or not isinstance(x.get("id"), str) or not 0 < len(x["id"]) < 100:
        raise Oops("Bad edit.")
    return x["id"]


def clean_graphics(items):
    def extra(x):
        if not re.fullmatch(r"[\w-]{1,40}", str(x.get("type"))):
            raise Oops("Bad graphic.")
        params = plain(x.get("params") or {})
        if not isinstance(params, dict) or len(json.dumps(params)) > 60000:
            raise Oops("That graphic is too complicated to save.")
        return {"type": x["type"], "text": str(x.get("text") or "")[:500], "params": params, "sound": sound(x.get("sound"))}
    return clean_ranges(items, extra)


def clean_montages(items):
    if not isinstance(items, list) or len(items) > 100:
        raise Oops("Bad list of montages.")
    out = []
    for m in items:
        i, clips = ident(m), m.get("clips")
        if not isinstance(clips, list) or len(clips) > 500:
            raise Oops("Bad montage.")
        cut = [{**({"id": str(c["id"])[:60]} if c.get("id") else {}), "start": num(c.get("start"), 0, 1e6, "start"), "end": num(c.get("end"), 0, 1e6, "end")}
               for c in clips if isinstance(c, dict)]
        out.append({"id": i, "name": str(m.get("name") or "Montage")[:80], "clips": [c for c in cut if c["end"] > c["start"]],
                    "transition": m.get("transition") if m.get("transition") in ("cut", "flash", "dip", "leak") else "cut", "title": str(m.get("title") or "")[:120],
                    "music": sound(m.get("music")), "music_db": num(m.get("music_db", -12), -60, 12, "volume"), "voice": bool(m.get("voice", True)),
                    "use": "front" if m.get("use") == "front" else "separate", "graphics": clean_graphics(m.get("graphics") or [])})
    return out


def clean_music(items):
    return clean_ranges(items, lambda x: {"path": sound(x.get("path")), "db": num(x.get("db", -18), -60, 12, "volume"), "duck": bool(x.get("duck", True))})


def clean_caption_style(s):
    if not s:
        return None
    if not isinstance(s, dict) or not re.fullmatch(r"[\w-]{1,40}", str(s.get("id"))) or not isinstance(s.get("params", {}), dict):
        raise Oops("Bad caption style.")
    return {"id": s["id"], "params": plain(s.get("params", {}))}


def clean_word_fixes(items):
    if not isinstance(items, list) or len(items) > 5000 or not all(isinstance(x, dict) for x in items):
        raise Oops("Bad list of words.")
    out = [{"start": num(x.get("start"), 0, 1e6, "start"), "end": num(x.get("end"), 0, 1e6, "end"), "text": " ".join(str(x.get("text") or "").split())[:500]} for x in items]
    return sorted((x for x in out if x["end"] > x["start"] and x["text"]), key=lambda x: x["start"])


def fix_words(a, fixes):
    """The transcript with misheard lines put right. words.js does exactly the same for the page (test_server.py compares them)."""
    if not a or not fixes:
        return a
    words, lines = list(a.get("words") or []), list(a.get("lines") or [])
    inside = lambda x, f: f["start"] <= (x["start"] + x["end"]) / 2 < f["end"]
    for f in fixes:
        new, old = f["text"].split(), [w for w in words if inside(w, f)]
        if old:
            if len(new) == len(old):
                put = [{**w, "text": t} for w, t in zip(old, new)]
            else:
                at, span, size, put = old[0]["start"], old[-1]["end"] - old[0]["start"], sum(len(t) + 1 for t in new), []
                for t in new:
                    n = span * (len(t) + 1) / size
                    put.append({"start": at, "end": at + n, "text": t})
                    at += n
            i = words.index(old[0])
            words = [w for w in words[:i] if not inside(w, f)] + put + [w for w in words[i:] if not inside(w, f)]
        hit = [x for x in lines if inside(x, f)]
        lines = [{**x, "text": f["text"]} if hit and x is hit[0] else x for x in lines if not any(x is h for h in hit[1:])]
    return {**a, "words": words, "lines": lines}


NEW = {"graphics": clean_graphics, "montages": clean_montages, "music": clean_music, "caption_style": clean_caption_style, "word_fixes": clean_word_fixes}  # optional: older projects don't have them


def clean(new, old):
    """What the page may change, checked. The id and source never change."""
    if not isinstance(new, dict):
        raise Oops("Bad project.")
    shots, dec = new.get("shot_grades", {}), new.get("decisions", {})
    if not isinstance(shots, dict) or not isinstance(dec, dict) or any(v not in ("accepted", "rejected") for v in dec.values()):
        raise Oops("Bad project.")
    src = lambda x: {"from": str(x.get("from", "manual"))[:100]}
    # a page from before these fields existed doesn't send them: that must not delete them
    more = {k: f(new[k]) if k in new else old[k] for k, f in NEW.items() if new.get(k) or k in old}
    more = {k: v for k, v in more.items() if v is not None}
    return {**more, "id": old["id"], "source": old["source"], **({"print": old["print"]} if old.get("print") else {}), "grade": clean_grade(new.get("grade", neutral())),
            "shot_grades": {str(k)[:40]: clean_grade(v) for k, v in shots.items()},
            "cuts": clean_ranges(new.get("cuts", []), src),
            "volume": clean_ranges(new.get("volume", []), lambda x: {"db": num(x.get("db", 0), -100, 100, "volume"), **src(x)}),
            "captions": bool(new.get("captions")), "intro": clean_intro(new.get("intro")), "decisions": dec}


SAVE = threading.RLock()


def save(pid, body):
    """Save the editing tab's copy. It must build on the newest saved copy: anything older is refused, never merged.
    `by` remembers the last save's tab, so that tab may follow up before it has heard back."""
    f = folder(pid) / "project.json"
    with SAVE:
        cur = read_project(pid)
        rev, by = cur.get("rev", 0), cur.get("by") or {}
        tab, seq = str(body.get("tab", ""))[:60], int(num(body.get("seq", 0), 0, 1e12))
        based = int(num(body.get("rev", -1), -1, 1e12))
        new = clean(body.get("project"), cur)
        if not tab:
            raise Oops("Bad request.")
        seen = by.get("seen") or {}                             # tab -> its newest save, whoever saved last
        wrote = by.get("tab") == tab
        mine = wrote and by.get("from", 0) <= based <= rev
        if seq <= max(seen.get(tab, -1), by.get("seq", 0) if wrote else -1):  # a late or repeated copy of something already dealt with
            if body.get("last"):
                let_go(pid, tab)
            if mine:
                return {"rev": rev}
            raise Oops("This vlog was changed somewhere else since this tab loaded it.", 409)
        if not hold(pid, tab):
            raise Oops("This vlog is open in another tab.", 409)
        if not mine and based != rev:
            raise Oops("This vlog was changed somewhere else since this tab loaded it.", 409)
        same = new == {k: v for k, v in cur.items() if k not in ("rev", "by") and (k != "print" or v)}
        # Noted even when nothing changed: an older save that arrives after this one must not count any more.
        # Every tab's newest save counts for as long as the revision does: after that, a late one is refused for being based on an old one.
        seen = {**dict([x for x in seen.items() if x[0] != tab][-5000 if same else -99:]), tab: seq}  # also tells the page which saves got through
        rev += not same
        if same and by and not mine:               # nothing new: what's saved is still the other tab's, which may ask again
            by = {k: by[k] for k in ("tab", "seq", "from") if k in by}
        else:
            by = {"tab": tab, "seq": seq, "from": by.get("from", based) if mine and same else based}
        write(f, {**new, "rev": rev, "by": {**by, "seen": seen}})
        if body.get("last"):
            let_go(pid, tab)
        return {"rev": rev}


# ---------- one tab edits at a time ----------

EDITORS = {}  # id -> {"tab", "until", "wanted"}


def editor(pid):
    """Who is editing now, if anyone. After a restart, the tab that was editing gets a moment to come back."""
    e = EDITORS.get(pid)
    if not e:
        was = (read(CACHE / pid / "editor.json") or {}).get("tab")
        e = EDITORS[pid] = {"tab": was, "until": time.monotonic() + LEASE, "wanted": 0}
    return e if e["tab"] and time.monotonic() < e["until"] else None


def set_editor(pid, tab):
    EDITORS[pid] = {"tab": tab, "until": time.monotonic() + LEASE, "wanted": 0}
    try:
        write(CACHE / pid / "editor.json", {"tab": tab})
    except OSError:
        pass  # only matters across a restart


def hold(pid, tab):
    """Keep or get the right to edit. False if another tab has it."""
    e = editor(pid)
    if e and e["tab"] != tab:
        return False
    if e:
        e["until"] = time.monotonic() + LEASE
    else:
        set_editor(pid, tab)
    return True


def let_go(pid, tab):
    e = editor(pid)
    if e and e["tab"] == tab:
        set_editor(pid, None)


def edit(pid, body):
    """Tabs call this every couple of seconds. `take` asks the editing tab to save and hand over."""
    tab = str(body.get("tab", ""))[:60]
    if not tab:
        raise Oops("Bad request.")
    with SAVE:
        folder(pid)
        rev = read_project(pid).get("rev", 0)
        if body.get("release"):
            let_go(pid, tab)
            return {"editing": False, "rev": rev}
        e = editor(pid)
        if e and e["tab"] != tab and body.get("take"):
            e["wanted"] = time.monotonic() + 5
        ok = hold(pid, tab)
        return {"editing": ok, "rev": rev, "wanted": ok and EDITORS[pid]["wanted"] > time.monotonic()}


def whole(a):
    return bool(a) and not a.get("partial")


def analysis(d):
    a = read(d / "analysis.json")
    if a:
        a["suggestions"] = a.get("suggestions", []) + read(d / "asked.json", [])
    return a


def get_project(pid):
    d = folder(pid)
    where = source_of(pid, read_project(pid))
    p = read_project(pid)
    return {"project": {k: v for k, v in p.items() if k not in ("rev", "by")}, "rev": p.get("rev", 0), "by": p.get("by"), "analysis": analysis(d), "job": job(pid),
            "proxy_ready": (d / "proxy.mp4").is_file(), "chrome": has_chrome(), "missing": not where,
            "known_intro": str(INTRO) if INTRO.is_file() else None, "make": job(pid, ":make"), "sounds": sounds(),
            "lengths": {f: seconds_in(f) for f in {str(INTRO), p.get("intro")} if f and Path(f).is_file()}, "speeds": read(CACHE / "speeds.json", {})}


LENGTHS = {}


def seconds_in(path):
    """How long a video is, or None."""
    try:
        st = os.stat(path)
        k = (str(path), st.st_size, st.st_mtime_ns)
        if k not in LENGTHS:
            r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)], capture_output=True, text=True, timeout=20)
            LENGTHS[k] = float(r.stdout)
        return LENGTHS[k]
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def list_projects():
    out = []
    for f in CACHE.glob("*/project.json"):
        p = read(f)
        if not p or ("VLOG_CACHE" not in os.environ and HERE in Path(p["source"]).parents):  # never list test videos
            continue
        a = read(f.parent / "analysis.json", {})
        j, where = job(f.parent.name), source_of(f.parent.name, p)
        p["source"] = where or p["source"]
        out.append({"id": f.parent.name, "name": Path(p["source"]).stem, "source": p["source"], "missing": not where,
                    "duration": a.get("duration"), "thumb": (a.get("shots") or [{}])[0].get("thumb"), "ready": whole(a),
                    "job": j and j["state"], "changed": f.stat().st_mtime})
    out.sort(key=lambda x: -x["changed"])
    known = {x["source"] for x in out}
    every = videos()
    made = lambda f: MADE.search(f.stem) or f.suffix.lower() == ".mp4" and any(f.stem.startswith(v.stem + " - ") for v in every if v.parent == f.parent)
    found = [f for f in every if not made(f) and os.path.realpath(f) not in known]
    found.sort(key=lambda f: (f.name != FIRST, f.name.lower()))
    return {"projects": out, "suggested": [{"path": str(f), "name": f.stem} for f in found[:12]]}


def video_file(path):
    if not isinstance(path, str) or not path.strip():
        raise Oops("Pick a video first.")
    p = Path(path.strip()).expanduser()
    if not p.is_absolute() or p.suffix.lower() not in VIDEO or not p.is_file():
        raise Oops("That isn't a video file I can find.")
    return Path(os.path.realpath(p))


def open_video(path, expect=None, sure=False):
    """`expect`: the project whose missing original this should be. `sure`: the person says it is, for an early project where I can't tell."""
    p = video_file(path)
    pid, mark = expect or project_id(p), fingerprint(p)
    d = CACHE / pid
    if expect:
        folder(pid)
    with SAVE:
        old = read_project(pid)
        if old is None:
            write(d / "project.json", {"id": pid, "source": str(p), "print": mark, "grade": neutral(), "shot_grades": {}, "cuts": [], "volume": [],
                                       "captions": False, "intro": None, "decisions": {}, "rev": 1})
        elif not same_video(p, old) and not old.get("print") and expect and right_length(p, old):
            if sure is not True:
                raise Oops(f"I can't tell if \u201c{p.name}\u201d is the video you made these edits on. Use it only if you're sure. Your edits are kept either way.", 409, confirm=True)
            write(d / "project.json", {**old, "source": str(p), "print": mark})
        elif not same_video(p, old):
            raise Oops("That's a different video. Pick the original this project was made from." if expect else
                       "This video has the same size and date as another one you've already opened, so I can't tell their edits apart. "
                       "Open it in QuickTime Player, choose File > Export As, and open that copy instead.", 409)
        else:
            write(d / "project.json", {**old, "source": str(p), "print": mark})  # also puts it on top of the recent list
    if not whole(read(d / "analysis.json")) or not (d / "proxy.mp4").is_file():
        with LOCK:
            if (job(pid) or {}).get("state") not in BUSY:
                start(pid, "analyze", {"source": str(p), "dir": str(d)})
    return {"id": pid}


# ---------- background jobs: one heavy job at a time, each in its own process ----------

LOCK = threading.RLock()
JOBS, HEAVY = {}, queue.Queue()  # JOBS also holds "<id>:make", so an idea can be worked out during an export


def job(pid, lane=""):
    with LOCK:
        j = JOBS.get(pid + lane)
        return {k: v for k, v in j.items() if not k.startswith("_") and k != "last"} if j else None


def keep(j):
    """Note the job down for after a restart. A full disk must not stop the job, or the ones after it."""
    try:
        write(CACHE / j["id"] / ("make.json" if j["kind"] == "make" else "job.json"), {k: v for k, v in j.items() if not k.startswith("_")})
    except OSError as e:
        print("couldn't note the job:", repr(e), file=sys.stderr)


def start(pid, kind, args):
    lane = ":make" if kind == "make" else ""
    with LOCK:
        if (JOBS.get(pid + lane) or {}).get("state") in BUSY:
            raise Oops("This video is still busy with something. Wait for it, or cancel it first.", 409)
        j = {"id": pid, "kind": kind, "state": "queued", "msg": "Waiting for the other job to finish" if any(x["state"] in BUSY and x["kind"] != "make" for x in JOBS.values()) and kind != "make" else "Getting ready", "pct": 0, "result": None,
             "error": None, **({"ask": args["ask"], "last": {"ask": args["about"], "result": args["previous"]}} if kind == "make" else {}), "_args": args, "_cancel": False, "_proc": None}
        if kind == "export":
            j["about"] = {"quality": args["quality"], "part": args["start"] is not None or args["end"] is not None, "start": args["start"], "end": args["end"], "what": args["what"] if args["what"] != "vlog" else None}
        JOBS[pid + lane] = j
        keep(j)
    if kind == "make":
        threading.Thread(target=run, args=(j,), daemon=True).start()
    else:
        HEAVY.put(j)
    return job(pid, lane)


def heavy_loop():
    while True:
        j = HEAVY.get()
        try:
            run(j)
        except Exception as e:  # whatever happens, the next job still gets its turn
            print("job crashed:", repr(e), file=sys.stderr)
            j.update(state="failed", msg="Something went wrong", error=str(e), _proc=None)


def finish(j, state, **kw):
    with LOCK:
        j.update(state=state, _proc=None, **kw)
        keep(j)


def run(j):
    p = None
    try:
        if j["kind"] != "make":
            made = read(CACHE / j["id"] / "project.json", {})
            if not same_video(j["_args"].get("source") or j["_args"]["project"]["source"], made):
                raise Oops("The original video isn't where it was any more. Open the project again to find it.")
        with LOCK:
            if j["_cancel"]:
                return finish(j, "canceled", msg="Canceled")
            j.update(state="running", msg="Starting")
            log = open(CACHE / j["id"] / f"{j['kind']}.log", "w")
            p = j["_proc"] = subprocess.Popen([sys.executable, str(HERE / "server.py"), "--worker"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                              stderr=log, text=True, start_new_session=True)
            log.close()
            keep(j)
        p.stdin.write(json.dumps({"kind": j["kind"], **j["_args"]}) + "\n")
        p.stdin.flush()  # stays open: if this server goes away, the worker sees it close and stops
        end = {}
        for line in p.stdout:
            try:
                m = json.loads(line)
            except ValueError:
                continue
            if "msg" in m:
                with LOCK:
                    j["msg"] = str(m["msg"])
                    if m.get("pct") is not None:
                        j["pct"] = round(min(100, max(0, float(m["pct"]))), 1)
                    if j["kind"] == "export" and j["msg"].startswith("Making your video"):  # steady from here on, so the time left can be worked out
                        at, pct = j.setdefault("_rolling", (time.monotonic(), j["pct"]))
                        went = time.monotonic() - at
                        if went > 5 and j["pct"] > pct:
                            j["left"] = round(went * (100 - j["pct"]) / (j["pct"] - pct))
            else:
                end = m
        p.wait()
        stop_group(p)
        if j["_cancel"]:
            finish(j, "canceled", msg="Canceled")
        elif "result" in end:
            if j["kind"] == "export":
                note_speed(j, end["result"]["path"])
                j["about"]["seconds"] = seconds_in(end["result"]["path"])
            finish(j, "done", msg="Done", pct=100, result=end["result"])
        else:
            finish(j, "failed", msg="Something went wrong", error=end.get("error") or "It stopped before it finished.")
    except Exception as e:
        print("job failed:", repr(e), file=sys.stderr)
        if p:
            stop_group(p)
            p.wait()
        finish(j, "canceled" if j["_cancel"] else "failed", msg="Something went wrong", error=FULL if getattr(e, "errno", 0) == errno.ENOSPC else str(e))


CAPTIONS_TIME, GRAPHIC_TIME = .06, .45  # seconds: captions for each second of video, and each graphic. Measured on a 22-minute vlog; app.js has the same


def note_speed(j, path):
    """Remember how fast this Mac really was, for the next estimate. Whole and test exports take the same time per second of video."""
    try:
        long = seconds_in(path)
        if long and long >= 8 and j.get("_rolling"):
            q, p, part = j["_args"]["quality"], j["_args"]["project"], j["about"]["part"]
            on = [g for g in p.get("graphics", []) if not part or g["end"] > (j["_args"]["start"] or 0) and g["start"] < (j["_args"]["end"] or 1e9)]
            took = time.monotonic() - j["_rolling"][0]
            took = max(took * .3, took - (long * CAPTIONS_TIME if p.get("captions") else 0) - len(on) * GRAPHIC_TIME)  # the page adds these back for what's in the video then
            write(CACHE / "speeds.json", {**read(CACHE / "speeds.json", {}), q: {"time": round(took / long, 3), "bytes": round(os.path.getsize(path) / long)}})
    except (OSError, KeyError):
        pass


def stop_group(p, sig=signal.SIGKILL):
    try:
        os.killpg(p.pid, sig)
    except (ProcessLookupError, PermissionError):
        pass


def cancel(pid, lane="", ask=None):
    with LOCK:
        j = JOBS.get(pid + lane)
        if j and ask is not None and j.get("ask") != ask:      # it's about an earlier request, and a newer one is on its way
            return job(pid, lane)
        if j and lane and j["state"] not in BUSY:  # the idea was added or turned down: don't offer it again
            j.update(state="canceled", last={"ask": j.get("ask"), "result": j["result"]} if j.get("result") else j.get("last"), result=None)
            keep(j)
        if not j or j["state"] not in BUSY:
            return job(pid, lane)
        j["_cancel"] = True
        p = j["_proc"]
        j["msg"] = "Canceling"
        if not p:
            finish(j, "canceled", msg="Canceled")
            return job(pid, lane)
    try:
        os.kill(p.pid, signal.SIGTERM)  # lets it tidy up its half-written file
    except ProcessLookupError:
        pass
    threading.Timer(8, stop_group, (p,)).start()
    return job(pid, lane)


def after_restart():
    for f in [*CACHE.glob("*/job.json"), *CACHE.glob("*/make.json")]:
        j = read(f)
        if not j:
            continue
        if j.get("state") in BUSY:
            j.update(state="stopped", msg="Stopped when Vlog Studio was closed")
            keep(j)
        JOBS[f.parent.name + (":make" if f.name == "make.json" else "")] = {**j, "_cancel": False, "_proc": None, "_args": {}}


def worker():
    """Runs one job in its own process, so Cancel can stop it and everything it started."""
    out = os.fdopen(os.dup(1), "w", buffering=1)
    os.dup2(2, 1)
    args = json.loads(sys.stdin.readline())
    stopping = threading.Event()
    def stop(*_):
        stopping.set()  # the job watches this, stops its tools and tidies up
    signal.signal(signal.SIGTERM, stop)
    def gone():  # Vlog Studio was closed
        sys.stdin.read()
        stop()
        time.sleep(6)
        os.killpg(os.getpgid(0), signal.SIGKILL)
    threading.Thread(target=gone, daemon=True).start()
    lock = threading.Lock()
    def tell(m):
        with lock:
            out.write(json.dumps(m) + "\n")
    say = lambda msg, pct=None: tell({"msg": msg, "pct": pct})
    sys.path.insert(0, ENGINE)
    try:
        if args["kind"] == "analyze":
            import analyze
            analyze.analyze(args["source"], Path(args["dir"]), say=say, cancelled=stopping)
            res = None
        elif args["kind"] == "make":
            import create
            say("Working on your idea", None)
            res = create.make(args["analysis"], args["project"], args["wish"], at=args["at"], previous=args["previous"], cancelled=stopping)
        else:
            import export
            res = {"path": str(export.export(args["project"], args["analysis"], args["out"], say, quality=args["quality"], start=args["start"], end=args["end"], cancelled=stopping,
                                             **({} if args["what"] == "vlog" else {"what": args["what"]})))}
        tell({"result": res})
    except Exception as e:
        import traceback
        traceback.print_exc()
        tell({"error": str(e)[-600:] or type(e).__name__})
        sys.exit(1)


def renamed(result, ids):
    """The last answer, with the new ids the page gave to things whose id was already in use."""
    if not result or not isinstance(ids, dict) or not ids:
        return result
    out = json.loads(json.dumps(result))
    new = lambda i: ids[i] if isinstance(i, str) and isinstance(ids.get(i), str) and 0 < len(ids[i]) < 100 else i
    for o in out.get("ops", []):
        item = o.get("item") or {}
        for x in (o, item, *(item.get("graphics") or [])):
            for k in ("id", "montage"):
                if x.get(k):
                    x[k] = new(x[k])
    return out


def make(pid, body):
    d = folder(pid)
    wish = str(body.get("wish", "")).strip()[:2000]
    if not wish:
        raise Oops("Type what you'd like first.")
    a = analysis(d)
    if not whole(a):
        raise Oops("Wait until the video has been looked through.", 409)
    p = read_project(pid)
    a = fix_words(a, p.get("word_fixes"))
    at = body.get("at")
    with LOCK:      # what "make it bigger" is about: our own record of the last answer, never a copy from the page
        j = JOBS.get(pid + ":make") or {}
        old = next((renamed(x["result"], body.get("ids")) for x in (j, j.get("last") or {}) if x.get("result") and x.get("ask") and x["ask"] == body.get("previous")), None)
    return start(pid, "make", {"ask": str(body.get("ask", ""))[:60], "about": body.get("previous") if old else None, "analysis": a, "project": {**p, "picked": list(read(CACHE / "picked.json", {}).values())}, "wish": wish,
                               "at": None if at is None else num(at, 0, a["duration"], "time"), "previous": old})


def free_name(src, tail):
    for n in range(1, 10000):
        f = src.with_name(f"{src.stem} - {tail}{f' ({n})' if n > 1 else ''}.mp4")
        if not f.exists():
            return f
    raise Oops("Too many exports with that name.")


def needs_chrome(p, montage=None):
    """Graphics and captions are drawn by Google Chrome during an export."""
    drawn = lambda m: m.get("graphics") or m.get("title") or m.get("transition") == "leak"
    if montage:
        return bool(p.get("captions") or drawn(montage))
    return bool(p.get("captions") or p.get("graphics") or any(drawn(m) for m in p.get("montages", []) if m.get("use") == "front" and m.get("clips")))


def has_chrome():
    return Path(os.environ.get("VLOG_CHROME") or "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome").is_file()


def export_video(pid, body):
    d = folder(pid)
    a = analysis(d)
    if not whole(a):
        raise Oops("Wait until the video has been looked through.", 409)
    p = read_project(pid)
    p["source"] = source_of(pid, p)
    a = fix_words(a, p.get("word_fixes"))
    if not p["source"]:
        raise Oops("I can't find the original video. Use Find it to show me where it went.", 409)
    src = Path(p["source"])
    q = body.get("quality", "draft")
    if q not in ("draft", "final"):
        raise Oops("Pick a quality.")
    what = body.get("what") or "vlog"
    montage = next((m for m in p.get("montages", []) if m["id"] == what), None)
    if what != "vlog" and (not montage or not montage["clips"]):
        raise Oops("That montage is empty or gone.", 409)
    s, e = (None, None) if montage else (body.get("start"), body.get("end"))
    part = s is not None or e is not None
    if part:
        s, e = num(s, 0, a["duration"], "start"), num(e, 0, a["duration"], "end")
        if e - s < 0.2:
            raise Oops("That piece is too short.")
        p["intro"], p["montages"] = None, []      # a test piece is just that part of the vlog
    elif p.get("intro") and not Path(p["intro"]).is_file():
        raise Oops("I can't find the intro file. Pick it again or turn it off.", 409)
    if needs_chrome(p, montage) and not has_chrome():
        raise Oops("Animations and captions need Google Chrome to export, and it isn't on this Mac. Install Chrome, or take them out.", 409)
    if not os.access(src.parent, os.W_OK):
        raise Oops("I can't save next to the original video. Copy it to a folder on this Mac first.", 409)
    if montage:
        tail = re.sub(r'[/:\\\0-\x1f\s]+', " ", montage["name"]).strip(" .")[:80] or "Montage"
        out = free_name(src, tail if q == "final" else tail + " draft")
    else:
        out = free_name(src, "test piece" if part else "edited" if q == "final" else "edited draft")
    return start(pid, "export", {"project": p, "analysis": {**a, "dir": str(d)}, "out": str(out), "quality": q, "start": s, "end": e, "what": what})


CHOICES = {"video": ("Pick the video to edit", "public.movie"), "intro": ("Pick an intro video", "public.movie"), "music": ("Pick a song or sound", "public.audio")}


def choose(what):
    """The Mac's own file chooser. The path is None if it's closed without picking."""
    ask_for, kind = CHOICES[what]
    r = subprocess.run(["osascript", "-e", "activate", "-e", f'POSIX path of (choose file with prompt "{ask_for}" of type {{"{kind}"}})'],
                       capture_output=True, text=True)
    path = r.stdout.strip() or None
    if not path or what != "music":
        return {"path": path, **({"length": seconds_in(path)} if path and what == "intro" else {})}
    if Path(path).suffix.lower() not in SOUNDS or not Path(path).is_file():
        raise Oops("I can't use that kind of sound file. MP3, M4A, WAV, AIFF and FLAC work.")
    with SAVE:  # remember it, so it can be played by its id and never by its path
        picked = read(CACHE / "picked.json", {})
        key = hashlib.sha1(path.encode()).hexdigest()[:12]
        picked.pop(key, None)
        write(CACHE / "picked.json", {**picked, key: path})  # newest last: that's what "this song" means
    return {"path": path, "url": f"/picked/{key}", "name": Path(path).stem}


def sounds():
    """Everything that can be heard, as path -> {url, name}. The page never asks for a file by its path."""
    out = {}
    for f in sorted(KIT.rglob("*")):
        if f.suffix.lower() in SOUNDS:
            rel = f.relative_to(KIT).as_posix()
            out["kit/" + rel] = {"url": "/kit/" + rel, "name": re.sub(r"[-_]+", " ", re.sub(r"^bed-", "", f.stem)).strip().capitalize(), "kind": rel.split("/")[0]}
    for key, p in read(CACHE / "picked.json", {}).items():
        out[p] = {"url": f"/picked/{key}", "name": Path(p).stem, "kind": "mine", "missing": not Path(p).is_file()}
    return out


def reveal(pid):
    folder(pid)
    path = ((job(pid) or {}).get("result") or {}).get("path")
    if not path or not Path(path).is_file():
        raise Oops("I can't find that file any more.", 404)
    subprocess.run(["open", "-R", path])


# ---------- web ----------

class App(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 120

    def log_message(self, *a):
        pass

    def head(self, code, kind, size, extra=()):
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(size))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        for k, v in extra:
            self.send_header(k, v)
        self.end_headers()

    def json(self, data, code=200):
        b = json.dumps(data, ensure_ascii=False).encode()
        self.head(code, "application/json; charset=utf-8", len(b), [("Cache-Control", "no-store")])
        if self.command != "HEAD":
            self.wfile.write(b)

    def file(self, f):
        with open(f, "rb") as fh:
            st = os.fstat(fh.fileno())
            size, tag = st.st_size, f'"{st.st_mtime_ns:x}-{st.st_size:x}"'
            extra = [("Accept-Ranges", "bytes"), ("ETag", tag), ("Cache-Control", "no-cache")]
            if self.headers.get("If-None-Match") == tag:
                return self.head(304, TYPES[f.suffix.lower()], 0, extra)
            a, b, code = 0, size - 1, 200
            m = re.fullmatch(r"bytes=(\d*)-(\d*)", self.headers.get("Range", "").strip())
            if m and (m[1] or m[2]) and self.headers.get("If-Range", tag) == tag:
                if m[1]:
                    a, b = int(m[1]), min(int(m[2]) if m[2] else size - 1, size - 1)
                else:
                    a = max(0, size - int(m[2]))
                if a > b or a >= size:
                    return self.head(416, TYPES[f.suffix.lower()], 0, [("Content-Range", f"bytes */{size}")])
                code = 206
                extra.append(("Content-Range", f"bytes {a}-{b}/{size}"))
            self.head(code, TYPES[f.suffix.lower()], b - a + 1, extra)
            if self.command == "HEAD":
                return
            fh.seek(a)
            left = b - a + 1
            while left > 0:
                chunk = fh.read(min(1 << 18, left))
                if not chunk:
                    self.close_connection = True
                    break
                self.wfile.write(chunk)
                left -= len(chunk)

    def media(self, pid, name):
        root = folder(pid).resolve()
        f = (root / name).resolve()
        if root not in f.parents or f.suffix.lower() not in (".mp4", ".jpg", ".png") or not f.is_file():
            raise Oops("Not found.", 404)
        self.file(f)

    def handle_one(self, act):
        try:
            if self.headers.get("Host") not in HOSTS:
                self.close_connection = True
                raise Oops("Not allowed.", 403)
            act(unquote(urlparse(self.path).path))
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            self.close_connection = True
        except Oops as e:
            self.json({"error": str(e), **e.more}, e.code)
        except Exception as e:
            full = getattr(e, "errno", 0) == errno.ENOSPC
            print("request failed:", self.path, repr(e), file=sys.stderr)
            self.close_connection = True
            try:
                self.json({"error": FULL if full else "Something went wrong in Vlog Studio."}, 500)
            except OSError:
                pass

    def do_GET(self):
        self.handle_one(self.get)

    do_HEAD = do_GET

    def get(self, path):
        m = re.fullmatch(r"/media/([^/]+)/(.+)", path)
        if m:
            return self.media(m[1], m[2])
        if path.startswith("/kit/"):
            f = kit_file(path[5:])
            if not f:
                raise Oops("Not found.", 404)
            return self.file(f)
        if path.startswith("/picked/"):
            f = Path(read(CACHE / "picked.json", {}).get(path[8:], ""))
            if f.suffix.lower() not in SOUNDS or not f.is_file():
                raise Oops("Not found.", 404)
            return self.file(f)
        if path in PAGES:
            return self.file(HERE / PAGES[path])
        if path == "/favicon.ico":
            return self.head(204, "image/png", 0)
        if path == "/api/projects":
            return self.json(list_projects())
        m = re.fullmatch(r"/api/(project|job)/([^/]+)", path)
        if m:
            lane = ":make" if urlparse(self.path).query == "make" else ""
            return self.json(get_project(m[2]) if m[1] == "project" else (folder(m[2]) and job(m[2], lane)) or {"state": "none"})
        raise Oops("Not found.", 404)

    def do_POST(self):
        self.handle_one(self.post)

    def post(self, path):
        self.close_connection = True  # until the body has been read
        if self.headers.get("Origin") not in {f"http://{h}" for h in HOSTS}:
            raise Oops("Not allowed.", 403)
        try:
            n = int(self.headers.get("Content-Length", ""))
        except ValueError:
            raise Oops("Bad request.")
        if not 0 <= n <= 8_000_000:
            raise Oops("That's too much at once.", 413)
        try:
            body = json.loads(self.rfile.read(n) or b"{}")
        except ValueError:
            raise Oops("Bad request.")
        self.close_connection = False
        if not isinstance(body, dict):
            raise Oops("Bad request.")
        if path == "/api/open":
            return self.json(open_video(body.get("path"), body.get("expect"), body.get("sure")))
        if path == "/api/choose":
            return self.json(choose(body.get("what") if body.get("what") in CHOICES else "video"))
        m = re.fullmatch(r"/api/(project|edit|make|export|cancel|reveal)/([^/]+)", path)
        if not m:
            raise Oops("Not found.", 404)
        what, pid = m.groups()
        folder(pid)
        if what == "project":
            return self.json(save(pid, body))
        if what == "edit":
            return self.json(edit(pid, body))
        if what == "make":
            return self.json(make(pid, body))
        if what == "export":
            return self.json(export_video(pid, body))
        if what == "cancel":
            return self.json((cancel(pid, ":make", body.get("ask")) if body.get("what") == "make" else cancel(pid)) or {"state": "none"})
        reveal(pid)
        self.json({"ok": True})


class Server(ThreadingHTTPServer):
    daemon_threads = True


def main():
    if "VLOG_PORT" in os.environ and "VLOG_CACHE" not in os.environ:
        sys.exit("A test copy needs its own VLOG_CACHE, so test projects stay out of the real list.")
    os.environ["PATH"] = ":".join([str(Path.home() / ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", os.environ.get("PATH", "")])
    CACHE.mkdir(parents=True, exist_ok=True)
    (CACHE / ".vlog-studio-cache").touch()  # analyze.py only writes in folders marked like this
    try:
        s = Server(("127.0.0.1", PORT), App)  # before touching saved jobs: another copy may be running them
    except OSError:
        sys.exit(f"Vlog Studio is already open at http://127.0.0.1:{PORT}")
    after_restart()
    threading.Thread(target=heavy_loop, daemon=True).start()
    print(f"Vlog Studio is running at http://127.0.0.1:{PORT}\nKeep this window open while you edit. Close it to stop.", flush=True)
    try:
        s.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    worker() if sys.argv[1:] == ["--worker"] else main()
