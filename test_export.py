#!/usr/bin/python3
"""Checks grade.js, lut.mjs and export.py by measuring real exports. Run: /usr/bin/python3 test_export.py
Uses test/clip-home.mov (25 s of real footage) when present; everything else is made on the spot."""
import array, hashlib, json, math, os, random, shutil, signal, subprocess, sys, tempfile, threading, time, unittest
from concurrent.futures import ThreadPoolExecutor
from fractions import Fraction
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import export as E

FF, NODE = E.tool("ffmpeg"), E.tool("node")
CLIP = os.path.join(HERE, "test", "clip-home.mov")
FPS = Fraction(30000, 1001)
TMP = None


def ff(*args):
    return subprocess.run([FF, "-v", "error", "-nostdin", "-y", *args], stdout=subprocess.PIPE, check=True).stdout


def node(code, *args):
    r = subprocess.run([NODE, "--input-type=module", "-e", "import * as G from %s;\n%s" % (json.dumps("file://" + HERE.replace(" ", "%20") + "/grade.js"), code), *args],
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    assert r.returncode == 0, r.stderr.decode()
    return json.loads(r.stdout)


def project(source, **kw):
    return dict({"id": "t", "source": source, "grade": {}, "shot_grades": {}, "cuts": [], "volume": [], "captions": False, "intro": None}, **kw)


def cut(a, b):
    return {"id": "c", "start": a, "end": b, "from": "manual"}


def path(name):
    return os.path.join(TMP, name)


def digest(p):
    with open(p, "rb") as f:
        return hashlib.sha1(f.read()).hexdigest()


def sound(p):
    a = array.array("h", ff("-i", p, "-map", "0:a:0", "-ac", "1", "-ar", "48000", "-f", "s16le", "-"))
    return a


def onsets(a, level=4000):
    """Sample where each beep starts."""
    out, quiet = [], 10 ** 6
    for i, v in enumerate(a):
        if abs(v) > level:
            if quiet > 4800: out.append(i)
            quiet = 0
        else:
            quiet += 1
    return out


def flashes(p):
    """Frame where each flash starts."""
    y = ff("-i", p, "-map", "0:v:0", "-vf", "scale=1:1:flags=area,format=gray", "-f", "rawvideo", "-")
    return [i for i in range(len(y)) if y[i] > 120 and (i == 0 or y[i - 1] <= 120)], len(y)


def setUpModule():
    global TMP
    os.makedirs(os.path.join(HERE, "test"), exist_ok=True)
    TMP = tempfile.mkdtemp(prefix="run-", dir=os.path.join(HERE, "test"))
    flash = "color=black:s=640x360:r=30000/1001:d=%d,drawbox=t=fill:color=white:enable='lt(mod(t+0.0005,1),0.1)',format=yuv420p"
    ff("-f", "lavfi", "-i", flash % 90, "-f", "lavfi", "-i", "aevalsrc='0.5*sin(2*PI*1000*t)*lt(mod(t,1),0.1)':s=48000:d=90,pan=stereo|c0=c0|c1=c0",
       "-c:v", "libx264", "-preset", "ultrafast", "-bf", "2", "-c:a", "pcm_s24le", path("beeps.mov"))


def tearDownModule():
    shutil.rmtree(TMP, ignore_errors=True)


class Planning(unittest.TestCase):
    shots = {"shots": [{"id": "s1", "start": 0, "end": 10}, {"id": "s2", "start": 10, "end": 20}, {"id": "s3", "start": 20, "end": 30}]}

    def spans(self, cuts, own=None, **kw):
        p = project("x", cuts=[cut(*c) for c in cuts], shot_grades=own or {})
        return [(a, b) for a, b, _ in E.plan(p, self.shots, Fraction(10), 300, **kw)]

    def test_cuts(self):
        self.assertEqual(self.spans([]), [(0, 300)])
        self.assertEqual(self.spans([(5, 8), (7, 9), (6, 6.5)]), [(0, 50), (90, 300)])
        self.assertEqual(self.spans([(0, 3), (28, 99)]), [(30, 280)])
        self.assertEqual(self.spans([(9, 9), (5, 4)]), [(0, 300)])
        self.assertEqual(self.spans([(8, 12)], {"s2": {"exposure": 5}}), [(0, 80), (120, 200), (200, 300)])
        self.assertEqual(self.spans([(8, 10), (10, 12)]), [(0, 80), (120, 300)])
        self.assertEqual(self.spans([(5, 6)], start=5.5, end=7), [(60, 70)])
        for bad in ({"cuts": [(0, 30)]}, {"cuts": [], "start": 9, "end": 9}):
            with self.assertRaises(E.ExportError):
                self.spans(**bad)

    def test_many_pieces_stay_in_order(self):
        rnd = random.Random(4)
        cuts = [(t, t + rnd.uniform(0.05, 3)) for t in (rnd.uniform(0, 1300) for _ in range(300))]
        own = {"s%d" % i: {"exposure": i % 7, "denoise": i % 3} for i in range(200)}
        shots = {"shots": [{"id": "s%d" % i, "start": i * 6.6, "end": i * 6.6 + 6.6} for i in range(200)]}
        pieces = E.plan(project("x", cuts=[cut(*c) for c in cuts], shot_grades=own), shots, FPS, 39894)
        for a, b in zip(pieces, pieces[1:]):
            self.assertLess(a[0], a[1]); self.assertLessEqual(a[1], b[0])
        groups = E.groups_of(pieces, FPS)
        self.assertEqual([p for g in groups for p in g["pieces"]], pieces)
        removed = sum(1 for f in range(39894) if any(E.to_frame(a, FPS) <= f < E.to_frame(b, FPS) for a, b in cuts))
        self.assertEqual(sum(b - a for a, b, _ in pieces), 39894 - removed)

class Color(unittest.TestCase):
    def test_math(self):
        r = node("""
let identity=0,bad=0,worst=0,s=7;const rnd=()=>(s=s*16807%2147483647)/2147483647,K=Object.keys(G.NEUTRAL);
const L=G.buildLUT(G.NEUTRAL);for(let i=0;i<L.length/3;i++)[i%33,(i/33|0)%33,i/1089|0].forEach((v,k)=>identity=Math.max(identity,Math.abs(L[3*i+k]-v/32)));
for(let i=0;i<500;i++){const c=[rnd(),rnd(),rnd()];if(G.apply({},c).some((v,k)=>v!==c[k]))bad++}
for(let t=0;t<1500;t++){const g={};for(const k of K)g[k]=t<300?(rnd()<.5?-100:100):rnd()*200-100;let p=-1;
 for(let i=0;i<=255;i++){const o=G.apply(g,[i/255,i/255,i/255]),y=.2126*o[0]+.7152*o[1]+.0722*o[2];if(y<p-1e-9||o.some(v=>!(v>=0&&v<=1)))bad++;p=y}}
const hue=c=>60*(c[1]-c[2])/(Math.max(...c)-Math.min(...c));let turn=0;
for(const g of [{exposure:60},{contrast:100},{shadows:100},{saturation:100},{vibrance:100},{exposure:60,contrast:60,shadows:60}])for(const c of [[.2,.13,.1],[.3,.2,.15],[.4,.27,.2]])turn=Math.max(turn,Math.abs(hue(G.apply(g,c))-hue(c)));
for(const p of G.PRESETS){const l=G.buildLUT(p.grade);let e=0;for(let i=0;i<5000;i++){const c=[rnd(),rnd(),rnd()],a=G.apply(p.grade,c),b=G.sampleLUT(l,c);e+=Math.abs(a[0]-b[0])+Math.abs(a[1]-b[1])+Math.abs(a[2]-b[2])}worst=Math.max(worst,e/15000*255)}
const t=performance.now();for(let i=0;i<40;i++)G.buildLUT(G.PRESETS[1].grade);
console.log(JSON.stringify({identity,bad,turn,worst,ms:(performance.now()-t)/40,presets:G.PRESETS.length}))""")
        print("\n  color math:", r)
        self.assertLess(r["identity"], 1e-7)
        self.assertEqual(r["bad"], 0)
        self.assertLess(r["turn"], 6)          # degrees of hue on dark skin
        self.assertLess(r["worst"], 0.3)       # LUT against exact math, in 8-bit steps
        self.assertLess(r["ms"], 10)


class Exports(unittest.TestCase):
    """Slow parts run two at a time; each test then reads its own result."""
    @classmethod
    def setUpClass(cls):
        rnd = random.Random(1)
        cls.beep_cuts, t = [], 0.3
        while t < 88:                       # 80+ cuts that miss the beeps
            a = math.floor(t) + rnd.uniform(0.2, 0.5)
            cls.beep_cuts.append(cut(a, a + rnd.uniform(0.05, 0.45)))
            t = math.floor(t) + 1.3
        cls.look = {"exposure": 45, "contrast": 20, "warmth": 30, "shadows": 20, "vibrance": 20}
        cls.look2 = {"exposure": 60, "saturation": -40, "tint": 20, "fade": 20, "strength": 70}
        jobs = {"beeps": lambda: cls.make("beeps", project(path("beeps.mov"), cuts=cls.beep_cuts), quality="final")}
        if os.path.exists(CLIP):
            shots = {"shots": [{"id": "s1", "start": 0, "end": 3}, {"id": "s2", "start": 3, "end": 25}]}
            def graded():
                real = E.Job.spawn
                def tap(job, args, **kw):           # the same export, also keeping four frames just before they are compressed
                    if "partial.mp4" in args and args[args.index("-video_size") + 1] == "1920x1080":
                        args = args + ["-map", "0:v", "-vf", "select='eq(n,15)+eq(n,45)+eq(n,70)+eq(n,140)'", "-fps_mode", "passthrough", "-f", "rawvideo", path("before.nv12")]
                    return real(job, args, **kw)
                with mock.patch.object(E.Job, "spawn", tap):
                    return cls.make("graded", project(CLIP, grade=cls.look, shot_grades={"s2": cls.look2}, cuts=[cut(1, 2), cut(4, 5)]), shots, end=8)
            jobs["graded"] = graded
            jobs["plain"] = lambda: cls.make("plain", project(CLIP), end=4)
        with ThreadPoolExecutor(2) as pool:
            cls.done = dict(zip(jobs, pool.map(lambda f: f(), jobs.values())))

    @staticmethod
    def make(name, proj, analysis=None, **kw):
        return E.export(proj, analysis or {}, path(name + ".mp4"), **kw)

    def test_sync_after_many_cuts(self):
        f0, n0 = flashes(path("beeps.mov")); s0 = onsets(sound(path("beeps.mov")))
        f1, n1 = flashes(self.done["beeps"]); s1 = onsets(sound(self.done["beeps"]))
        self.assertEqual((len(f0), len(s0), len(f1), len(s1)), (90, 90, 90, 90))
        gone = lambda f: sum(E.to_frame(c["end"], FPS) - E.to_frame(c["start"], FPS) for c in self.beep_cuts if c["start"] * FPS < f)
        self.assertEqual([f - gone(f) for f in f0], f1)            # every flash on exactly the right frame
        gap = lambda f, s: [float(a / FPS) * 1000 - b / 48.0 for a, b in zip(f, s)]
        drift = [b - a for a, b in zip(gap(f0, s0), gap(f1, s1))]
        print("\n  sync after %d cuts: worst change %.2f ms, last beep %.2f ms" % (len(self.beep_cuts), max(map(abs, drift)), drift[-1]))
        self.assertLess(max(map(abs, drift)), 1.0)

    @unittest.skipUnless(os.path.exists(CLIP), "needs test/clip-home.mov")
    def test_export_matches_preview_math(self):
        """Three things measured apart: the grade, halving the color detail as every normal video does, and compression."""
        # source frame -> output frame, on both sides of a cut and in both shots
        cases = [(15, 15, self.look), (75, 45, self.look), (100, 70, self.look2), (200, 140, self.look2)]
        full = "scale=in_color_matrix=bt709:in_range=tv:in_chroma_loc=left:out_color_matrix=bt709:out_range=tv:%s,format=yuv444p" % E.SWS
        for k, (src, dst, look) in enumerate(cases):
            ff("-i", CLIP, "-map", "0:v:0", "-vf", "select='eq(n,%d)',%s" % (src, full), "-frames:v", "1", "-f", "rawvideo", path("a.yuv"))
            node("""
import {readFileSync,writeFileSync} from 'node:fs';const d=readFileSync(process.argv[1]),N=1920*1080,lut=G.buildLUT(JSON.parse(process.argv[2])),o=new Uint16Array(N*3);
for(let i=0;i<N;i++){const y=(d[i]-16)/219,u=(d[N+i]-128)/224,v=(d[2*N+i]-128)/224,c=G.sampleLUT(lut,[y+1.5748*v,y-.187324*u-.468124*v,y+1.8556*u].map(x=>Math.min(1,Math.max(0,x))));for(let k=0;k<3;k++)o[i*3+k]=Math.round(c[k]*65535)}
writeFileSync(process.argv[3],new Uint8Array(o.buffer));console.log(1)""", path("a.yuv"), json.dumps(look), path("want.rgb"))
            raw = ("-f", "rawvideo", "-video_size", "1920x1080")
            half = "scale=out_color_matrix=bt709:out_range=tv:out_chroma_loc=left:%s,format=yuv420p,%s" % (E.SWS, full)
            ff(*raw, "-pix_fmt", "rgb48le", "-i", path("want.rgb"), "-vf", half, "-f", "rawvideo", path("want.yuv"))
            ff(*raw, "-pix_fmt", "nv12", "-i", path("before.nv12"), "-vf", "select='eq(n,%d)',%s" % (k, full), "-frames:v", "1", "-f", "rawvideo", path("before.yuv"))
            ff("-i", self.done["graded"], "-map", "0:v:0", "-vf", "select='eq(n,%d)',%s" % (dst, full), "-frames:v", "1", "-f", "rawvideo", path("after.yuv"))
            r = node("""
import {readFileSync} from 'node:fs';const [A,B,C]=process.argv.slice(1).map(p=>readFileSync(p)),W=1920,H=1080,N=W*H;
const rgb=(d,i)=>{const y=(d[i]-16)/219,u=(d[N+i]-128)/224,v=(d[2*N+i]-128)/224;return [y+1.5748*v,y-.187324*u-.468124*v,y+1.8556*u].map(x=>Math.min(1,Math.max(0,x)))};
const cmp=(A,B)=>{let sum=0,max=0,n=0,bias=[0,0,0];for(let by=0;by+24<=H;by+=72)for(let bx=0;bx+24<=W;bx+=72){const m=[0,0,0];
 for(let y=by;y<by+24;y++)for(let x=bx;x<bx+24;x++){const i=y*W+x,a=rgb(A,i),b=rgb(B,i);for(let k=0;k<3;k++)m[k]+=(b[k]-a[k])/576*255}
 m.forEach((d,k)=>{bias[k]+=d;sum+=Math.abs(d);max=Math.max(max,Math.abs(d));n++})}return {mean:sum/n,max,bias:Math.max(...bias.map(b=>Math.abs(b*3/n)))}};
console.log(JSON.stringify({grade:cmp(A,B),squeeze:cmp(B,C)}))""", path("want.yuv"), path("before.yuv"), path("after.yuv"))
            print("\n  frame %d: grade vs grade.js average %.2f, worst block %.2f (of 255); compression average %.2f, worst %.2f, bias %.2f" % (
                src, r["grade"]["mean"], r["grade"]["max"], r["squeeze"]["mean"], r["squeeze"]["max"], r["squeeze"]["bias"]))
            self.assertLess(r["grade"]["mean"], 0.4)
            self.assertLess(r["grade"]["max"], 1.5)
            self.assertLess(r["squeeze"]["mean"], 0.8)
            self.assertLess(r["squeeze"]["bias"], 0.6)

    def test_color_tags_read_like_the_browser(self):
        # which matrix Safari and Chrome use was measured with flat patches; here the export must land on the same colors
        patches = [(150, 90, 170), (100, 170, 90), (60, 128, 128), (190, 110, 100)]
        def expect(p, kr, kb, full):
            y, u, v = [(p[0] - (0 if full else 16)) / (255 if full else 219)] + [(c - 128) / (255 if full else 224) for c in p[1:]]
            r, b = y + 2 * (1 - kr) * v, y + 2 * (1 - kb) * u
            return [255 * min(1, max(0, c)) for c in (r, (y - kr * r - kb * b) / (1 - kr - kb), b)]
        hd, tv = (.2126, .0722), (.299, .114)
        for w, h, tags, matrix in [(1280, 720, "", hd), (640, 480, "", tv), (704, 576, "", tv), (720, 480, "", hd), (480, 640, "", hd), (640, 480, "colorspace=bt709:range=tv", hd),
                                   (1280, 720, "colorspace=smpte170m:range=tv", tv), (1280, 720, "colorspace=bt709:range=pc", hd)]:
            raw = b"".join((bytes(patches[min(3, x // (w // 4 // s))][c] for x in range(w // s)) * (h // s)) for c, s in enumerate((1, 2, 2))) * 6
            subprocess.run([FF, "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", "%dx%d" % (w, h), "-r", "30", "-i", "-"] + (["-vf", "setparams=" + tags] if tags else []) +
                           ["-c:v", "libx264", "-qp", "2", "-pix_fmt", "yuv420p", path("tag.mp4")], input=raw, check=True)
            out = E.export(project(path("tag.mp4")), {}, path("tag-%d-%d.mp4" % (w, h)))
            got = ff("-i", out, "-vf", "scale=in_color_matrix=bt709:in_range=tv:out_range=pc:%s,format=rgb24" % E.SWS, "-frames:v", "1", "-f", "rawvideo", "-")
            for i, p in enumerate(patches):
                at = (h // 2 * w + w // 8 + i * (w // 4)) * 3
                want = expect(p, *matrix, tags.endswith("pc"))
                self.assertLess(max(abs(a - b) for a, b in zip(got[at:at + 3], want)), 4, (w, h, tags, i, list(got[at:at + 3]), want))

    @unittest.skipUnless(os.path.exists(CLIP), "needs test/clip-home.mov")
    def test_no_grade_means_no_color_shift(self):
        get = lambda p: ff("-i", p, "-map", "0:v:0", "-frames:v", "100", "-vf", "scale=32:18:flags=area,format=yuv444p", "-f", "rawvideo", "-")
        a, b = get(CLIP), get(self.done["plain"])
        n = 32 * 18
        for c, name in enumerate("YUV"):
            d = [y - x for f in range(100) for x, y in zip(a[(3 * f + c) * n:(3 * f + c + 1) * n], b[(3 * f + c) * n:(3 * f + c + 1) * n])]
            print("\n  untouched %s: bias %.3f" % (name, sum(d) / len(d)), end="")
            self.assertLess(abs(sum(d) / len(d)), 0.25)
            self.assertLess(sum(map(abs, d)) / len(d), 0.5)


class Behaviour(unittest.TestCase):
    def left(self, folder):
        return sorted(os.listdir(folder))

    def test_never_replaces_a_file(self):
        d = path("keep"); os.mkdir(d)
        src, out = path("beeps.mov"), os.path.join(d, "My vlog.mp4")
        with open(out, "w") as f: f.write("precious")
        before = digest(src), os.stat(src).st_mtime_ns
        got = [E.export(project(src), {}, out, quality="draft", end=1) for _ in range(2)]
        self.assertEqual([os.path.basename(g) for g in got], ["My vlog (2).mp4", "My vlog (3).mp4"])
        self.assertEqual(digest(out), hashlib.sha1(b"precious").hexdigest())
        self.assertEqual(self.left(d), ["My vlog (2).mp4", "My vlog (3).mp4", "My vlog.mp4"])
        self.assertEqual(before, (digest(src), os.stat(src).st_mtime_ns))

    def test_cancel_and_failure_leave_nothing(self):
        d = path("cancel"); os.mkdir(d)
        out, stop = os.path.join(d, "x.mp4"), threading.Event()
        with self.assertRaises(E.Cancelled):
            E.export(project(path("beeps.mov"), grade={"exposure": 20}), {}, out, lambda m, p: stop.set() if p > 5 else None, cancelled=stop)
        self.assertEqual(self.left(d), [])
        with open(path("p.json"), "w") as f: json.dump(project(path("beeps.mov"), grade={"exposure": 20}), f)
        with open(path("a.json"), "w") as f: f.write("{}")
        p = subprocess.Popen([sys.executable, os.path.join(HERE, "export.py"), path("p.json"), path("a.json"), out], stderr=subprocess.PIPE)
        for line in p.stderr:
            if b"Making" in line: break
        p.send_signal(signal.SIGTERM)
        self.assertIn(b"cancelled", p.stderr.read()); self.assertEqual(p.wait(5), 1); p.stderr.close()
        self.assertEqual(self.left(d), [])
        with open(path("broken.mov"), "wb") as f: f.write(b"not a video")
        with self.assertRaises(E.ExportError):
            E.export(project(path("beeps.mov"), intro=path("broken.mov")), {}, out)
        self.assertEqual(self.left(d), [])
        E.export(project(path("beeps.mov")), {}, out, quality="draft", end=0.5)
        self.assertEqual(self.left(d), ["x.mp4"])
        ps = subprocess.run(["ps", "-axo", "command"], stdout=subprocess.PIPE).stdout.decode()
        self.assertFalse([l for l in ps.splitlines() if "ffmpeg" in l and d in l])

    def test_volume_and_limiter(self):
        ff("-f", "lavfi", "-i", "color=gray:s=320x180:r=30:d=8", "-f", "lavfi", "-i", "sine=f=500:r=48000:d=8,volume=12dB", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "pcm_s16le", path("tone.mov"))
        v = lambda a, b, db: {"id": "", "start": a, "end": b, "db": db}
        a = sound(E.export(project(path("tone.mov"), volume=[v(1, 2, 3), v(3, 4, -12), v(5, 7, 18)]), {}, path("tone.mp4")))
        rms = lambda t: 10 * math.log10(sum(x * x for x in a[int(t * 48000):int(t * 48000) + 19200]) / 19200 / 32768 ** 2)
        base = rms(0.3)
        self.assertAlmostEqual(rms(1.3) - base, 3, delta=0.15)
        self.assertAlmostEqual(rms(3.3) - base, -12, delta=0.15)
        self.assertLess(max(map(abs, a)) / 32768, 0.93)
        self.assertGreater(rms(5.5) - base, 4)
        self.assertAlmostEqual(rms(7.5) - base, 0, delta=0.15)

    def test_no_clicks_at_cuts(self):
        ff("-f", "lavfi", "-i", "color=gray:s=320x180:r=30:d=6", "-f", "lavfi", "-i", "sine=f=100:r=48000:d=6,volume=12dB", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "pcm_s16le", path("low.mov"))
        cuts = [cut(t + 0.111, t + 0.5) for t in range(1, 5)]
        a = sound(E.export(project(path("low.mov"), cuts=cuts), {}, path("low.mp4")))
        jump = max(abs(a[i + 1] - a[i]) for i in range(4800, len(a) - 4800))
        self.assertLess(jump, 900)                                   # a hard cut would jump by thousands

    def test_intro_captions_and_odd_sources(self):
        # upright phone clip: 44.1 kHz mono, full range, with a landscape intro at another frame rate and loudness
        ff("-f", "lavfi", "-i", "color=0x204060:s=640x360:r=25:d=4", "-f", "lavfi", "-i", "sine=f=300:r=44100:d=4", "-ac", "1", "-c:v", "libx264", "-pix_fmt", "yuvj420p", "-color_range", "pc", "-c:a", "aac", path("flat.mp4"))
        ff("-display_rotation", "90", "-i", path("flat.mp4"), "-c", "copy", path("phone.mp4"))
        ff("-f", "lavfi", "-i", "color=red:s=1280x720:r=30:d=2", "-f", "lavfi", "-i", "sine=f=900:r=48000:d=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", path("intro.mp4"))
        lines = {"lines": [{"start": 1, "end": 3, "text": "Hello from the birthday boy"}]}
        p = project(path("phone.mp4"), intro=path("intro.mp4"), captions=True, cuts=[cut(0, 1)])
        out = E.export(p, lines, path("phone-out.mp4"))
        info = E.probe(out)
        self.assertEqual((info["width"], info["height"], info["frames"]), (360, 640, 50 + 75))
        shot = lambda n: ff("-i", out, "-vf", "select='eq(n,%d)',format=gray" % n, "-frames:v", "1", "-f", "rawvideo", "-")
        low = lambda y: max(y[360 * 495:360 * 620])
        self.assertGreater(low(shot(75)), 200)                       # caption showing, near the bottom
        self.assertLess(max(shot(75)[:360 * 480]), 120)              # and only there
        self.assertLess(low(shot(120)), 120)                         # gone afterwards
        ff("-i", path("flat.mp4"), "-an", "-c", "copy", path("mute.mp4"))
        self.assertEqual(E.probe(E.export(project(path("mute.mp4")), {}, path("mute-out.mp4")))["frames"], 100)


class Review(unittest.TestCase):
    """Defects found in review, each one reproduced here before it was fixed."""

    def test_cleanup_only_touches_our_own_folders(self):
        d = path("sweep"); os.mkdir(d)
        theirs = os.path.join(d, ".vlog-export-987654-backup"); os.mkdir(theirs)
        with open(os.path.join(theirs, "original.mov"), "w") as f: f.write("footage")
        E.export(project(path("beeps.mov")), {}, os.path.join(d, "x.mp4"), quality="draft", end=0.5)
        self.assertEqual(os.listdir(theirs), ["original.mov"])
        # a real crash: our own process is killed outright, then the next export tidies up
        with open(path("pc.json"), "w") as f: json.dump(project(path("beeps.mov"), grade={"exposure": 20}), f)
        with open(path("ac.json"), "w") as f: f.write("{}")
        p = subprocess.Popen([sys.executable, os.path.join(HERE, "export.py"), path("pc.json"), path("ac.json"), os.path.join(d, "y.mp4")], stderr=subprocess.PIPE, start_new_session=True)
        for line in p.stderr:
            if b"Making" in line: break
        os.killpg(p.pid, signal.SIGKILL); p.wait(); p.stderr.close()
        self.assertEqual(len(os.listdir(d)), 3)
        E.export(project(path("beeps.mov")), {}, os.path.join(d, "x.mp4"), quality="draft", end=0.5)
        self.assertEqual(sorted(os.listdir(d)), [".vlog-export-987654-backup", "x (2).mp4", "x.mp4"])
        # a stale record whose folder now holds something else
        with open(os.path.join(E.RECORDS, "f" * 32 + ".json"), "w") as f: json.dump({"path": theirs, "pid": 987654}, f)
        E.sweep()
        self.assertEqual(os.listdir(theirs), ["original.mov"])

    def test_two_exports_racing_for_one_name(self):
        d = path("race"); os.mkdir(d)
        a, b = os.path.join(d, "partial"), os.path.join(d, "Finished.mp4")
        for p, text in ((a, "second"), (b, "first")):
            with open(p, "w") as f: f.write(text)
        with mock.patch.object(E.os, "link", side_effect=OSError(45, "no hard links")), mock.patch.object(E.os.path, "lexists", return_value=False):
            got = E.claim(a, b)
        self.assertEqual(os.path.basename(got), "Finished (2).mp4")
        with open(b) as f: self.assertEqual(f.read(), "first")

    def test_drive_that_cannot_save_safely(self):
        d = path("exfat"); os.mkdir(d)
        with mock.patch.object(E, "rename_new", side_effect=OSError(45, "not supported")):
            with self.assertRaisesRegex(E.ExportError, "folder on this Mac"):
                E.export(project(path("beeps.mov")), {}, os.path.join(d, "x.mp4"), quality="draft", end=0.5)
        self.assertEqual(os.listdir(d), [])

    def test_uneven_frame_rate(self):
        # 30 fps in name only: frames go missing in bursts, and one is held for over a second
        kept = [n for n in range(360) if not (n % 7 == 3 or 5 <= n % 23 <= 9 or 200 < n < 240)]
        level = lambda n: 30 + (n * 5 % 12) * 17
        raw = b"".join(bytes([level(n)]) * (320 * 180) for n in range(360))
        subprocess.run([FF, "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gray", "-s", "320x180", "-r", "30", "-i", "-", "-f", "lavfi", "-i", "sine=d=12",
                        "-vf", "select='not(eq(mod(n,7),3)+between(mod(n,23),5,9)+between(n,201,239))',format=yuv420p", "-fps_mode", "passthrough", "-c:v", "libx264", "-g", "60", "-bf", "2",
                        path("uneven.mov")], input=raw, check=True)
        info = E.probe(path("uneven.mov"))
        self.assertEqual(info["fps"], 30)
        gray = lambda p: ff("-i", p, "-vf", "scale=1:1:flags=area,format=gray", "-fps_mode", "passthrough", "-f", "rawvideo", "-")
        shown = dict(zip(map(level, kept), gray(path("uneven.mov"))))
        def check(out, frames):
            got, want = gray(out), [shown[level(max(k for k in kept if k <= f))] for f in frames]
            self.assertEqual(len(got), len(want))
            self.assertEqual([f for f, a, b in zip(frames, got, want) if abs(a - b) > 5], [])
        for i, (start, end) in enumerate([(None, 11), (6.9, 9), (7.5, 10), (3.1, 5)]):
            check(E.export(project(path("uneven.mov")), {}, path("uneven%d.mp4" % i), start=start, end=end), range(int(round((start or 0) * 30)), int(end * 30)))
        cuts = [cut(1, 3.5), cut(4, 7.2)]
        check(E.export(project(path("uneven.mov"), cuts=cuts), {}, path("unevenc.mp4"), end=11), [f for f in range(330) if not (30 <= f < 105 or 120 <= f < 216)])

    def test_hdr_is_refused(self):
        for trc in ("smpte2084", "arib-std-b67"):
            ff("-f", "lavfi", "-i", "color=gray:s=320x180:r=30:d=1", "-c:v", "libx264", "-vf", "setparams=color_primaries=bt2020:color_trc=%s:colorspace=bt2020nc" % trc, path(trc + ".mp4"))
            for p in (project(path(trc + ".mp4")), project(path("beeps.mov"), intro=path(trc + ".mp4"))):
                with self.assertRaisesRegex(E.ExportError, "HDR"):
                    E.export(p, {}, path("hdr-out.mp4"), quality="draft")

    def test_600_captions_in_one_long_shot(self):
        ff("-f", "lavfi", "-i", "color=black:s=320x180:r=10:d=1200,drawbox=h=60:t=fill:color=white:enable='lt(mod(t+0.001,2),0.35)',format=yuv420p", "-f", "lavfi", "-i", "sine=r=8000:d=1200",
           "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "pcm_s16le", path("long.mov"))
        a = {"lines": [{"start": i * 2 + 0.5, "end": i * 2 + 1.5, "text": "WWWWWWWW %d" % i} for i in range(600)]}
        most, real = [0], E.Job.spawn
        def spy(job, args, **kw):
            most[0] = max(most[0], args.count("-i")); return real(job, args, **kw)
        with mock.patch.object(E.Job, "spawn", spy):
            out = E.export(project(path("long.mov"), captions=True, grade={"exposure": 1}), a, path("long.mp4"), quality="draft")
        self.assertLess(most[0], 20)
        y = ff("-i", out, "-vf", "format=gray", "-f", "rawvideo", "-")
        n = 320 * 180
        self.assertEqual(len(y), 12000 * n)
        flash = [f for f in range(12000) if y[f * n + 320 * 20 + 160] > 120]
        words = [f for f in range(12000) if max(y[f * n + 320 * 135:(f + 1) * n]) > 120]
        self.assertEqual(flash, [f for f in range(12000) if f % 20 < 4])
        self.assertEqual(words, [f for f in range(12000) if 6 <= f % 20 < 17])   # fades in over a tenth of a second, stays .18 s after the last word

    def test_splitting_a_denoised_shot_leaves_no_seam(self):
        if not os.path.exists(CLIP): self.skipTest("needs test/clip-home.mov")
        p, info = project(CLIP, grade={"exposure": 40, "denoise": 100}), E.probe(CLIP)
        pieces = E.plan(p, {}, info["fps"], 100)
        def render(groups):
            return b"".join(subprocess.run(E.decoder_args(CLIP, info, g, (1920, 1080), {pieces[0][2]: "d.cube"}, [], 0), cwd=TMP, stdout=subprocess.PIPE, check=True).stdout for g in groups)
        with open(path("d.json"), "w") as f: json.dump(p["grade"], f)
        subprocess.run([NODE, os.path.join(HERE, "lut.mjs"), path("d.json"), path("d.cube")], check=True)
        whole, split = render(E.groups_of(pieces, info["fps"])), render(E.groups_of(pieces, info["fps"], seconds=2))
        size = 1920 * 1080 * 3 // 2
        self.assertEqual((len(whole), len(split), len(E.groups_of(pieces, info["fps"], seconds=2))), (100 * size, 100 * size, 2))
        at = 60 * size                                               # just after the seam
        off = [abs(a - b) for a, b in zip(whole[at:at + 1920 * 1080:7], split[at:at + 1920 * 1080:7])]
        self.assertLess(sum(off) / len(off), 0.1)

    def test_stacked_boosts_stay_sane(self):
        ff("-f", "lavfi", "-i", "color=gray:s=320x180:r=30:d=4", "-f", "lavfi", "-i", "sine=f=500:r=48000:d=4,volume=-6dB", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "pcm_s16le", path("quiet.mov"))
        a = sound(E.export(project(path("quiet.mov"), volume=[{"start": 1, "end": 2, "db": 30}] * 7 + [{"start": 3, "end": 4, "db": -60}] * 3), {}, path("quiet.mp4")))
        s = sound(path("quiet.mov"))
        rms = lambda x, t: 10 * math.log10(sum(v * v for v in x[int(t * 48000):int(t * 48000) + 19200]) / 19200 + 1e-9)
        self.assertAlmostEqual(rms(a, 0.3), rms(s, 0.3), delta=0.2)
        self.assertAlmostEqual(rms(a, 1.4) - rms(s, 1.4), 20, delta=1)
        self.assertAlmostEqual(rms(a, 3.4) - rms(s, 3.4), -40, delta=1)

    def test_helpers_never_overwrite(self):
        for name in ("mine.mov", "mine.png"):
            with open(path(name), "w") as f: f.write("footage")
        with open(path("g.json"), "w") as f: f.write("{}")
        self.assertNotEqual(subprocess.run([NODE, os.path.join(HERE, "lut.mjs"), path("g.json"), path("mine.mov")], stderr=subprocess.DEVNULL).returncode, 0)
        job = {"W": 320, "H": 180, "fps": [30, 1], "dir": path("draw"), "items": [{"item": {"type": "flash", "dur": 1}, "from": 0, "to": 3}]}
        os.mkdir(path("draw"))
        with open(path("draw/g0-000000.png"), "w") as f: f.write("footage")
        self.assertNotEqual(subprocess.run([NODE, os.path.join(HERE, "graphics.mjs"), "render"], input=json.dumps(job).encode(), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode, 0)
        self.assertEqual(digest(path("draw/g0-000000.png")), hashlib.sha1(b"footage").hexdigest())
        for name in ("mine.mov", "mine.png"):
            self.assertEqual(digest(path(name)), hashlib.sha1(b"footage").hexdigest())


def item(kind, a, b, text="", sound=None, **params):
    return {"id": kind + str(a), "type": kind, "start": a, "end": b, "text": text, "params": params, "sound": sound}


def grays(p, w=64, h=36):
    y = ff("-i", p, "-map", "0:v:0", "-vf", "scale=%d:%d:flags=area,format=gray" % (w, h), "-f", "rawvideo", "-")
    return [y[i:i + w * h] for i in range(0, len(y), w * h)]


def level(a, t, n=0.2):
    a = a[int(t * 48000):int((t + n) * 48000)]
    return 10 * math.log10(sum(x * x for x in a) / len(a) / 32768 ** 2 + 1e-12)


def chromes():
    ps = subprocess.run(["ps", "-axo", "command"], stdout=subprocess.PIPE).stdout.decode("utf-8", "replace")
    return [l for l in ps.splitlines() if TMP in l and ("chrome-" in l or "graphics.mjs" in l or "ffmpeg" in l)]


class Round2(unittest.TestCase):
    """Graphics, freeze and zoom, montages, music."""
    @classmethod
    def setUpClass(cls):
        # brightness climbs by one step per frame, so any frame can be recognised
        ff("-f", "lavfi", "-i", "color=black:s=640x360:r=30:d=8,format=gray,geq=lum='16+mod(N,200)',format=yuv420p", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo:d=8", "-t", "8",
           "-c:v", "libx264", "-qp", "4", "-preset", "ultrafast", "-c:a", "pcm_s16le", path("ramp.mov"))

    def tearDown(self):
        for _ in range(30):             # Chrome's helpers leave a moment after Chrome itself
            if not chromes(): break
            time.sleep(.1)
        self.assertEqual(chromes(), [])

    def test_graphic_on_exact_frames_across_a_cut(self):
        p = project(path("beeps.mov"), cuts=[cut(4, 6)], graphics=[item("custom", 3.5, 7, scene={"layers": [{"kind": "rect", "fade": 0, "x": .5, "y": .8, "w": .3, "h": .1, "color": "#ffffff"}]}), item("word-pop", 4.5, 5.5, "GONE")])
        out = E.export(p, {}, path("gcut.mp4"), end=10)
        seen = [i for i, f in enumerate(grays(out)) if f[29 * 64 + 32] > 120 and f[0] < 60]
        a, b = E.to_frame(3.5, FPS), E.to_frame(4, FPS) + E.to_frame(7, FPS) - E.to_frame(6, FPS)
        flashing = set(i for i, f in enumerate(grays(out)) if f[0] >= 60)
        self.assertEqual(seen, [f for f in range(a, b) if f not in flashing])
        part = E.export(p, {}, path("gpart.mp4"), start=3.6, end=10)          # starting inside the graphic
        s = E.to_frame(3.6, FPS)
        self.assertEqual([i for i, f in enumerate(grays(part)) if f[29 * 64 + 32] > 120 and f[0] < 60], [f - s for f in seen if f >= s])

    def test_freeze_holds_and_sound_carries_on(self):
        y = [f[0] for f in grays(E.export(project(path("ramp.mov"), graphics=[item("freeze", 1, 2, label="")]), {}, path("fr.mp4"), end=3))]
        self.assertEqual(len(y), 90)
        free = [f[0] for f in grays(E.export(project(path("ramp.mov")), {}, path("fr0.mp4"), end=3))]
        self.assertLess(max(y[45:57]) - min(y[45:57]), 3)                  # after the camera flash
        self.assertLess(max(abs(a - b) for a, b in zip(y[:30] + y[62:], free[:30] + free[62:])), 4)
        a = sound(E.export(project(path("beeps.mov"), graphics=[item("freeze", 1.5, 4.5, "")]), {}, path("frs.mp4"), end=5.9))
        self.assertEqual([round(x / 48000) for x in onsets(a)], [0, 1, 2, 3, 4, 5])

    def test_graphics_match_the_preview(self):
        if not os.path.exists(CLIP): self.skipTest("needs test/clip-home.mov")
        g = [item("drama-title", 0, 3, "Sarah"), item("confetti", 0, 3), item("lower-third", 0, 3, "Zuhayr")]
        plain, full = (E.export(project(CLIP, graphics=x), {}, path("m%d.mp4" % len(x)), end=3) for x in ([], g))
        os.mkdir(path("ref"))
        job = {"W": 1920, "H": 1080, "fps": [30000, 1001], "dir": path("ref"), "items": [{"item": dict(x, dur=float(90 / FPS)), "from": 45, "to": 46} for x in g]}
        made = json.loads(subprocess.run([NODE, os.path.join(HERE, "graphics.mjs"), "render"], input=json.dumps(job).encode(), stdout=subprocess.PIPE, check=True).stdout.splitlines()[-1])
        rgb = lambda p, *vf: ff("-i", p, "-vf", ",".join(vf + ("scale=in_color_matrix=bt709:in_range=tv:out_range=pc:flags=bicubic+accurate_rnd+full_chroma_int,format=rgb24",)), "-frames:v", "1", "-f", "rawvideo", "-")
        want, got = bytearray(rgb(plain, "select='eq(n,45)'")), rgb(full, "select='eq(n,45)'")
        for k, m in enumerate(made):
            x0, y0, w, h = m["crop"]
            px = ff("-i", path("ref/g%d-000045.png" % k), "-f", "rawvideo", "-pix_fmt", "rgba", "-")
            for i in range(w * h):
                al = px[i * 4 + 3]
                if al:
                    o = ((y0 + i // w) * 1920 + x0 + i % w) * 3
                    for c in range(3): want[o + c] = (px[i * 4 + c] * al + want[o + c] * (255 - al) + 127) // 255
        off = sum(abs(a - b) for a, b in zip(want, got)) / len(got)
        bias = [sum(got[c::3]) / (len(got) / 3) - sum(want[c::3]) / (len(got) / 3) for c in range(3)]
        print("  graphics, export vs preview drawing: average %.2f of 255, bias %s" % (off, [round(b, 2) for b in bias]))
        self.assertLess(off, 1.5); self.assertLess(max(map(abs, bias)), 0.6)

    def test_twenty_clip_montage_stays_in_sync(self):
        clips = [{"start": (i * 37) % 80 + .8, "end": (i * 37) % 80 + 1.8 + (i % 3) * .37} for i in range(20)]
        for how in ("cut", "flash", "dip", "leak"):
            m = {"id": "m1", "name": "Best bits", "clips": clips, "transition": how, "title": "", "music": None, "voice": True, "use": "separate", "graphics": []}
            out = E.export(project(path("beeps.mov"), montages=[m]), {}, path("mont-%s.mp4" % how), what="m1")
            n, want = 0, []
            for c in clips:
                a, b = E.to_frame(c["start"], FPS), E.to_frame(c["end"], FPS)
                want += [(n + math.ceil((k - .0005) * FPS) - a, float((n - a) / FPS) + k) for k in range(90) if a < k * FPS < b]
                n += b - a
            beeps = [x / 48000 for x in onsets(sound(out))]
            self.assertEqual(len(beeps), len(want))
            worst = max(abs(a - b[1]) for a, b in zip(beeps, want))
            self.assertEqual(E.probe(out)["frames"], n)
            if how == "cut":
                self.assertEqual(flashes(out), ([w[0] for w in want], n))
                print("  sync over a 20-clip montage: sound at most %.2f ms off, picture 0 frames off" % (worst * 1000))
            self.assertLess(worst, .002)

    def test_front_montage_then_intro_then_vlog(self):
        ff("-f", "lavfi", "-i", "color=red:s=640x360:r=30:d=2", "-f", "lavfi", "-i", "sine=f=900:r=48000:d=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", path("intro2.mp4"))
        m = {"id": "m", "name": "Recap", "clips": [{"start": 6, "end": 7}, {"start": 2, "end": 3}], "transition": "cut", "voice": False, "use": "front", "music": "music/bed-upbeat.wav", "graphics": []}
        out = E.export(project(path("ramp.mov"), intro=path("intro2.mp4"), montages=[m], cuts=[cut(2, 8)]), {}, path("front.mp4"))
        y = [f[0] for f in grays(out)]
        self.assertEqual(len(y), 60 + 60 + 60)
        want = [f[0] for f in grays(E.export(project(path("ramp.mov")), {}, path("front0.mp4")))]
        self.assertLess(max(abs(a - b) for a, b in zip(y[:60] + y[120:], want[180:210] + want[60:90] + want[:60])), 6)
        a = sound(out)
        self.assertGreater(level(a, .6), -45); self.assertLess(level(a, 4.5), -80)       # music stays in the montage

    def test_music_ducks_and_effects_land(self):
        ff("-f", "lavfi", "-i", "sine=f=300:r=44100:d=3", "-ac", "1", path("song.wav"))
        words = {"words": [{"start": 3 + i * .3, "end": 3.25 + i * .3, "text": "hey"} for i in range(7)]}
        p = project(path("ramp.mov"), music=[{"id": "", "path": path("song.wav"), "start": 0, "end": 8, "db": -6, "duck": True}])
        a = sound(E.export(p, words, path("duck.mp4")))
        self.assertAlmostEqual(level(a, 4) - level(a, 1.6), -11, delta=.4)
        self.assertAlmostEqual(level(a, 6) - level(a, 1.6), 0, delta=.4)                 # and it started over
        self.assertLess(level(a, 0, .02), level(a, 1.6) - 15)
        half = sound(E.export(p, words, path("duck2.mp4"), start=3.5, end=6))
        self.assertAlmostEqual(level(half, .5), level(a, 4), delta=.4)
        b = sound(E.export(project(path("ramp.mov"), graphics=[item("word-pop", 2, 3, "WOW", "sfx/impact-1.wav")]), {}, path("fx.mp4"), end=4))
        first = next(i for i, v in enumerate(b) if abs(v) > 300) / 48000
        self.assertTrue(1.995 < first < 2.1, first)
        with self.assertRaises(E.ExportError):
            E.export(project(path("ramp.mov"), music=[{"path": "../../server.py", "start": 0, "end": 4}]), {}, path("no.mp4"))

    def test_captions_step_aside_for_titles(self):
        ff("-f", "lavfi", "-i", "color=black:s=640x360:r=30:d=6", "-c:v", "libx264", "-pix_fmt", "yuv420p", path("dark.mov"))
        said = {"words": [{"start": 1.2, "end": 2.4, "text": "WWWWW"}, {"start": 4, "end": 5, "text": "WWWWW"}]}
        rows = lambda f: [y for y in range(90) if max(f[y * 160:(y + 1) * 160]) > 90]
        both = grays(E.export(project(path("dark.mov"), captions=True, graphics=[item("word-pop", 1, 3, "TITLE", y=.8)]), said, path("aside.mp4")), 160, 90)
        alone = grays(E.export(project(path("dark.mov"), graphics=[item("word-pop", 1, 3, "TITLE", y=.8)]), said, path("aside0.mp4")), 160, 90)
        extra = set(rows(both[60])) - set(rows(alone[60]))
        self.assertTrue(extra and max(extra) < min(rows(alone[60])))
        self.assertGreater(min(rows(both[135])), 60)                 # back in the usual place afterwards

    def test_partial_exports_leave_out_what_goes_in_front(self):
        ff("-f", "lavfi", "-i", "color=red:s=640x360:r=30:d=1", "-f", "lavfi", "-i", "sine=f=900:r=48000:d=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", path("intro3.mp4"))
        m = {"id": "m", "name": "Recap", "clips": [{"start": 6, "end": 7}], "transition": "cut", "voice": True, "use": "front", "graphics": []}
        p = project(path("ramp.mov"), intro=path("intro3.mp4"), montages=[m])
        for i, (a, b, seconds) in enumerate([(0, 2, 2), (None, 2, 2), (0, None, 8), (6, None, 2), (None, None, 10)]):
            out = E.export(p, {}, path("part%d.mp4" % i), quality="draft", start=a, end=b)
            self.assertEqual(E.probe(out)["frames"], seconds * 30, (a, b))

    def test_overlapping_zoom_and_freeze_follow_the_shared_rule(self):
        ff("-f", "lavfi", "-i", "color=black:s=640x360:r=30:d=4,drawbox=x=300:y=170:w=40:h=20:t=fill:color=white", "-c:v", "libx264", "-qp", "4", "-pix_fmt", "yuv420p", path("mark.mov"))
        z, f = item("zoom", 1, 3, amount=2, x=.8, y=.7), item("freeze", 1.5, 3.5, "", push=.4, focus_x=.3, focus_y=.3)
        def marker(p):
            out = []
            for y in grays(p, 640, 360):
                lit = [i for i, v in enumerate(y) if v > 128]
                xs, ys = [i % 640 for i in lit], [i // 640 for i in lit]
                out.append(((min(xs) + max(xs) + 1) / 2, (min(ys) + max(ys) + 1) / 2, max(xs) - min(xs) + 1) if lit and len(lit) < 60000 else None)
            return out
        one, two = (marker(E.export(project(path("mark.mov"), graphics=g), {}, path("over%d.mp4" % i))) for i, g in enumerate([[z, f], [f, z]]))
        for a, b in zip(one, two):
            self.assertEqual(a is None, b is None)
            if a: self.assertLess(max(abs(x - y) for x, y in zip(a, b)), 1.1)
        code = "import * as G from %s; const [z, f] = JSON.parse(process.argv[1]); console.log(JSON.stringify([...Array(120).keys()].map(n => { const t = n / 30 + 1e-6, on = [z, f].filter(i => t >= i.start && t < i.end).map(i => [i, t - i.start]), c = G.camera(on); return c && [c.scale, c.x, c.y, c.hold?.type ?? null]; })))" % json.dumps("file://" + HERE + "/graphics.js")
        rule = json.loads(subprocess.run([NODE, "--input-type=module", "-e", code, json.dumps([z, f])], stdout=subprocess.PIPE, check=True).stdout)
        self.assertEqual(rule[60][3], "freeze")
        for n, (got, c) in enumerate(zip(one, rule)):
            if got is None: continue                                   # the camera flash
            s, x, y = c[:3] if c else (1, .5, .5)
            want = (640 * (x + s * (.5 - x)), 360 * (y + s * (.5 - y)), 40 * s)
            self.assertLess(max(abs(a - b) for a, b in zip(got, want)), 1.6, (n, got, want))
        for a, b in zip(rule, rule[1:]):                               # never jumps from one focus to the other
            if a and b: self.assertLess(abs(a[0] * (a[1] - .5) - b[0] * (b[1] - .5)), .2)

    def test_graphics_without_newer_canvas_features(self):
        # older Safari: no OffscreenCanvas, no roundRect. Same pictures, and captions still step aside.
        script = path("old.mjs")
        with open(script, "w") as f: f.write("""
import {withChrome, prepare} from %s;
await withChrome(%s, 1, async ([p]) => { await prepare(p, true); console.log(await p.run(`(() => {
  const paint = () => Object.keys(G.TEMPLATES).filter(k => k !== 'custom').map(type => { const c = Object.assign(document.createElement('canvas'), {width: 640, height: 360}), g = c.getContext('2d', {willReadFrequently: true}), T = G.TEMPLATES[type]; let e = ''; try { G.draw(g, 640, 360, {id: 'a', type, start: 0, end: T.length, text: T.text || '', params: {}}, T.length * .5); } catch (x) { e = String(x); } return [type, e, g.getImageData(0, 0, 640, 360).data]; });
  const room = () => { try { return G.makeRoom([{start: 0, end: 1, words: []}], [{item: {type: 'word-pop', text: 'HI', params: {}, dur: 1}, start: 0, end: 1}], 640, 360)[0].avoid?.length || 0; } catch (x) { return String(x); } };
  const O = OffscreenCanvas, C = CanvasRenderingContext2D.prototype, R = C.roundRect; delete globalThis.OffscreenCanvas; delete C.roundRect;
  const old = paint(), aside = room(), make = document.createElement; document.createElement = () => { throw new Error('no canvas'); }; const none = room(); document.createElement = make; globalThis.OffscreenCanvas = O; C.roundRect = R; const now = paint();
  return JSON.stringify({aside, none, bad: old.map(([type, e, d], i) => { let far = 0; for (let k = 0; k < d.length; k++) far = Math.max(far, Math.abs(d[k] - now[i][2][k])); return [type, e || now[i][1], far]; }).filter(x => x[1] || x[2] > 24)}); })()`)); });""" % (json.dumps("file://" + HERE + "/graphics.mjs"), json.dumps(TMP)))
        r = subprocess.run([NODE, script], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.assertEqual(r.returncode, 0, r.stderr.decode()[:600])
        self.assertEqual(json.loads(r.stdout), {"aside": 1, "none": 0, "bad": []})

    def test_long_text_stays_readable(self):
        script = path("long.mjs")
        with open(script, "w") as f: f.write("""
import {withChrome, prepare} from %s;
await withChrome(%s, 1, async ([p]) => { await prepare(p); console.log(await p.run(`(() => {
  const en = 'The night Example turned ninety nine and nobody told him about the cake, so Sarah hid it behind the bookshelf and everyone waited in the dark until he finally came home from work, tired and very hungry!!'.slice(0, 200);
  const ur = 'سالگرہ مبارک ظہیر 🎉 آج کی رات بہت خاص ہے 🎂 ہم سب نے مل کر کیک چھپایا اور اندھیرے میں انتظار کیا ❤️ جب وہ گھر آیا تو سب نے زور سے کہا 🥳 اور پھر ہم نے کھانا کھایا اور خوب ہنسے 😂 یہ رات ہمیشہ یاد رہے گی اور سب خوش تھے'.slice(0, 200);
  const word = 'W' + 'o'.repeat(198) + 'w', bad = [], real = CanvasRenderingContext2D.prototype, plain = s => s.replace(/[*\\\\s\\\\u200f]/g, '').toLowerCase();
  for (const [W, H] of [[1920, 1080], [1080, 1920]]) for (const type of ['word-pop', 'drama-title', 'chapter', 'lower-third', 'place', 'date', 'count-up', 'note-arrow', 'subscribe', 'freeze', 'custom']) for (const text of [en, ur, word]) {
    const T = G.TEMPLATES[type], item = {id: 'a', type, start: 0, end: T.length, text, params: type === 'custom' ? {scene: {layers: [{kind: 'text', text, size: .12, y: .8, x: .7}]}} : {}}, seen = new Map(), saved = [];
    for (const P of [CanvasRenderingContext2D.prototype, OffscreenCanvasRenderingContext2D.prototype]) { const old = P.fillText; saved.push([P, old]); P.fillText = function (s, x, y, max) { const m = this.getTransform(), k = Math.hypot(m.a, m.b), px = parseFloat(/([\\\\d.]+)px/.exec(this.font)[1]) * k, w = this.measureText(s).width * k, at = m.transformPoint({x, y}), l = this.textAlign === 'center' ? at.x - w / 2 : at.x; if (plain(s).length && plain(text).includes(plain(s).replace('…', '')) ) { seen.set(s + '|' + Math.round(at.x) + ',' + Math.round(at.y), [s, px, l, l + w, at.y, max !== undefined && this.measureText(s).width > max + 1]); } return old.apply(this, arguments); }; }
    const c = Object.assign(document.createElement('canvas'), {width: W, height: H}).getContext('2d'); G.draw(c, W, H, item, T.length * .6); for (const [P, old] of saved) P.fillText = old;
    const all = [...seen.values()].filter(v => v[1] > 39 || plain(v[0]).length > 1), out = all.filter(v => v[1] < 39.9 || v[2] < W * .03 || v[3] > W * .97 || v[4] < H * .03 || v[4] > H * .97 || v[5]);
    const joined = plain(all.map(v => v[0]).join('')); if (!all.length || out.length || joined.includes('…') || joined.length < plain(text).length) bad.push([type, W, text.slice(0, 5), all.length, joined.length, out.slice(0, 2)]);
  } return JSON.stringify(bad); })()`)); });""" % (json.dumps("file://" + HERE + "/graphics.mjs"), json.dumps(TMP)))
        r = subprocess.run([NODE, script], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.assertEqual(r.returncode, 0, r.stderr.decode()[:600])
        self.assertEqual([], json.loads(r.stdout), r.stdout.decode())

    def test_cancel_while_drawing(self):
        d = path("drawing"); os.mkdir(d)
        stop = threading.Event()
        say = lambda m, pct: stop.set() if "graphics" in m and " of " in m else None
        with self.assertRaises(E.Cancelled):
            E.export(project(CLIP if os.path.exists(CLIP) else path("ramp.mov"), graphics=[item("confetti", 0, 20)]), {}, os.path.join(d, "x.mp4"), say, cancelled=stop)
        self.assertEqual(os.listdir(d), [])
        with open(path("kp.json"), "w") as f: json.dump(project(path("beeps.mov"), graphics=[item("confetti", 0, 60)]), f)
        with open(path("ka.json"), "w") as f: f.write("{}")
        p = subprocess.Popen([sys.executable, os.path.join(HERE, "export.py"), path("kp.json"), path("ka.json"), os.path.join(d, "y.mp4")], stderr=subprocess.PIPE, start_new_session=True)
        for line in p.stderr:
            if b" of " in line: break
        os.killpg(p.pid, signal.SIGKILL); p.wait(); p.stderr.close()         # even a hard kill must not leave Chrome behind
        for _ in range(50):
            if not chromes(): break
            time.sleep(.1)
        self.assertEqual(chromes(), [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
