#!/usr/bin/env python3
"""Tests for server.py: /usr/bin/python3 test_server.py
Runs its own server on a spare port with a throwaway cache. Analysis is a stand-in; exports use the real export.py."""
import http.client, json, os, shutil, socket, subprocess, sys, tempfile, time, unittest
from pathlib import Path
from urllib.parse import quote

HERE = Path(__file__).resolve().parent
FAKE = '''
import json, shutil, subprocess, time, os
from pathlib import Path
def analyze(source, cache_dir, say, cancelled):
    d = Path(cache_dir); print("noise on stdout")
    for i in range(30 if "slow" in source else 1):
        say("Watching the video", i); time.sleep(.1)
        if cancelled.is_set(): raise RuntimeError("canceled")
    if "broken" in source: raise RuntimeError("the test broke it")
    shutil.copy(source, d / "proxy.mp4")
    a = {"duration": 60, "fps": 30, "width": 320, "height": 180, "proxy": "proxy.mp4", "peaks": [0.1] * 600, "words": [], "grades": [], "suggestions": [],
         "shots": [{"id": "s1", "start": 0, "end": 60, "thumb": "", "luma": .3, "look": "ok"}], "lines": [{"start": 1, "end": 2, "text": "hello"}]}
    (d / "analysis.json").write_text(json.dumps(a)); say("Ready", 100)
'''
FAKE_CREATE = '''
import time
def make(analysis, project, wish, at=None, previous=None, templates=None, faces=None, cancelled=None):
    for _ in range(50 if "slow" in wish else 0):
        time.sleep(.1)
        if cancelled.is_set(): raise RuntimeError("canceled")
    return {"note": wish, "ops": [{"op": "add_graphic", "item": {"id": "g"}}], "at": at, "previous": previous and {k: previous[k] for k in ("note", "ops")}, "picked": project["picked"]}
'''


