"""Check the parts of the finished program that the hidden tests skip: the Windows Save windows and full screen.

    python tests/run_program.py [path-to-program]

A real window opens for about half a minute; leave it alone while it works. The test has its own settings
folder, touches only windows of the program it started, and saves only into a temporary folder.
"""
import ctypes
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from ctypes import wintypes

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import cdp  # noqa: E402

EXE = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "dist", "Quantum Tunneling Lab.exe")
OUT = tempfile.mkdtemp(prefix="qtl-saved-")
DATA = tempfile.mkdtemp(prefix="qtl-data-")
HOME = [os.path.join(os.environ["USERPROFILE"], d) for d in ("Documents", "Pictures", "Videos", "Downloads", "Desktop")]
u = ctypes.windll.user32
u.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
PROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
ok = bad = 0
t0 = time.time()


def check(name, good, detail=""):
    global ok, bad
    ok, bad = ok + bool(good), bad + (not good)
    print(f"{time.time() - t0:5.1f} s  " + ("ok   " if good else "FAIL ") + name, detail, flush=True)


def text(h):
    b = ctypes.create_unicode_buffer(400)
    u.SendMessageTimeoutW(wintypes.HWND(h), 0x000D, 400, b, 2, 1000, None)
    return b.value


def cls(h):
    b = ctypes.create_unicode_buffer(100)
    u.GetClassNameW(wintypes.HWND(h), b, 100)
    return b.value


def windows(pid):
    found = []

    def each(h, _):
        p = wintypes.DWORD()
        u.GetWindowThreadProcessId(wintypes.HWND(h), ctypes.byref(p))
        if p.value == pid and u.IsWindowVisible(wintypes.HWND(h)):
            found.append(h)
        return True
    u.EnumWindows(PROC(each), 0)
    return found


def inside(h):
    found = []
    u.EnumChildWindows(wintypes.HWND(h), PROC(lambda c, _: found.append(c) or True), 0)
    return found


def rect(h):
    r = wintypes.RECT()
    u.GetWindowRect(wintypes.HWND(h), ctypes.byref(r))
    return r.left, r.top, r.right, r.bottom


def until(what, seconds):
    end = time.time() + seconds
    while time.time() < end:
        r = what()
        if r:
            return r
        time.sleep(0.1)
    return None


def dialog(seconds=12):
    return until(lambda: next((h for h in windows(p.pid) if cls(h) == "#32770"), None), seconds)


def answer(name, button, wait=0.0):
    """Type a path into the Save window like a person would and press Save (1) or Cancel (2)."""
    box = dialog()
    if not box:
        return None
    time.sleep(0.7 + wait)
    field = until(lambda: next((c for c in inside(box) if cls(c) == "Edit" and u.GetDlgCtrlID(wintypes.HWND(c)) == 1001), None), 5)
    seen = text(field) if field else ""
    if button == 1:
        u.SendMessageW(wintypes.HWND(field), 0x00B1, 0, -1)
        for ch in os.path.join(OUT, name):
            u.SendMessageW(wintypes.HWND(field), 0x0102, ord(ch), 1)
        time.sleep(0.2)
        if text(field) != os.path.join(OUT, name):          # never save anywhere but the test folder
            print("      typed text not accepted:", text(field))
            button = 2
    u.PostMessageW(wintypes.HWND(box), 0x0111, button, 0)
    until(lambda: not u.IsWindow(wintypes.HWND(box)), 8)
    return seen


def arrived(name, least, seconds=12):
    path, last = os.path.join(OUT, name), [-1]

    def done():
        size = os.path.getsize(path) if os.path.exists(path) else 0
        steady = size >= least and size == last[0]
        last[0] = size
        return size if steady else None
    return until(done, seconds)


def strays():
    return sorted(os.path.join(d, f) for d in HOME for f in os.listdir(d) if re.match(r"tunneling-|.*-run\.csv$", f))


before_files = strays()
p = subprocess.Popen([EXE, "--debug-port=9391", f"--data={DATA}"])
try:
    page = cdp.Page(9391, "tunneling.lab")
    page.wait("window.lab && window.lab.ready", 60)
    print(f"ready after {time.time() - t0:.1f} s")
    main = next(h for h in windows(p.pid) if text(h) == "Quantum Tunneling Lab")
    # Free finished downloads after 3 s instead of 60 s, to see what a slow answer does.
    page.js("const real = window.setTimeout; window.setTimeout = (f, ms, ...a) => real(f, ms === 60000 ? 3000 : ms, ...a); return 1")

    page.js("lab.exportData(); return 1")
    seen = answer("numbers.csv", 1)
    size = arrived("numbers.csv", 150)
    check("numbers saved where I say", size, f"{seen!r}, {size} bytes")
    page.js("lab.picture(); return 1")
    seen = answer("picture.png", 1)
    size = arrived("picture.png", 100000)
    check("picture straight after it, without any extra question", size, f"{seen!r}, {(size or 0) / 1e6:.1f} MB")
    now = time.strftime("%Y-%m-%d-%H-")
    check("file name uses this computer's clock", seen and now in seen, f"{now}")
    page.js("lab.picture(); return 1")
    seen = answer("late.png", 1, wait=6)
    size = arrived("late.png", 100000)
    check("a slow answer still saves the whole picture", size, f"{seen!r}, {(size or 0) / 1e6:.1f} MB")
    page.js("lab.picture(); lab.picture(); return 1")
    seen = answer("", 2)
    second = dialog(3)
    if second:
        answer("", 2)
    check("two quick presses make one picture", seen and not second)
    check("Cancel writes nothing and the program goes on", p.poll() is None and sorted(os.listdir(OUT)) == ["late.png", "numbers.csv", "picture.png"], sorted(os.listdir(OUT)))
    page.js("lab.record(); return 1")
    time.sleep(3)
    page.js("lab.record(); return 1")
    seen = answer("video.mp4", 1)
    size = arrived("video.mp4", 100000)
    check("video saved", size, f"{seen!r}, {(size or 0) / 1e6:.1f} MB")
    check("nothing left in the user's own folders", strays() == before_files, [f for f in strays() if f not in before_files])

    before, screen = rect(main), (u.GetSystemMetrics(0), u.GetSystemMetrics(1))
    page.key("f", vk=70, text="f")
    full = until(lambda: rect(main) if rect(main)[0] <= 0 and rect(main)[1] <= 0 and rect(main)[2] >= screen[0] and rect(main)[3] >= screen[1] else None, 5)
    check("F fills the whole screen", full, f"{before} -> {full}")
    time.sleep(0.8)
    page.key("Escape", vk=27)
    check("Esc brings the window back", until(lambda: rect(main) == before, 5), str(rect(main)))
    for kind, line in page.console:
        if kind in ("error", "exception"):
            check("no errors", False, line[:200])
finally:
    subprocess.run(["taskkill", "/PID", str(p.pid)], capture_output=True)
    try:
        check("closes cleanly", p.wait(8) == 0, f"code {p.returncode}")
    except subprocess.TimeoutExpired:
        p.kill()
        check("closes cleanly", False)
    time.sleep(1)
    shutil.rmtree(DATA, ignore_errors=True)
    shutil.rmtree(OUT, ignore_errors=True)
print(f"{ok} of {ok + bad} passed")
sys.exit(1 if bad else 0)
