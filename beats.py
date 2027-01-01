"""Finds the beat of a song, and moves montage joins onto it. Only the standard library and ffmpeg.

beats(path) -> {"bpm": 120.0, "beats": [seconds], "strong": [seconds]}      strong = the first beat of each bar, as best as can be told
fit(clips, beats, length, voice=True, words=(), dur=None) -> new clips       joins on beats; with voice on, no word is cut
"""
import math, operator, sys, tempfile
from array import array
from pathlib import Path
import analyze as A

RATE, STEP = 11025, 110                      # about 100 loudness readings a second
FPS = RATE / STEP


def pcm(cmd, job=None):
    """Raw sound from ffmpeg, by way of a temporary file so a long song can't fill up a pipe."""
    with tempfile.TemporaryDirectory(prefix="beats-") as d:
        f = Path(d) / "x.raw"
        A.run([*cmd[:-1], f], 300, job=job)
        return f.read_bytes()


def onsets(path, job=None):
    """How much new sound starts at each moment: (bass, middle and treble together, bass alone)."""
    out = low = None
    for band, weight, wide in (("lowpass=f=160", 2.5, 3), ("highpass=f=200,lowpass=f=2000", 1, 2), ("highpass=f=4000", .8, 1)):   # low notes need a longer look
        p = pcm(["ffmpeg", "-v", "error", "-i", path, "-map", "0:a:0", "-t", 900, "-ac", 1, "-ar", RATE, "-af", band, "-f", "s16le", "-"], job)
        x = array("h", p[:len(p) // 2 * 2])
        pw = [sum(map(operator.mul, c, c)) / STEP for c in (x[i:i + STEP] for i in range(0, len(x) - STEP + 1, STEP))]
        lev = [math.log1p(math.sqrt(sum(pw[max(0, i - wide):i + wide + 1]) / (2 * wide + 1)) / 40) for i in range(len(pw))]
        rise = [max(0.0, lev[min(len(lev) - 1, i + wide)] - lev[max(0, i - wide)]) for i in range(len(lev))]
        top = sorted(rise)[-max(1, len(rise) // 150)] if rise else 0
        rise = [min(1.5, r / top) * weight if top > 1e-4 else 0.0 for r in rise]
        low = rise if low is None else low
        out = rise if out is None else [a + b for a, b in zip(out, rise)]
    return out or [], low or []


def tempo(on):
    """Beats per minute: the spacing at which the song looks most like itself, leaning towards 70 to 170."""
    n = len(on)
    if n < FPS * 3 or max(on) <= 0:
        return 0
    m = sum(on) / n
    x = [v - m for v in on[:int(FPS * 120)]]
    n = len(x)
    most = min(n - 1, int(FPS * 60 / 40 * 4) + 2)
    ac = [0.0] * (most + 2)
    for lag in range(int(FPS * .2), most + 1):
        ac[lag] = sum(map(operator.mul, x, x[lag:])) / (n - lag)
    near = lambda lag: max(ac[k] for k in range(max(1, int(lag) - 1), min(most, int(lag) + 2) + 1)) if lag < most else 0.0
    best, bpm = -1e9, 0
    for k in range(500, 2000):
        b = k / 10
        lag = FPS * 60 / b
        s = (near(lag) + .5 * near(2 * lag) + near(4 * lag)) * math.exp(-.5 * (math.log2(b / 115) / .75) ** 2)
        if s > best:
            best, bpm = s, b
    # the exact spacing: many beats further on, an error of a hair would show
    lag, whole = FPS * 60 / bpm, 1
    while whole * 2 * lag < n * .6 and whole < 32:
        whole *= 2
        lo, hi = int(whole * lag - whole * .02 * lag / 2 - 2), int(whole * lag + whole * .02 * lag / 2 + 3)
        hi = min(hi, int((whole + .45) * lag), n - 2)
        lo = max(lo, int((whole - .45) * lag), 1)
        if hi <= lo:
            break
        v = {k: sum(map(operator.mul, x, x[k:])) / (n - k) for k in range(lo - 1, hi + 2)}
        k = max(range(lo, hi + 1), key=v.get)
        d = v[k - 1] - 2 * v[k] + v[k + 1]
        lag = (k + ((v[k - 1] - v[k + 1]) / (2 * d) if d else 0)) / whole
    return 60 * FPS / lag


def track(on, bpm):
    """Walk through the song with the best mix of "on a hit" and "evenly spaced". Returns reading numbers."""
    lag, n = FPS * 60 / bpm, len(on)
    soft = [on[i] + .5 * (on[i - 1] if i else 0) + .5 * (on[i + 1] if i + 1 < n else 0) for i in range(n)]
    score, back = soft[:], [-1] * n
    lo, hi = int(lag * .8), int(lag * 1.25) + 1
    cost = [250 * math.log(max(1, d) / lag) ** 2 for d in range(hi + 1)]
    for i in range(lo, n):
        k = max(range(max(0, i - hi), i - lo + 1), key=lambda k: score[k] - cost[i - k])
        s = score[k] - cost[i - k]
        if s > 0:
            score[i], back[i] = soft[i] + s, k
    i, got = max(range(max(0, n - hi), n), key=score.__getitem__), []
    while i >= 0:
        got.append(i)
        i = back[i]
    got.reverse()
    while got[0] - lag > 0:                                      # the quiet start still has a beat
        got.insert(0, round(got[0] - lag))
    return got


def beats(path, job=None):
    on, low = onsets(path, job)
    bpm = tempo(on)
    if not bpm:
        return {"bpm": 0, "beats": [], "strong": []}
    for _ in range(2):
        got = track(on, bpm)
        hit = [max(on[max(0, i - 2):i + 3]) for i in got]
        a, b = sorted((A.mean(hit[::2]), A.mean(hit[1::2])))
        if a > .15 * b or bpm < 80:
            break
        bpm /= 2                                                  # every other beat is silent: counted twice too fast
    near = lambda a, i: max(a[max(0, int(i) - 3):int(i) + 4] or [0])
    half = FPS * 30 / bpm
    if sum(near(low, i + half) for i in got) > 1.3 * sum(near(low, i) for i in got):    # cymbals sit between the beats, the drum sits on them
        got = [i + half for i in ([got[0] - 2 * half] if got[0] - half >= 0 else []) + got if i + half < len(on)]
        hit = [near(on, i) for i in got]
    hit = [h + 2 * near(low, i) for h, i in zip(hit, got)]
    first = max(range(4), key=lambda p: A.mean(hit[p::4])) if len(hit) >= 8 else 0
    at = [round(max(0.0, (i + 2.5) / FPS), 3) for i in got]       # + the known lead of onsets()
    return {"bpm": round(bpm, 2), "beats": at, "strong": at[first::4]}


def fit(clips, beats, length=None, voice=True, words=(), dur=None):
    """The same clips with every join on a beat. Without voices a clip is simply trimmed or grown to the beat. With voices the
    end only moves inside the pause around it; if the pause has no beat in it, that join stays where the talking wants it."""
    grid, out, now = (beats.get("beats") if isinstance(beats, dict) else beats) or [], [], 0.0
    clips = [dict(c) for c in clips]
    if len(grid) < 2:
        return clips
    gap, grid = (grid[-1] - grid[0]) / (len(grid) - 1), list(grid)
    total = length or sum(c["end"] - c["start"] for c in clips)
    while grid[-1] < max(total, sum(c["end"] - c["start"] for c in clips)) + 10:
        grid.append(grid[-1] + gap)
    for i, c in enumerate(clips):
        n = c["end"] - c["start"]
        ahead = clips[i + 1:] + clips[:i]
        room = min([x["start"] for x in ahead if x["start"] >= c["end"] - .01] + [dur if dur else c["end"] + 1])
        lo, hi = max(.4, n * .6), n + min(1.0, max(0, room - c["end"]))
        if voice:
            a = max([w["end"] for w in words if w["start"] < c["end"] - .02 and w["end"] > c["start"]] or [c["end"] - .05])
            b = min([w["start"] for w in words if w["start"] >= c["end"] - .02] or [c["end"] + 1])
            lo, hi = max(.4, a + .05 - c["start"]), min(hi, b - .05 - c["start"])
        spots = [t - now for t in grid if lo - 1e-6 <= t - now <= hi + 1e-6]
        if spots:
            n = min(spots, key=lambda x: abs(x - n))
        out.append({**c, "end": round(c["start"] + n, 3)})
        now += n
    return out


if __name__ == "__main__":
    for f in sys.argv[1:]:
        r = beats(f)
        print(f, r["bpm"], len(r["beats"]), r["beats"][:6], "strong", r["strong"][:4])
