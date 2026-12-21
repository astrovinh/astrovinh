# Refreshes the Gemini (Antigravity) usage number. agy saves it only from the status line of its interactive screen,
# so when the saved number is old this opens that screen in a hidden terminal, types nothing, waits for the save and
# closes it. Usage: python3 -I gemini-refresh.py <cache folder>. Always quiet; exit 0 whatever happens.
import fcntl, json, os, pty, select, shutil, signal, struct, subprocess, sys, termios, time

STALE_S = 600          # refresh a reading older than this
MAX_WAIT_S = 6 * 3600  # longest pause after repeated failures
DEADLINE_S = float(os.environ.get("GEMINI_REFRESH_DEADLINE", "45"))
SETTLE_S = float(os.environ.get("GEMINI_REFRESH_SETTLE", "5"))


def mtime(path):
    try:
        return os.stat(path).st_mtime
    except OSError:
        return 0.0


def find_agy():
    dirs = os.environ.get("GEMINI_REFRESH_AGY_DIRS", "/opt/homebrew/bin")
    return shutil.which("agy", path=os.environ.get("PATH", "") + os.pathsep + dirs)


def born(pid):
    """A process's start time, so a number macOS has since given to something else is never killed."""
    try:
        return subprocess.run(["ps", "-o", "lstart=", "-p", str(pid)], capture_output=True, text=True, timeout=5).stdout.strip()
    except Exception:
        return ""


def descendants(root):
    try:
        out = subprocess.run(["ps", "-A", "-o", "pid=,ppid="], capture_output=True, text=True, timeout=5).stdout
    except Exception:
        return set()
    kids = {}
    for line in out.split("\n"):
        f = line.split()
        if len(f) == 2:
            kids.setdefault(int(f[1]), []).append(int(f[0]))
    found, todo = set(), [root]
    while todo:
        for child in kids.get(todo.pop(), []):
            if child not in found:
                found.add(child)
                todo.append(child)
    return found


def run_hidden(agy, cwd, env, reading):
    """True when the status line saved a number. Kills this run and everything it started, however it ends."""
    before = mtime(reading)
    pid, fd = pty.fork()
    if pid == 0:
        try:
            os.chdir(cwd)
            os.execve(agy, [agy], env)
        finally:
            os._exit(127)
    seen, saved_at, scanned = {}, None, 0.0  # child pid -> start time

    def scan():
        for child in descendants(pid):
            if child not in seen:
                seen[child] = born(child)

    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
        end = time.monotonic() + DEADLINE_S
        while time.monotonic() < end:
            now = time.monotonic()
            if now - scanned >= 0.5:
                scan()
                scanned = now
            if saved_at is None and mtime(reading) > before:
                saved_at = now
            if saved_at is not None and now - saved_at >= SETTLE_S:
                break
            if select.select([fd], [], [], 0.2)[0]:
                try:
                    chunk = os.read(fd, 4096)
                except OSError:
                    break
                if not chunk:
                    break
                if b"\x1b[6n" in chunk:  # the screen asks where the cursor is; this is the only thing ever sent
                    os.write(fd, b"\x1b[1;1R")
    finally:
        scan()
        same = [p for p, at in seen.items() if at and born(p) == at]
        for target, kill in [(pid, os.killpg), (pid, os.kill)] + [(p, os.kill) for p in same]:
            try:
                kill(target, signal.SIGKILL)
            except OSError:
                pass
        try:
            os.waitpid(pid, 0)
        except OSError:
            pass
    return mtime(reading) > before


def main(cache):
    reading = os.path.expanduser("~/.claude/ai-usage/gemini.json")
    if os.path.islink(reading) or not os.path.isfile(reading) or time.time() - mtime(reading) < STALE_S:
        return
    agy = find_agy()
    if not agy:
        return
    work, stub = os.path.join(cache, "agy"), os.path.join(cache, "stub")
    os.makedirs(work, exist_ok=True)
    os.makedirs(stub, exist_ok=True)
    lock = open(os.path.join(cache, "agy-refresh.lock"), "a")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return
    state_path = os.path.join(cache, "agy-refresh.json")
    try:
        with open(state_path) as f:
            state = json.load(f)
        last, fails = float(state["last"]), int(state["fails"])
    except Exception:
        last, fails = 0.0, 0
    if fails > 0 and 0 <= time.time() - last < min(STALE_S * 2 ** min(fails - 1, 10), MAX_WAIT_S):
        return

    def note(count):
        with open(state_path, "w") as f:
            json.dump({"last": time.time(), "fails": count}, f)

    note(fails + 1)  # written before agy starts, so a crash still counts
    # a sign-in screen may try to open a browser: `open` does nothing for this run
    opener = os.path.join(stub, "open")
    with open(opener, "w") as f:
        f.write("#!/bin/sh\nexit 0\n")
    os.chmod(opener, 0o755)
    env = dict(os.environ, TERM="xterm-256color", AGY_CLI_DISABLE_AUTO_UPDATE="true", BROWSER=opener,
               PATH=stub + os.pathsep + os.environ.get("PATH", "/usr/bin:/bin"))
    if run_hidden(agy, work, env, reading):
        note(0)


def stop(*_):
    raise SystemExit(0)


if __name__ == "__main__":
    for sig in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
        signal.signal(sig, stop)
    try:
        main(sys.argv[1])
    except Exception:
        pass
