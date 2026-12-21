# Run: python3 hooks/gemini_refresh_test.py   (uses a fake agy; never starts the real one)
import json, os, signal, stat, subprocess, sys, tempfile, textwrap, time, unittest

SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "gemini-refresh.py")

FAKE = """#!{py}
import os, sys, time, subprocess, select
home = os.environ["HOME"]
open(os.path.join(home, "starts"), "a").write("x")
open(os.path.join(home, "env"), "w").write(os.environ.get("AGY_CLI_DISABLE_AUTO_UPDATE", "") + "|" + os.getcwd())
mode = open(os.path.join(home, "mode")).read()
if mode == "child":
    p = subprocess.Popen(["sleep", "60"], start_new_session=True)
    open(os.path.join(home, "childpid"), "w").write(str(p.pid))
if mode == "open":
    subprocess.run(["open", "https://example.invalid"])
open(os.path.join(home, "pid"), "w").write(str(os.getpid()))
if mode in ("save", "child", "open"):
    time.sleep(0.3)
    os.utime(os.path.join(home, ".claude/ai-usage/gemini.json"))
end = time.time() + 60
while time.time() < end:
    if select.select([0], [], [], 0.1)[0]:
        b = os.read(0, 100)
        if b: open(os.path.join(home, "typed"), "ab").write(b)
"""

def alive(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return "Z" not in subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True).stdout

class Refresh(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = os.path.realpath(self.tmp.name)
        os.makedirs(self.path(".claude/ai-usage"))
        os.makedirs(self.path("bin"))
        fake = self.path("bin/agy")
        open(fake, "w").write(FAKE.replace("{py}", sys.executable))
        os.chmod(fake, 0o755)
        self.json = self.path(".claude/ai-usage/gemini.json")
        self.reading(age=3600)
        self.mode("save")
        self.env = {"HOME": self.home, "PATH": self.path("bin") + ":/usr/bin:/bin",
                    "GEMINI_REFRESH_AGY_DIRS": "", "GEMINI_REFRESH_DEADLINE": "4", "GEMINI_REFRESH_SETTLE": "0.3"}
        self.cache = self.path("cache")

    def tearDown(self):
        self.tmp.cleanup()

    def path(self, p): return os.path.join(self.home, p)
    def mode(self, m): open(self.path("mode"), "w").write(m)
    def starts(self): return len(open(self.path("starts")).read()) if os.path.exists(self.path("starts")) else 0
    def pid(self, name="pid"): return int(open(self.path(name)).read())
    def reading(self, age):
        open(self.json, "w").write('{"percentUsed": 1}')
        t = time.time() - age
        os.utime(self.json, (t, t))
    def run_it(self):
        r = subprocess.run([sys.executable, "-I", SCRIPT, self.cache], env=self.env, capture_output=True, text=True, timeout=30)
        self.assertEqual(r.returncode, 0, r.stderr)
    def state(self): return json.load(open(os.path.join(self.cache, "agy-refresh.json")))

    def test_R1_fresh_reading_starts_nothing(self):
        self.reading(age=60); self.run_it(); self.assertEqual(self.starts(), 0)

    def test_R2_stale_reading_is_refreshed_and_agy_closed(self):
        self.run_it()
        self.assertEqual(self.starts(), 1)
        self.assertLess(time.time() - os.path.getmtime(self.json), 10)
        self.assertFalse(alive(self.pid()))
        self.assertEqual(self.state()["fails"], 0)

    def test_R4_no_file_or_a_link_starts_nothing(self):
        os.remove(self.json); self.run_it()
        os.symlink("/dev/null", self.json); self.run_it()
        self.assertEqual(self.starts(), 0)

    def test_R5_no_agy_is_quiet(self):
        os.remove(self.path("bin/agy")); self.run_it(); self.assertEqual(self.starts(), 0)

    def test_R6_a_second_session_does_not_start_another(self):
        self.mode("hang")
        first = subprocess.Popen([sys.executable, "-I", SCRIPT, self.cache], env=self.env)
        time.sleep(1.0); self.run_it(); first.wait(30)
        self.assertEqual(self.starts(), 1)

    def test_R7_R15_R16_failure_is_killed_and_backs_off_longer_each_time(self):
        self.mode("hang"); self.run_it()
        self.assertFalse(alive(self.pid()))
        self.assertEqual(self.state()["fails"], 1)
        self.run_it(); self.assertEqual(self.starts(), 1)
        for last_ago, expected in ((500, 1), (700, 2), (700, 2), (1300, 3)):
            s = self.state(); s["last"] = time.time() - last_ago
            json.dump(s, open(os.path.join(self.cache, "agy-refresh.json"), "w"))
            self.run_it(); self.assertEqual(self.starts(), expected)

    def test_R8_R18_runs_in_its_own_folder_with_updates_off(self):
        self.run_it()
        self.assertEqual(open(self.path("env")).read(), "true|" + os.path.join(self.cache, "agy"))

    def test_R9_open_is_a_stub(self):
        self.mode("open")
        real = self.path("bin/open")
        open(real, "w").write("#!/bin/sh\ntouch \"$HOME/opened\"\n"); os.chmod(real, 0o755)
        self.run_it(); self.assertFalse(os.path.exists(self.path("opened")))

    def test_R11_nothing_is_typed(self):
        self.run_it(); self.assertFalse(os.path.exists(self.path("typed")))

    def test_R12_R14_a_child_in_a_new_session_is_killed_too(self):
        self.mode("child"); self.run_it()
        time.sleep(0.5); self.assertFalse(alive(self.pid("childpid")))

    def test_R13_stopping_the_helper_kills_agy(self):
        self.mode("hang")
        p = subprocess.Popen([sys.executable, "-I", SCRIPT, self.cache], env=self.env)
        time.sleep(1.5); p.send_signal(signal.SIGTERM); p.wait(15); time.sleep(0.5)
        self.assertFalse(alive(self.pid()))

    def test_R15_unwritable_state_starts_nothing(self):
        open(self.cache, "w").write("a file where the folder should be")
        self.run_it(); self.assertEqual(self.starts(), 0)

if __name__ == "__main__":
    unittest.main()