def make(path, size="320x180", secs=60, look="testsrc2=s={}:r=30:d={}"):
    subprocess.run([shutil.which("ffmpeg") or "/opt/homebrew/bin/ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", look.format(size, secs), "-f", "lavfi", "-i", f"sine=r=48000:d={secs}",
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(path)], check=True)


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(os.path.realpath(tempfile.mkdtemp(prefix="vlog-test-")))
        cls.vlogs, cls.bin = cls.tmp / "vlogs", cls.tmp / "bin"
        for d in (cls.vlogs / "Episode 1", cls.vlogs / "intro", cls.tmp / "engine", cls.bin):
            d.mkdir(parents=True)
        (cls.tmp / "engine/analyze.py").write_text(FAKE)
        for f in ("export.py", "lut.mjs", "grade.js", "graphics.js", "graphics.mjs", "caption_styles.js"):
            shutil.copy(HERE / f, cls.tmp / "engine" / f)
        os.symlink(HERE / "kit", cls.tmp / "engine/kit")
        (cls.tmp / "engine/create.py").write_text(FAKE_CREATE)
        for name in ("osascript", "open"):
            (cls.bin / name).write_text(f'#!/bin/sh\necho "$@" >> "{cls.tmp}/{name}.log"\ncat "{cls.tmp}/{name}.out" 2>/dev/null\n')
            (cls.bin / name).chmod(0o755)
        make(cls.tmp / "base.mp4")
        make(cls.vlogs / "intro/intro.mp4", secs=1)
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            cls.port = s.getsockname()[1]
        cls.start_server()

    @classmethod
    def start_server(cls):
        env = {**os.environ, "VLOG_PORT": str(cls.port), "VLOG_CACHE": str(cls.tmp / "cache"), "VLOG_ENGINE": str(cls.tmp / "engine"),
               "VLOG_FOLDER": str(cls.vlogs), "VLOG_LEASE": "2", "PATH": f"{cls.bin}:{os.environ['PATH']}"}
        cls.log = open(cls.tmp / "server.log", "a")
        cls.proc = subprocess.Popen([sys.executable, str(HERE / "server.py")], env=env, stdout=cls.log, stderr=cls.log)
        for _ in range(100):
            try:
                return socket.create_connection(("127.0.0.1", cls.port), 2).close()
            except OSError:
                time.sleep(.05)
        raise RuntimeError("server didn't start")

    @classmethod
    def restart(cls):
        cls.proc.kill()
        cls.proc.wait()
        cls.log.close()
        cls.start_server()

    @classmethod
    def tearDownClass(cls):
        cls.proc.kill()
        cls.proc.wait()
        cls.log.close()
        shutil.rmtree(cls.tmp)

    def ask(self, method, path, body=None, **headers):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        h = {"Origin": f"http://127.0.0.1:{self.port}"} if method == "POST" else {}
        h.update({k.replace("_", "-"): v for k, v in headers.items() if v is not None})
        if headers.get("Origin", 1) is None:
            h.pop("Origin", None)
        c.request(method, path, None if body is None else body if isinstance(body, (bytes, str)) else json.dumps(body), h)
        r = c.getresponse()
        data = r.read()
        c.close()
        return r, data

    def post(self, path, body=None, code=200):
        r, d = self.ask("POST", "/api/" + path, body or {})
        self.assertEqual(r.status, code, d)
        return json.loads(d)

    def get(self, path):
        return json.loads(self.ask("GET", "/api/" + path)[1])

    count = 0

    def video(self, name, folder=None):
        """A new video with its own content and date, so its own project."""
        ServerTest.count += 1
        f = (folder or self.vlogs) / name
        shutil.copy(self.tmp / "base.mp4", f)
        with open(f, "ab") as fh:
            fh.write(b"\0\0\0\x10free%08d" % self.count)
        os.utime(f, (1.6e9 + self.count * 100,) * 2)
        return f

    def settle(self, pid, secs=60):
        for _ in range(secs * 20):
            j = self.get("job/" + pid)
            if j["state"] not in ("queued", "running"):
                return j
            time.sleep(.05)
        self.fail("job never finished")

    def ready(self, name):
        f = self.video(name)
        pid = self.post("open", {"path": str(f)})["id"]
        self.assertEqual(self.settle(pid)["state"], "done")
        return f, pid

    def test_only_this_mac_and_this_page(self):
        self.assertEqual(self.ask("GET", "/")[0].status, 200)
        for host in ("evil.example", f"evil.example:{self.port}", "127.0.0.1"):
            self.assertEqual(self.ask("GET", "/api/projects", Host=host)[0].status, 403)
        for origin in ("http://evil.example", "null", None, f"https://127.0.0.1:{self.port}"):
            self.assertEqual(self.ask("POST", "/api/open", {"path": "/x.mov"}, Origin=origin)[0].status, 403)
        self.assertEqual(self.ask("POST", "/api/open", "[1]")[0].status, 400)
        self.assertEqual(self.ask("POST", "/api/open", "{bad")[0].status, 400)
        self.post("open", {"path": "/etc/passwd"}, 400)
        self.post("open", {}, 400)

    def test_files_and_ranges(self):
        f, pid = self.ready("ranges.mp4")
        whole = f.read_bytes()
        url = f"/media/{pid}/proxy.mp4"
        r, d = self.ask("GET", url)
        self.assertEqual((r.status, d == whole, r.getheader("Accept-Ranges")), (200, True, "bytes"))
        n = len(whole)
        for rng, a, b in (("bytes=0-9", 0, 10), ("bytes=100-", 100, n), ("bytes=-7", n - 7, n), (f"bytes=5-{n * 9}", 5, n)):
            r, d = self.ask("GET", url, Range=rng)
            self.assertEqual((r.status, d == whole[a:b], r.getheader("Content-Range")), (206, True, f"bytes {a}-{b - 1}/{n}"), rng)
        self.assertEqual(self.ask("GET", url, Range=f"bytes={n}-")[0].status, 416)
        for bad in (f"/media/{pid}/../../base.mp4", f"/media/{pid}/%2e%2e/%2e%2e/base.mp4", f"/media/{pid}//etc/passwd", f"/media/{pid}/project.json",
                    "/media/../server.py", "/server.py", "/PLAN.md", "/media/zzzzzzzzzzzz/proxy.mp4"):
            self.assertEqual(self.ask("GET", bad)[0].status, 404, bad)

    def test_save_checks_what_it_gets(self):
        f, pid = self.ready("clean.mp4")
        d = self.get("project/" + pid)
        p = d["project"]
        out = self.post("project/" + pid, {"project": {**p, "source": "/etc/passwd", "grade": {"exposure": 500, "junk": 1}, "captions": 1}, "rev": d["rev"], "tab": "t"}) and self.get("project/" + pid)["project"]
        self.assertEqual((out["source"], out["grade"]["exposure"], "junk" in out["grade"], out["captions"]), (str(f), 100, False, True))
        for bad in ({"cuts": [{"id": "a", "start": "0", "end": 1}]}, {"decisions": {"a": "maybe"}}, {"intro": "relative.mp4"}, {"grade": {"exposure": True}}, {"cuts": 3}):
            self.post("project/" + pid, {"project": {**p, **bad}, "rev": d["rev"], "tab": "t"}, 400)
        self.assertFalse(list((self.tmp / "cache" / pid).glob(".project*")))

    def send(self, pid, proj, rev, tab="t", seq=1, code=200, **more):
        return self.post("project/" + pid, {"project": proj, "rev": rev, "tab": tab, "seq": seq, **more}, code)

    def test_stale_or_unknown_saves_never_overwrite(self):
        _, pid = self.ready("stale.mp4")
        d = self.get("project/" + pid)
        p, rev = d["project"], d["rev"]
        new = self.send(pid, {**p, "decisions": {"a": "accepted"}}, rev, "one", 1, last=True)["rev"]
        self.assertEqual(new, rev + 1)
        for based in (rev, new + 5, -1):
            self.send(pid, {**p, "captions": True}, based, "two", 1, 409)
        self.restart()                    # finding 4: a restart forgets nothing that matters
        self.send(pid, {**p, "captions": True}, rev, "two", 2, 409)
        now = self.get("project/" + pid)
        self.assertEqual((now["rev"], now["project"]["decisions"], now["project"]["captions"]), (new, {"a": "accepted"}, False))

    def test_one_tab_may_follow_up_before_it_hears_back(self):
        _, pid = self.ready("late.mp4")
        d = self.get("project/" + pid)
        p, rev = d["project"], d["rev"]
        cut = [{"id": "c", "start": 1, "end": 2, "from": "manual"}]
        cuts = lambda: len(self.get("project/" + pid)["project"]["cuts"])
        self.send(pid, {**p, "cuts": cut}, rev, seq=1)
        self.send(pid, {**p, "cuts": []}, rev, seq=2)      # undone before the first answer came back
        self.assertEqual(cuts(), 0)
        self.send(pid, {**p, "cuts": cut}, rev, seq=1)     # the first one again, late
        self.assertEqual(cuts(), 0)
        self.restart()
        self.send(pid, {**p, "cuts": cut}, rev, seq=3)     # still the same tab, still in order
        self.assertEqual(cuts(), 1)

    def test_a_late_save_never_undoes_a_newer_one(self):
        _, pid = self.ready("order.mp4")
        d = self.get("project/" + pid)
        p, rev = d["project"], d["rev"]
        cut = {**p, "cuts": [{"id": "c", "start": 1, "end": 2, "from": "manual"}]}
        now = lambda: (len(self.get("project/" + pid)["project"]["cuts"]), self.get("project/" + pid)["rev"])
        self.send(pid, p, rev, seq=2)          # made and undone again, and the second save got here first
        self.send(pid, cut, rev, seq=1)
        self.assertEqual(now(), (0, rev))
        self.restart()
        self.send(pid, cut, rev, seq=1)
        self.assertEqual(now(), (0, rev))
        self.send(pid, cut, rev, seq=3)
        self.assertEqual(now(), (1, rev + 1))
        self.send(pid, p, rev, seq=3, last=True)      # a repeat, but it does say that the tab is gone
        self.assertEqual(now(), (1, rev + 1))
        self.assertTrue(self.post("edit/" + pid, {"tab": "other"})["editing"])

    def test_a_late_save_loses_even_after_another_tab(self):
        """A changed something, undid it and closed. B then saved, and only then does A's first save arrive."""
        for n, (restart, change) in enumerate(((False, False), (True, False), (False, True), (True, True))):
            _, pid = self.ready(f"between {n}.mp4")
            d = self.get("project/" + pid)
            p, rev = d["project"], d["rev"]
            on, cut = {**p, "captions": True}, {**p, "cuts": [{"id": "c", "start": 1, "end": 2, "from": "manual"}]}
            state = lambda: (lambda d: (d["rev"], d["project"]["captions"], len(d["project"]["cuts"])))(self.get("project/" + pid))
            self.send(pid, p, rev, "A", 2, last=True)
            self.send(pid, cut if change else p, rev, "B", 1, last=True)
            was = state()
            self.assertEqual(was, (rev + change, False, int(change)))
            if restart:
                self.restart()
            for tab, seq, based in (("A", 1, rev), ("A", 1, was[0]), ("A", 2, was[0]), ("B", 1, was[0])):
                r, _ = self.ask("POST", "/api/project/" + pid, {"project": on, "rev": based, "tab": tab, "seq": seq, "last": True})
                self.assertIn(r.status, (200, 409))
                self.assertEqual(state(), was)
            self.assertTrue(self.post("edit/" + pid, {"tab": "C"})["editing"])     # and a late one never takes the place either
            self.post("edit/" + pid, {"tab": "C", "release": True})
            self.send(pid, on if not change else {**on, "cuts": cut["cuts"]}, was[0], "A again", 1)      # the same page, loaded again: a new name, counting from 1
            self.assertEqual(state(), (was[0] + 1, True, int(change)))
            self.send(pid, cut if change else p, was[0], "A again", 2)
            self.assertEqual(state(), (was[0] + 2, False, int(change)))

    def test_unreadable_project_is_left_alone(self):
        f, pid = self.ready("hurt.mp4")
        d = self.get("project/" + pid)
        j = self.tmp / "cache" / pid / "project.json"
        good = j.read_bytes()
        def refused():
            self.post("open", {"path": str(f)}, 500)
            self.send(pid, d["project"], d["rev"], code=500)
            self.post("export/" + pid, {"quality": "draft"}, 500)
            self.post("make/" + pid, {"wish": "x"}, 500)
            self.post("edit/" + pid, {"tab": "t"}, 500)
            self.assertEqual(self.ask("GET", "/api/project/" + pid)[0].status, 500)
            self.get("projects")
        j.write_bytes(good[:60])
        refused()
        self.assertEqual(j.read_bytes(), good[:60])
        j.write_bytes(good)
        j.chmod(0)
        refused()
        j.chmod(0o600)
        self.assertEqual(j.read_bytes(), good)
        self.assertEqual(self.post("open", {"path": str(f)})["id"], pid)

    def test_version_one_projects(self):
        """With a fingerprint, from before there was one, and with the null that version 1 left when it saved such a project."""
        for mark in ("kept", "absent", "null"):
            f, pid = self.ready(f"one {mark}.mp4")
            j = self.tmp / "cache" / pid / "project.json"
            old = json.loads(j.read_text())
            old.update(grade={**old["grade"], "warmth": 12}, shot_grades={"s1": {**old["grade"], "exposure": 9}}, cuts=[{"id": "c", "start": 1, "end": 2, "from": "manual"}],
                       volume=[{"id": "v", "start": 3, "end": 4, "db": 6, "from": "loud"}], decisions={"loud": "accepted", "x": "rejected"}, rev=7, by={"tab": "o", "seq": 3, "from": 6, "seen": {"o": 3}})
            right = old["print"]
            if mark != "kept":
                old.pop("print")
            if mark == "null":
                old["print"] = None
            edits = {k: v for k, v in old.items() if k not in ("print", "source", "rev", "by")}
            real = f.read_bytes()
            same = lambda: self.assertEqual({k: v for k, v in self.get("project/" + pid)["project"].items() if k not in ("print", "source")}, edits)
            j.write_text(json.dumps(old))
            when = f.stat().st_mtime
            make(f, secs=20)                                                  # some other video, put in the same place under the same name
            self.assertTrue(self.get("project/" + pid)["missing"])
            self.post("export/" + pid, {"quality": "draft"}, 409)
            same()
            f.write_bytes(real)
            os.utime(f, (when, when))
            far = self.tmp / f"far {mark}.mp4"
            f.rename(far)                                                     # it was moved away before it had a fingerprint
            self.assertTrue(self.get("project/" + pid)["missing"])
            wrong = self.vlogs / f"wrong {mark}.mp4"
            make(wrong, secs=50)
            self.assertIn("different video", self.post("open", {"path": str(wrong), "expect": pid, "sure": True}, 409)["error"])
            wrong.unlink()
            same()
            self.send(pid, self.get("project/" + pid)["project"], 7, seq=1)       # looked at and saved while it's gone
            self.assertEqual(json.loads(j.read_text())["rev"], 7)
            self.assertEqual(self.post("open", {"path": str(far), "expect": pid})["id"], pid)
            self.assertEqual(json.loads(j.read_text())["print"], right)
            same()
            j.write_text(json.dumps({**old, "source": str(far)}))             # still in its place: the fingerprint is filled in quietly
            d = self.get("project/" + pid)
            self.assertEqual((d["missing"], d["rev"], d["project"]["print"]), (False, 7, right))
            same()
            self.assertEqual(self.post("open", {"path": str(far)})["id"], pid)
            same()

    def test_early_project_only_links_by_size_and_date(self):
        for mark in ("absent", "null"):
            f, pid = self.ready(f"early {mark}.mp4")
            j = self.tmp / "cache" / pid / "project.json"
            old = json.loads(j.read_text())
            right = old.pop("print")
            old.update(captions=True, cuts=[{"id": "c", "start": 1, "end": 2, "from": "manual"}], rev=7)
            if mark == "null":
                old["print"] = None
            j.write_text(json.dumps(old))
            before, real = j.read_bytes(), self.tmp / f"early real {mark}.mp4"
            f.rename(real)
            def asks():
                self.assertTrue(self.get("project/" + pid)["missing"])
                self.assertTrue(next(p for p in self.get("projects")["projects"] if p["id"] == pid)["missing"])
                self.post("export/" + pid, {"quality": "draft"}, 409)
                r = self.post("open", {"path": str(f), "expect": pid}, 409)
                self.assertTrue(r["confirm"])
                self.assertIn("can't tell", r["error"])
                self.assertEqual(j.read_bytes(), before)          # nothing was written
            make(f, "160x90", look="color=red:s={}:r=10:d={}")    # the same name, folder and length, but another video
            asks()
            shutil.copy(real, f)                                  # the right one, with a new date: still up to the person
            os.utime(f, (1.5e9, 1.5e9))
            asks()
            self.post("open", {"path": str(f), "expect": pid, "sure": True})
            now = self.get("project/" + pid)
            self.assertEqual((now["missing"], now["rev"], now["project"]["print"], now["project"]["cuts"], now["project"]["captions"]), (False, 7, right, old["cuts"], True))

    def test_many_tabs_in_between(self):
        _, pid = self.ready("many tabs.mp4")
        d = self.get("project/" + pid)
        p, rev = d["project"], d["rev"]
        self.send(pid, p, rev, "A", 2, last=True)
        for n in range(150):
            self.send(pid, p, rev, f"tab {n}", 1, last=True)
        self.assertEqual(self.send(pid, p, rev, "A", 2, last=True)["rev"], rev)       # the same save again: it did work, so no complaint
        self.restart()
        self.ask("POST", "/api/project/" + pid, {"project": {**p, "captions": True}, "rev": rev, "tab": "A", "seq": 1})
        d = self.get("project/" + pid)
        self.assertEqual((d["rev"], d["project"]["captions"]), (rev, False))
        self.send(pid, {**p, "captions": True}, rev, "new", 1)
        self.assertEqual(self.get("project/" + pid)["rev"], rev + 1)

    def test_one_tab_edits_at_a_time(self):
        _, pid = self.ready("lease.mp4")
        d = self.get("project/" + pid)
        p, rev = d["project"], d["rev"]
        ask = lambda tab, **kw: self.post("edit/" + pid, {"tab": tab, **kw})
        self.assertTrue(ask("one")["editing"])
        self.assertFalse(ask("two")["editing"])
        self.send(pid, p, rev, "two", 1, 409)
        self.assertFalse(ask("one")["wanted"])
        self.assertFalse(ask("two", take=True)["editing"])
        self.assertTrue(ask("one")["wanted"])
        self.send(pid, {**p, "captions": True}, rev, "one", 1, last=True)      # saves and lets go
        got = ask("two", take=True)
        self.assertEqual((got["editing"], got["rev"]), (True, rev + 1))
        self.restart()                                                          # the editing tab keeps its place
        self.assertFalse(ask("one")["editing"])
        self.assertTrue(ask("two")["editing"])
        time.sleep(2.2)                                                         # it crashed: the place opens up
        self.assertTrue(ask("one")["editing"])

    def test_disk_full_does_not_stop_the_queue(self):
        a = self.post("open", {"path": str(self.video("slow full.mp4"))})["id"]
        d = self.tmp / "cache" / a
        time.sleep(.5)
        os.chmod(d, 0o500)                # job.json can't be written any more
        try:
            j = self.settle(a)
        finally:
            os.chmod(d, 0o700)
        self.assertIn(j["state"], ("failed", "done"))
        self.assertEqual(self.ready("after full.mp4")[1] != a, True)

    def test_another_video_in_the_old_place(self):
        f, pid = self.ready("swap.mp4")
        when = f.stat().st_mtime
        old = self.tmp / "swap elsewhere.mp4"
        f.rename(old)
        shutil.copy(old, f)              # same size, other content, other date
        with open(f, "r+b") as fh:
            fh.seek(f.stat().st_size // 2)
            fh.write(b"different" * 1000)
        d = self.get("project/" + pid)
        self.assertTrue(d["missing"])
        self.post("export/" + pid, {"quality": "draft"}, 409)
        self.assertIn("different video", self.post("open", {"path": str(f), "expect": pid}, 409)["error"])
        os.utime(f, (when, when))                   # now they even share size and date
        self.assertIn("same size and date", self.post("open", {"path": str(f)}, 409)["error"])
        self.assertEqual(self.post("open", {"path": str(old), "expect": pid})["id"], pid)
        self.assertFalse(self.get("project/" + pid)["missing"])

    def test_test_videos_stay_out_of_the_real_list(self):
        env = {k: v for k, v in os.environ.items() if k != "VLOG_CACHE"}
        r = subprocess.run([sys.executable, str(HERE / "server.py")], env={**env, "VLOG_PORT": "1"}, capture_output=True, text=True, timeout=10)
        self.assertIn("VLOG_CACHE", r.stderr)

    def test_moved_and_renamed_video_keeps_its_project(self):
        f, pid = self.ready("before.mp4")
        d = self.get("project/" + pid)
        self.post("project/" + pid, {"project": {**d["project"], "decisions": {"keep": "accepted"}}, "rev": d["rev"], "tab": "t"})
        new = self.vlogs / "Episode 1" / "New name.mp4"
        f.rename(new)
        d = self.get("project/" + pid)   # found by itself inside the vlogs folder
        self.assertEqual((d["missing"], d["project"]["source"], d["project"]["decisions"]), (False, str(new), {"keep": "accepted"}))
        far = self.tmp / "elsewhere.mp4"
        new.rename(far)
        d = self.get("project/" + pid)   # outside it: say so, and keep the project open
        self.assertEqual((d["missing"], d["project"]["decisions"]), (True, {"keep": "accepted"}))
        self.assertIn("can't find", self.post("export/" + pid, {"quality": "draft"}, 409)["error"])
        other = self.video("other.mp4")
        self.assertIn("different video", self.post("open", {"path": str(other), "expect": pid}, 409)["error"])
        self.assertEqual(self.post("open", {"path": str(far), "expect": pid})["id"], pid)
        d = self.get("project/" + pid)
        self.assertEqual((d["missing"], d["project"]["source"], d["project"]["decisions"]), (False, str(far), {"keep": "accepted"}))

    def test_half_finished_analysis_carries_on(self):
        f, pid = self.ready("half.mp4")
        a = self.tmp / "cache" / pid / "analysis.json"
        a.write_text(json.dumps({**json.loads(a.read_text()), "partial": True}))
        self.post("export/" + pid, {"quality": "draft"}, 409)
        self.post("make/" + pid, {"wish": "shorter"}, 409)
        self.assertFalse(next(p for p in self.get("projects")["projects"] if p["id"] == pid)["ready"])
        self.post("open", {"path": str(f)})
        self.assertEqual(self.settle(pid)["state"], "done")
        self.assertNotIn("partial", self.get("project/" + pid)["analysis"])

    def test_suggested_videos(self):
        self.video("Second.mov", self.vlogs / "Episode 1")
        self.video("Birthday.mov", self.vlogs / "Episode 1")
        for made in ("Second - edited (2).mp4", "Ishq-e-Be-Sabab - Episode 1.mp4", "Ishq-e-Be-Sabab - Episode 12 (2).mp4"):
            self.video(made, self.vlogs / "Episode 1")
        names = [s["name"] for s in self.get("projects")["suggested"]]
        self.assertEqual(names[0], "Birthday")
        self.assertIn("Second", names)
        self.assertNotIn("intro", names)
        self.assertFalse([n for n in names if "edited" in n or "Ishq" in n])

    def test_jobs_one_at_a_time_cancel_and_failure(self):
        a = self.post("open", {"path": str(self.video("slow a.mp4"))})["id"]
        b = self.post("open", {"path": str(self.video("broken b.mp4"))})["id"]
        time.sleep(.6)
        self.assertEqual((self.get("job/" + a)["state"], self.get("job/" + b)["state"]), ("running", "queued"))
        self.post("export/" + a, {}, 409)
        self.post("cancel/" + a)
        self.assertEqual(self.settle(a)["state"], "canceled")
        j = self.settle(b)
        self.assertEqual((j["state"], j["error"]), ("failed", "the test broke it"))

    def settle_idea(self, pid):
        for _ in range(200):
            j = self.get(f"job/{pid}?make")
            if j["state"] not in ("queued", "running"):
                return j
            time.sleep(.05)
        self.fail("the idea took too long")

    def pick(self, name):
        """Pick a sound through the stand-in file chooser."""
        f = self.tmp / name
        f.write_bytes((HERE / "kit/sfx/pop-1.wav").read_bytes())
        (self.tmp / "osascript.out").write_text(str(f) + "\n")
        try:
            return str(f), self.post("choose", {"what": "music"})
        finally:
            (self.tmp / "osascript.out").unlink()

    def test_ideas(self):
        _, pid = self.ready("idea.mp4")
        self.post("make/" + pid, {"wish": "  "}, 400)
        song, _ = self.pick("idea song.wav")
        ask = lambda wish, **kw: (self.post("make/" + pid, {"wish": wish, "ask": wish, **kw}), self.settle_idea(pid)["result"])[1]
        said = lambda note, i="g": {"note": note, "ops": [{"op": "add_graphic", "item": {"id": i}}]}
        self.assertEqual(ask("first", previous={"note": "", "ops": [{"op": "cut", "item": {"id": "planted"}}]})["previous"], None)   # nothing from the page is believed
        self.assertEqual(ask("bigger", previous="first")["previous"], said("first"))
        self.post("cancel/" + pid, {"what": "make", "ask": "first"})                   # late, and about the one before
        self.assertEqual(self.get("project/" + pid)["make"]["result"]["note"], "bigger")
        self.post("cancel/" + pid, {"what": "make", "ask": "bigger"})                  # added; and a follow-up still knows what "it" is
        self.assertNotIn("last", self.get("project/" + pid)["make"])
        self.restart()
        self.assertEqual(ask("later", previous="bigger", ids={"g": "g-2"})["previous"], said("bigger", "g-2"))
        self.assertEqual(ask("something else")["previous"], None)
        self.assertEqual(ask("mixed up", previous="later")["previous"], None)
        r = ask("hearts", at=12, previous="mixed up")
        self.assertEqual((r["note"], r["at"], r["previous"], r["picked"][-1]), ("hearts", 12, said("mixed up"), song))
        self.assertEqual(self.get("project/" + pid)["make"]["result"]["note"], "hearts")  # still offered after a reload
        self.assertNotIn("picked", self.get("project/" + pid)["project"])
        self.post("cancel/" + pid, {"what": "make"})  # yes or no was said
        self.assertIsNone(self.get("project/" + pid)["make"]["result"])
        self.post("make/" + pid, {"wish": "slow"})
        self.post("make/" + pid, {"wish": "again"}, 409)
        self.post("export/" + pid, {"quality": "draft", "start": 1, "end": 2})  # an idea doesn't hold up an export
        self.assertEqual(self.settle(pid)["state"], "done")
        self.post("cancel/" + pid, {"what": "make"})
        self.assertEqual(self.settle_idea(pid)["state"], "canceled")

    def test_new_fields(self):
        _, pid = self.ready("fields.mp4")
        d = self.get("project/" + pid)
        self.assertFalse({"graphics", "montages", "music", "caption_style"} & set(d["project"]))
        rev, n = [d["rev"]], iter(range(1, 99))
        def save(change, status=200):
            r = self.post("project/" + pid, {"project": {**self.get("project/" + pid)["project"], **change}, "rev": rev[0], "tab": "t", "seq": next(n)}, status)
            rev[0] = r.get("rev", rev[0])
            return self.get("project/" + pid)["project"]
        nothing = {"graphics": [], "montages": [], "music": [], "caption_style": None}
        self.assertNotIn("graphics", save({**nothing, "captions": True}))  # an older project stays as it was
        g = {"id": "g", "type": "word-pop", "start": 1, "end": 3, "text": "hi", "params": {"x": .5, "scene": {"layers": [{"kind": "text"}]}}, "sound": "kit/sfx/pop-1.wav"}
        m = {"id": "m", "name": "Best/bits", "clips": [{"start": 4, "end": 5}, {"start": 1, "end": 2}], "transition": "flash", "title": "", "music": "kit/music/bed-calm.wav", "music_db": -12, "voice": True, "use": "front", "graphics": [g]}
        full = {"graphics": [g], "montages": [m], "music": [{"id": "s", "path": "kit/music/bed-calm.wav", "start": 0, "end": 9, "db": -18, "duck": True}], "caption_style": {"id": "pop", "params": {"words": 3}}}
        p = save(full)
        self.assertEqual({k: p[k] for k in full}, full)  # and the clips keep their order
        old = {k: v for k, v in p.items() if k not in full}
        r = self.post("project/" + pid, {"project": old, "rev": rev[0], "tab": "t", "seq": next(n)})  # a page from before these fields existed
        rev[0] = r["rev"]
        self.assertEqual(self.get("project/" + pid)["project"]["graphics"], [g])
        for bad in ({"music": [{**full["music"][0], "path": "/etc/passwd"}]}, {"graphics": [{**g, "sound": "kit/../server.py"}]}, {"graphics": [{**g, "type": "../x"}]}, {"caption_style": {"id": "<b>"}}):
            save(bad, 400)
        song, _ = self.pick("mine.wav")
        self.assertEqual(save({"montages": [{**m, "music": song}]})["montages"][0]["music"], song)
        p = save(nothing)
        self.assertEqual((p["graphics"], p["montages"], p["music"], "caption_style" in p), ([], [], [], False))

    def test_word_fixes(self):
        """A corrected line reaches the export and ideas, the page works it out the same way, and the analysis itself never changes."""
        sys.path.insert(0, str(HERE))
        import server
        a = {"words": [{"start": i, "end": i + .8, "text": t} for i, t in enumerate("one too three for five six".split())],
             "lines": [{"start": 0, "end": 2.8, "text": "one too three"}, {"start": 3, "end": 5.8, "text": "for five six"}]}
        same, more = {"start": 0, "end": 2.8, "text": "one two three"}, {"start": 3, "end": 5.8, "text": "four and five or six"}
        for fixes in ([], [same], [more], [same, more], [{**more, "text": "go"}], [{"start": 9, "end": 10, "text": "nobody"}]):
            got = server.fix_words(a, fixes)
            js = subprocess.run(["node", "--input-type=module", "-e", f"import {{fixWords}} from {json.dumps(str(HERE / 'words.js'))}; console.log(JSON.stringify(fixWords({json.dumps(a)}, {json.dumps(fixes)})))"],
                                capture_output=True, text=True, check=True).stdout
            page = json.loads(js)
            self.assertEqual([w["text"] for w in got["words"]], [w["text"] for w in page["words"]])
            self.assertEqual(got["lines"], page["lines"])
            for x, y in zip(got["words"], page["words"]):
                self.assertAlmostEqual(x["start"], y["start"], 6)
                self.assertAlmostEqual(x["end"], y["end"], 6)
        self.assertEqual([w["text"] for w in server.fix_words(a, [same, more])["words"]], "one two three four and five or six".split())
        self.assertEqual(a["words"][1]["text"], "too")
        _, pid = self.ready("words.mp4")
        d = self.get("project/" + pid)
        self.assertNotIn("word_fixes", d["project"])
        save = lambda f, code=200: self.post("project/" + pid, {"project": {**d["project"], "word_fixes": f}, "rev": self.get("project/" + pid)["rev"], "tab": "t", "seq": int(time.monotonic() * 1000)}, code)
        save([{**same, "text": "  one   two three "}])
        self.assertEqual(self.get("project/" + pid)["project"]["word_fixes"], [same])
        save("no", 400)
        save([])
        self.assertEqual(self.get("project/" + pid)["project"]["word_fixes"], [])

    def test_sounds_by_id_only(self):
        path, got = self.pick("a song.wav")
        self.assertEqual((got["path"], got["name"]), (path, "a song"))
        r, d = self.ask("GET", got["url"], Range="bytes=0-1")  # the first thing Safari asks for
        self.assertEqual((r.status, len(d), r.getheader("Content-Type"), r.getheader("Accept-Ranges")), (206, 2, "audio/wav", "bytes"))
        self.assertEqual(self.ask("GET", "/kit/sfx/pop-1.wav")[0].status, 200)
        for bad in ("/picked/" + quote(path), "/picked/000000000000", "/kit/../server.py", "/kit/%2e%2e/server.py", "/kit//etc/passwd", "/kit/", "/kit/LICENSE-reels-edit.txt"):
            self.assertEqual(self.ask("GET", bad)[0].status, 404, bad)
        (self.tmp / "osascript.out").write_text("/etc/passwd\n")
        self.post("choose", {"what": "music"}, 400)
        (self.tmp / "osascript.out").unlink()

    def test_montage_export(self):
        f, pid = self.ready("day.mp4")
        d = self.get("project/" + pid)
        m = {"id": "m", "name": "Best: a/b", "clips": [{"start": 4, "end": 5}, {"start": 1, "end": 2}], "transition": "cut"}
        self.post("project/" + pid, {"project": {**d["project"], "montages": [m, {**m, "id": "e", "clips": []}]}, "rev": d["rev"], "tab": "t", "seq": 1})
        self.post("export/" + pid, {"quality": "draft", "what": "nope"}, 409)
        self.post("export/" + pid, {"quality": "draft", "what": "e"}, 409)
        self.post("export/" + pid, {"quality": "draft", "what": "m"})
        j = self.settle(pid)
        self.assertEqual(j["state"], "done", j)
        self.assertEqual(Path(j["result"]["path"]).name, "day - Best a b draft.mp4")
        self.assertNotIn("day - Best a b draft", [s["name"] for s in self.get("projects")["suggested"]])

    def test_export_without_chrome(self):
        f, pid = self.ready("no chrome.mp4")
        os.environ["VLOG_CHROME"] = "/nowhere/Chrome"
        try:
            self.restart()
            d = self.get("project/" + pid)
            self.assertFalse(d["chrome"])
            self.post("project/" + pid, {"project": {**d["project"], "captions": True}, "rev": d["rev"], "tab": "t", "seq": 1})
            self.assertIn("Google Chrome", self.post("export/" + pid, {"quality": "draft"}, 409)["error"])
            d = self.get("project/" + pid)
            self.post("project/" + pid, {"project": {**d["project"], "captions": False}, "rev": d["rev"], "tab": "t", "seq": 2})
            self.post("export/" + pid, {"quality": "draft"})
            self.assertEqual(self.settle(pid)["state"], "done")
        finally:
            del os.environ["VLOG_CHROME"]
            self.restart()

    def test_restart_while_working(self):
        pid = self.post("open", {"path": str(self.video("slow restart.mp4"))})["id"]
        for _ in range(100):
            if self.get("job/" + pid)["state"] == "running":
                break
            time.sleep(.05)
        kids = subprocess.run(["pgrep", "-P", str(self.proc.pid)], capture_output=True, text=True).stdout.split()
        self.restart()
        j = self.get("job/" + pid)
        self.assertEqual(j["state"], "stopped")
        self.assertTrue(kids)
        alive = lambda: [k for k in kids if subprocess.run(["ps", "-p", k], capture_output=True).returncode == 0]
        for _ in range(80):              # the orphaned worker goes away too
            if not alive():
                break
            time.sleep(.1)
        self.assertEqual(alive(), [])
        self.post("open", {"path": self.get("project/" + pid)["project"]["source"]})
        self.assertEqual(self.settle(pid)["state"], "done")

    def test_chooser_and_finder(self):
        (self.tmp / "osascript.out").write_text("/some/where.mov\n")
        self.assertEqual(self.post("choose", {"what": "video"}), {"path": "/some/where.mov"})
        (self.tmp / "osascript.out").write_text("")
        self.assertEqual(self.post("choose", {"what": "intro"}), {"path": None})
        _, pid = self.ready("finder.mp4")
        self.post("reveal/" + pid, {}, 404)

    def length(self, f):
        return float(subprocess.run([shutil.which("ffprobe") or "/opt/homebrew/bin/ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(f)], capture_output=True, text=True).stdout)

    def test_real_export(self):
        f, pid = self.ready("real.mp4")
        was = (f.read_bytes(), f.stat().st_mtime)
        d = self.get("project/" + pid)
        self.post("project/" + pid, {"rev": d["rev"], "tab": "t", "project": {**d["project"], "grade": {"exposure": 20}, "cuts": [{"id": "c", "start": 5, "end": 45, "from": "manual"}],
                                                                  "intro": str(self.vlogs / "intro/intro.mp4")}})
        self.post("export/" + pid, {"quality": "draft", "start": 2, "end": 7})
        j = self.settle(pid, 120)
        self.assertEqual(j["state"], "done", j)
        out = Path(j["result"]["path"])
        self.assertEqual(out, self.vlogs / "real - test piece.mp4")
        self.assertAlmostEqual(self.length(out), 3, delta=.1)
        d = self.get("project/" + pid)
        self.post("project/" + pid, {"rev": d["rev"], "tab": "t", "seq": 1, "project": {**d["project"], "montages": [{"id": "m", "name": "First", "use": "front", "title": "HI", "transition": "cut", "clips": [{"start": 50, "end": 54}]}]}})
        self.post("export/" + pid, {"quality": "draft", "start": 0, "end": 3})        # from the very beginning: still only that part of the vlog
        j = self.settle(pid, 120)
        self.assertAlmostEqual(self.length(j["result"]["path"]), 3, delta=.1)
        d = self.get("project/" + pid)
        self.post("project/" + pid, {"rev": d["rev"], "tab": "t", "seq": 2, "project": {**d["project"], "montages": []}})
        for name in ("real - edited.mp4", "real - edited (2).mp4"):   # never on top of an earlier one
            self.post("export/" + pid, {"quality": "final"})
            j = self.settle(pid, 120)
            self.assertEqual((j["state"], Path(j["result"]["path"]).name), ("done", name), j)
            self.assertAlmostEqual(self.length(j["result"]["path"]), 21, delta=.15)   # 1 of intro + 20 kept
        self.post("reveal/" + pid)
        self.assertIn("real - edited (2).mp4", (self.tmp / "open.log").read_text())
        self.assertEqual(was, (f.read_bytes(), f.stat().st_mtime))

    def test_cancel_a_real_export(self):
        f = self.vlogs / "big.mp4"
        make(f, "3840x2160", 40)
        pid = self.post("open", {"path": str(f)})["id"]
        self.settle(pid)
        self.post("export/" + pid, {"quality": "final"})
        for _ in range(400):
            if self.get("job/" + pid)["pct"] > 6:
                break
            time.sleep(.05)
        self.assertEqual(self.get("job/" + pid)["state"], "running")
        t = time.time()
        self.post("cancel/" + pid)
        self.assertEqual(self.settle(pid)["state"], "canceled")
        self.assertLess(time.time() - t, 7)     # it stopped by itself, before the forced stop
        self.assertEqual([x.name for x in self.vlogs.iterdir() if x.name.startswith((".vlog", "big -"))], [])
        self.assertFalse(subprocess.run(["pgrep", "-f", str(f)], capture_output=True, text=True).stdout.strip())


if __name__ == "__main__":
    unittest.main(verbosity=2)
