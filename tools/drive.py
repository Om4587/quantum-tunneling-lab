"""Open the lab and work through a list of steps with real mouse and keyboard events.

    python tools/drive.py outdir WIDTHxHEIGHT [url-query] -- step step ...
    python tools/drive.py outdir exe [experiment]         -- step step ...

The first form uses a hidden browser window; the second starts the finished program.

Steps:  wait:2.5            pause
        until:expression    wait until a JavaScript expression is true
        shot:name           screenshot
        js:expression       print a JavaScript value
        press:selector      mouse click on an element
        key:r   key:ctrl+k  key press
        drag:x0,y0,x1,y1    mouse drag (window coordinates)
        slide:selector,0.7  drag a slider to a fraction of its length
        wheel:x,y,dy        scroll wheel
        type:text           type into the focused field
"""
import json
import os
import socket
import subprocess
import sys
import time

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(root, "tools"))
import cdp  # noqa: E402

split = sys.argv.index("--")
outdir, target, *query = sys.argv[1:split]
steps = sys.argv[split + 1:]
os.makedirs(outdir, exist_ok=True)
VK = {" ": 32, "Escape": 27, "Enter": 13, "ArrowDown": 40, "ArrowUp": 38, "ArrowLeft": 37, "ArrowRight": 39, "?": 191, ".": 190}

process = edge = None
with socket.socket() as probe:            # any free port
    probe.bind(("127.0.0.1", 0))
    port = probe.getsockname()[1]
if target == "exe":
    exe = os.path.join(root, "dist", "Quantum Tunneling Lab.exe")
    process = subprocess.Popen([exe, f"--debug-port={port}", f"--save-to={outdir}", *(f"--open={q}" for q in query)])
    page = cdp.Page(port, "tunneling.lab")
else:
    w, h = map(int, target.split("x"))
    server, web = cdp.serve(os.path.join(root, "app"))
    edge = cdp.Edge(f"http://127.0.0.1:{web}/index.html{'?' + query[0] if query else ''}", port=port, size=(w, h), headless=True)
    page = edge.page("index.html")
    page.call("Emulation.setDeviceMetricsOverride", width=w, height=h, deviceScaleFactor=1, mobile=False)
bad = 0
try:
    page.wait("window.lab && (window.lab.ready || document.querySelector('#boot.failed'))", 40)
    for step in steps:
        kind, _, arg = step.partition(":")
        try:
            if kind == "wait":
                time.sleep(float(arg))
            elif kind == "until":
                page.wait(arg, 40)
            elif kind == "shot":
                page.shot(os.path.join(outdir, arg + ".png"))
            elif kind == "js":
                print(arg[:70], "=>", json.dumps(page.js("return " + arg))[:1500])
            elif kind == "press":
                page.press(arg)
            elif kind == "drag":
                page.drag(*map(float, arg.split(",")))
            elif kind == "wheel":
                page.wheel(*map(float, arg.split(",")))
            elif kind == "slide":
                selector, to = arg.rsplit(",", 1)
                x, y = page.centre(selector)
                box = page.js(f"const e = document.querySelector({json.dumps(selector)}), r = e.getBoundingClientRect(); return [r.left, r.width, e.value / e.max]")
                inset = 6.5
                at = lambda t: box[0] + inset + t * (box[1] - 2 * inset)
                page.drag(at(box[2]), y, at(float(to)), y)
            elif kind == "type":
                page.call("Input.insertText", text=arg)
            elif kind == "key":
                *mods, key = arg.split("+") if len(arg) > 1 else [arg]
                m = sum({"alt": 1, "ctrl": 2, "shift": 8}[x] for x in mods)
                page.key(key, vk=VK.get(key, ord(key.upper()) if len(key) == 1 else 0), text=key if len(key) == 1 and not mods else None, modifiers=m)
            else:
                raise ValueError("unknown step " + step)
        except (LookupError, TimeoutError, RuntimeError) as e:
            bad += 1
            print(f"FAILED {step}: {str(e)[:300]}")
    seen = set()
    for kind, text in page.console:
        if "crbug.com/369219127" in text or text[:60] in seen:
            continue
        seen.add(text[:60])
        bad += kind in ("error", "exception")
        print(f"  [{kind}] {text}"[:500])
finally:
    if edge:
        edge.close()
    if process:
        # Close the window the normal way.
        try:
            page.call("Runtime.evaluate", expression="0")
        except Exception:
            pass
        subprocess.run(["taskkill", "/PID", str(process.pid)], capture_output=True)
        try:
            print("program ended with", process.wait(8))
        except subprocess.TimeoutExpired:
            process.kill()
            print("program had to be stopped")
            bad += 1
sys.exit(1 if bad else 0)
