"""Use the lab like a person would, with real mouse and keyboard events, and check what happens.

    python tests/run_app.py              all groups, three at a time, in hidden windows
    python tests/run_app.py sliders ...  chosen groups
"""
import concurrent.futures
import json
import os
import sys
import time
import traceback

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(root, "tools"))
import cdp  # noqa: E402

server, web = cdp.serve(os.path.join(root, "app"))
EXPERIMENTS = ["barrier", "resonant", "shaken", "tip", "alpha", "atto", "wells", "pair", "sandbox"]


class Lab:
    def __init__(self, port, query="", size=(1536, 864)):
        self.edge = cdp.Edge(f"http://127.0.0.1:{web}/index.html{query}", port=port, size=size, headless=True)
        self.page = self.edge.page("index.html")
        self.size(*size)
        self.page.wait("window.lab && window.lab.ready", 40)
        self.results = []

    def size(self, w, h):
        self.page.call("Emulation.setDeviceMetricsOverride", width=w, height=h, deviceScaleFactor=1, mobile=False)

    def js(self, code):
        return self.page.js("return " + code)

    def check(self, name, ok, detail=""):
        self.results.append((bool(ok), name, detail))

    def choose(self, name):
        self.page.press(f"button.item[data-id={name}]")
        self.page.wait(f"lab.engine.experiment.id === '{name}' && !lab.engine.busy && lab.engine.time >= 0", 20)

    def slide(self, index, to, scope=".controls"):
        """Drag the index-th slider of a panel; returns its value before and after."""
        box = self.js(f"(() => {{ const e = document.querySelectorAll('{scope} .slider')[{index}]; if (!e) return null; const t = e.querySelector('.track'); t.scrollIntoView({{block: 'center'}});"
                      " const r = t.getBoundingClientRect(); return [r.left, r.width, r.top + r.height / 2, t.value / 1000, e.get()]; })()")
        if box is None:
            return None
        left, width, y, now, before = box
        at = lambda t: left + 6.5 + t * (width - 13)
        self.page.drag(at(now), y, at(to), y, steps=5, pause=0.02)
        time.sleep(0.25)
        return before, self.js(f"document.querySelectorAll('{scope} .slider')[{index}].get()")

    def healthy(self):
        return self.js("lab.gpu.errors.length === 0 && Number.isFinite(lab.engine.peak) && !lab.engine.busy")

    def close(self):
        errors = [f"[{k}] {t}"[:400] for k, t in self.page.console if k in ("error", "exception")]
        self.check("no errors in the console", not errors, " | ".join(errors[:3]))
        self.edge.close()
        return self.results


def experiments(lab):
    """Every experiment in every dimension runs and measures sensible numbers."""
    for name in EXPERIMENTS:
        lab.choose(name)
        for dims in lab.js("lab.engine.experiment.dims"):
            if lab.js("lab.engine.dims") != dims:
                lab.page.press(f".dims .segments button:nth-child({1 if dims == 3 else 2})")
                lab.page.wait(f"lab.engine.dims === {dims} && !lab.engine.busy", 20)
            t0 = lab.js("lab.engine.time")
            time.sleep(1.3)
            r = lab.js("({t: lab.engine.time, total: lab.engine.analysis.now.left + lab.engine.analysis.now.inside + lab.engine.analysis.now.right, hero: document.querySelector('.hero strong').textContent, rows: document.querySelectorAll('.results dt').length})")
            lab.check(f"{name} {dims}-D runs", r["t"] != t0 and abs(r["total"] - 1) < 0.004 and r["hero"] and r["rows"] >= 2 and lab.healthy(), json.dumps(r))


def sliders_a(lab):
    _sliders(lab, ["barrier", "resonant", "shaken"])


def sliders_b(lab):
    _sliders(lab, ["tip", "alpha", "atto", "wells", "pair", "sandbox"])


def _sliders(lab, names):
    """Drag every slider of every experiment to both ends; the wave must survive all of it."""
    for name in names:
        lab.choose(name)
        n = lab.js("document.querySelectorAll('.controls .slider').length")
        moved = 0
        for i in range(n):
            for to in (0.02, 0.97, 0.5):
                before, after = lab.slide(i, to)
                moved += before != after
        lab.page.wait("!lab.engine.busy && !lab.spaces.simulate.applying", 20)
        time.sleep(0.5)
        r = lab.js("lab.engine.analysis.now.left + lab.engine.analysis.now.inside + lab.engine.analysis.now.right")
        lab.check(f"{name}: all {n} sliders", moved >= 2 * n and lab.healthy() and abs(r - 1) < 0.02, f"{moved} moves, total {r}")
        for k in range(lab.js("document.querySelectorAll('.controls .segments button').length")):
            lab.js(f"document.querySelectorAll('.controls .segments button')[{k}].scrollIntoView({{block:'center'}})")
            x, y = lab.js(f"(() => {{ const r = document.querySelectorAll('.controls .segments button')[{k}].getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }})()")
            lab.page.click(x, y)
            time.sleep(0.5)
        lab.page.wait("!lab.engine.busy && !lab.spaces.simulate.applying", 20)
        lab.check(f"{name}: choices", lab.healthy())
        lab.page.press(".inspector h2 .link")
        time.sleep(0.4)


def ideas(lab):
    """Every suggestion button does something and leaves the lab running."""
    for name in EXPERIMENTS:
        lab.choose(name)
        for i in range(lab.js("lab.engine.experiment.tries.length")):
            lab.page.press(".inspector h2 .link")
            lab.page.wait("!lab.spaces.simulate.applying && !lab.engine.busy", 20)
            before = lab.js("JSON.stringify(lab.engine.values) + lab.spaces.simulate.paint.reduce((a, b) => a + b, 0)")
            label = lab.js(f"document.querySelectorAll('.inspector .tries .chip')[{i}].textContent")
            lab.page.press(f".inspector .tries .chip:nth-child({i + 1})")
            time.sleep(0.35)
            lab.page.wait("!lab.spaces.simulate.applying && !lab.engine.busy", 20)
            after = lab.js("JSON.stringify(lab.engine.values) + lab.spaces.simulate.paint.reduce((a, b) => a + b, 0)")
            same_is_fine = label in ("Tune to the resonance", "Make the barrier 50:50", "Two slits")
            lab.check(f"{name}: “{label}”", (before != after or same_is_fine) and lab.healthy(), after[:200])


def handling(lab):
    """Camera, playback, keyboard, search, painting, dragging in charts, time reversal."""
    p = lab.page
    pose = lab.js("JSON.stringify(lab.camera.goal)")
    p.drag(700, 300, 820, 340)
    lab.check("dragging turns the view", pose != lab.js("JSON.stringify(lab.camera.goal)"))
    d = lab.js("lab.camera.goal.distance")
    p.wheel(700, 300, -300)
    time.sleep(0.2)
    lab.check("wheel zooms in", lab.js("lab.camera.goal.distance") < d)
    p.drag(700, 300, 760, 300, button="right")
    lab.check("right-drag shifts", lab.js("Math.hypot(...lab.camera.goal.target)") > 0.03)
    p.click(700, 300, clicks=2)
    time.sleep(0.2)
    lab.check("double-click returns", lab.js("Math.abs(lab.camera.goal.yaw + 0.42)") < 0.01)
    p.key(" ", vk=32, text=" ")
    time.sleep(0.3)
    t = lab.js("lab.engine.time")
    time.sleep(0.4)
    lab.check("space pauses", lab.js("lab.engine.time") == t)
    p.key(".", vk=190, text=".")
    time.sleep(0.4)
    lab.check("full stop advances one step", abs(lab.js("lab.engine.time") - t - lab.js("lab.engine.setup.dt")) < 1e-9)
    p.key(" ", vk=32, text=" ")
    # Time reversal: run forward, turn round, and the packet must come back together.
    p.key("r", vk=82, text="r")
    time.sleep(0.4)
    lab.js("(lab.engine.loop = false, 1)")
    p.wait("lab.engine.time > 1.5", 20)
    lab.js("(window.spread = lab.engine.analysis.now.right, 1)")
    p.key("b", vk=66, text="b")
    p.wait("lab.engine.time <= 1e-6 && !lab.engine.playing", 30)
    back = p.js("""const e = lab.engine, {readRows} = await import('/js/gpu/solver.js'), g = lab.gpu.device.createCommandEncoder(); e.solver.measure(g); lab.gpu.submit(g);
        const m = readRows(await lab.gpu.read(e.solver.rows), e.solver.n[0]); let x = 0; m.density.forEach((d, i) => { x += d * (e.solver.origin[0] + i * e.solver.h[0]); });
        return [m.total, x / m.total, e.setup.start, m.inside[2]];""")
    lab.check("time reversal puts the packet back", back[0] > 0.98 and abs(back[1] - back[2]) < 0.03 and back[3] < 1e-3, str(back))
    lab.js("(lab.engine.loop = true, 1)")
    p.key("2", vk=50, text="2")
    p.wait("lab.engine.experiment.id === 'resonant' && !lab.engine.busy", 20)
    lab.check("number keys choose experiments", True)
    p.key("t", vk=84, text="t")
    time.sleep(1.2)
    lab.check("T shows trajectories", lab.js("lab.engine.paths.on") and lab.healthy())
    p.key("t", vk=84, text="t")
    # Search.
    p.key("k", vk=75, modifiers=2)
    time.sleep(0.2)
    p.call("Input.insertText", text="bosons")
    time.sleep(0.2)
    p.key("Enter", vk=13)
    p.wait("lab.engine.experiment.id === 'pair' && lab.engine.values.kind === 'Bosons'", 20)
    lab.check("search finds and runs “Try bosons”", True)
    # Type a value into a field.
    lab.choose("barrier")
    x, y = p.centre(".controls .slider .value")
    p.click(x, y)
    p.call("Input.insertText", text="3.25")
    p.key("Enter", vk=13)
    time.sleep(0.6)
    lab.check("typing a value", abs(lab.js("lab.engine.values.E") - 3.25) < 1e-6, str(lab.js("lab.engine.values.E")))
    # Drag the energy line and the wall in the first chart.
    r = lab.js("(() => { const c = lab.spaces.simulate.dock.landscape, r = c.canvas.getBoundingClientRect(); return [r.left + c.px(-1.5), r.top + c.py(lab.engine.setup.energy), r.top + c.py(5), r.left + c.px(lab.engine.setup.wall), r.top + c.py(1), r.left + c.px(0.3)]; })()")
    p.drag(r[0], r[1], r[0], r[2], steps=6)
    time.sleep(0.8)
    lab.check("dragging the energy line", abs(lab.js("lab.engine.values.E") - 5) < 0.3, str(lab.js("lab.engine.values.E")))
    w = lab.js("lab.engine.values.d")
    p.drag(r[3], r[4], r[5], r[4], steps=6)
    time.sleep(0.8)
    lab.check("dragging the wall", lab.js("lab.engine.values.d") > w + 0.2, str(lab.js("lab.engine.values.d")))
    # Paint and erase.
    lab.choose("sandbox")
    p.press(".inspector .tries .chip:nth-child(4)")
    time.sleep(0.5)
    total = "lab.spaces.simulate.paint.reduce((a, b) => a + b, 0)"
    empty = lab.js(total)
    p.drag(720, 270, 760, 400, steps=10)
    time.sleep(0.4)
    painted = lab.js(total)
    p.drag(720, 270, 760, 400, steps=10, button="right")
    time.sleep(0.4)
    erased = lab.js(total)
    lab.check("painting and erasing walls", empty == 0 and painted > 200 and erased < 0.25 * painted, f"{empty} {painted} {erased}")
    # Pictures only.
    p.key("f", vk=70, text="f")
    time.sleep(0.4)
    on = lab.js("document.querySelector('#app').classList.contains('cinema')")
    p.key("f", vk=70, text="f")
    time.sleep(0.4)
    lab.check("F hides and shows the panels", on and not lab.js("document.querySelector('#app').classList.contains('cinema')"))
    # A hurried visitor.
    for name in EXPERIMENTS + ["alpha", "barrier", "atto", "tip"]:
        p.press(f"button.item[data-id={name}]")
        time.sleep(0.12)
    p.wait("lab.engine.experiment.id === 'tip' && !lab.engine.busy", 30)
    time.sleep(1)
    lab.check("hurried switching", lab.healthy() and lab.js("lab.engine.time") > 0)


def workspaces(lab):
    """Exact theory and atom microscope."""
    p = lab.page
    p.press("button[data-space=microscope]")
    p.wait("lab.spaces.microscope && lab.spaces.microscope.spectrum.series.length > 0", 20)
    time.sleep(0.6)
    where = lambda i: lab.js(f"""(() => {{ const m = lab.spaces.microscope, a = m.atoms[{i}], c = lab.shell.canvas, r = c.getBoundingClientRect(), W = 0.86, x = a[0] / 21 * 2 * W, z = a[1] / 21 * 2 * W, v = m.matrices.viewProj;
        const q = [0, 1, 3].map(k => v[k] * x + v[4 + k] * 0.015 + v[8 + k] * z + v[12 + k]); return [r.left + (q[0] / q[2] * 0.5 + 0.5) * r.width, r.top + (0.5 - q[1] / q[2] * 0.5) * r.height, a[0], a[1]]; }})()""")
    x, y, ax, ay = where(0)
    here = lab.js("lab.spaces.microscope.here")
    p.drag(x, y, x - 90, y - 10, steps=8)
    time.sleep(0.5)
    bx, by = lab.js("lab.spaces.microscope.atoms[0]")
    lab.check("dragging an atom moves it", abs(bx - ax) + abs(by - ay) > 1, f"{ax, ay} -> {bx, by}")
    lab.check("and changes the density at the tip", abs(lab.js("lab.spaces.microscope.here") - here) > 1e-4)
    p.press(".corner.left .segments button:nth-child(2)")
    n = lab.js("lab.spaces.microscope.atoms.length")
    p.click(730, 330)
    time.sleep(0.3)
    lab.check("adding an atom", lab.js("lab.spaces.microscope.atoms.length") == n + 1)
    p.press(".corner.left .segments button:nth-child(3)")
    p.click(730, 330)
    time.sleep(0.3)
    lab.check("removing it again", lab.js("lab.spaces.microscope.atoms.length") == n)
    p.press(".corner.left .segments button:nth-child(1)")
    tip = lab.js("lab.spaces.microscope.tip.join()")
    p.click(640, 330)
    time.sleep(0.3)
    lab.check("a click moves the tip", tip != lab.js("lab.spaces.microscope.tip.join()"))
    for name in ["ellipse", "stadium", "square", "triangle", "pair", "circle"]:
        p.press(f"button.item[data-id={name}]")
        time.sleep(0.3)
    for i in range(6):
        for to in (0.05, 0.95, 0.5):
            lab.slide(i, to)
    p.press(".corner.right .segments button:nth-child(2)")
    time.sleep(0.8)
    lab.check("microscope survives every control", lab.healthy() and lab.js("Number.isFinite(lab.spaces.microscope.here)"))

    p.press("button[data-space=spectrum]")
    p.wait("lab.spaces.spectrum && lab.spaces.spectrum.heat", 20)
    for name in ["wall", "gap", "field", "hump", "own", "nuclei", "pair"]:
        p.press(f".space button.item[data-id={name}]")
        time.sleep(0.4)
        if name != "nuclei":
            for i in range(lab.js("document.querySelectorAll('.space .controls .slider').length")):
                for to in (0.05, 0.9):
                    lab.slide(i, to, ".space .controls")
            r = lab.js("[lab.spaces.spectrum.now.T, lab.spaces.spectrum.now.R]")
            lab.check(f"theory, {name}: T + R = 1", abs(r[0] + r[1] - 1) < 1e-6 and lab.healthy(), str(r))
    box = lab.js("(() => { const r = lab.spaces.spectrum.map.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()")
    p.drag(box[0] + box[2] * 0.2, box[1] + box[3] * 0.8, box[0] + box[2] * 0.5, box[1] + box[3] * 0.4)
    time.sleep(0.4)
    E = lab.js("lab.spaces.spectrum.v.E / lab.spaces.spectrum.curveRange[1]")
    lab.check("dragging in the map sets energy and barrier", abs(E - 0.5) < 0.05, str(E))
    p.press(".space .tries .chip")
    p.wait("lab.space === 'simulate' && lab.engine.experiment.id === 'resonant' && !lab.engine.busy", 20)
    lab.check("“Simulate this barrier”", True)
    p.press("button[data-space=microscope]")
    time.sleep(0.5)
    p.press("button[data-space=simulate]")
    time.sleep(0.8)
    t = lab.js("lab.engine.time")
    time.sleep(0.4)
    lab.check("back in the simulator", lab.js("document.querySelectorAll('#app > .rail .item').length") == 9 and lab.js("lab.engine.time") != t)


def checks(lab):
    """The built-in physics checks, started from the status bar."""
    lab.page.press(".status .link")
    lab.page.wait("document.querySelectorAll('dialog .state.good, dialog .state.bad').length === document.querySelectorAll('dialog .state').length", 50)
    r = lab.js("[document.querySelectorAll('dialog .state.good').length, document.querySelectorAll('dialog .state').length, document.querySelector('dialog .summary').textContent]")
    lab.check("all built-in physics checks pass", r[0] == r[1] and r[1] >= 7, str(r))
    lab.page.key("Escape", vk=27)
    time.sleep(0.3)
    lab.check("the simulator carries on afterwards", lab.js("lab.engine.playing") and lab.healthy())
    # Other window sizes: nothing may overflow the window.
    for w, h in ((1040, 660), (1280, 720), (1920, 1030), (2560, 1400)):
        lab.size(w, h)
        time.sleep(0.5)
        r = lab.js("[document.documentElement.scrollWidth, document.documentElement.scrollHeight, lab.shell.canvas.clientWidth, lab.shell.canvas.clientHeight, document.querySelector('.transport').getBoundingClientRect().width]")
        lab.check(f"fits a {w} x {h} window", r[0] <= w and r[1] <= h and r[2] > 400 and r[3] > 220 and r[4] < r[2], str(r))
    lab.size(1536, 864)
    # Grid sizes.
    lab.js("(document.querySelectorAll('.fold').forEach(d => d.open = true), 1)")
    for i, q in enumerate(["draft", "standard", "high", "ultra"]):
        lab.page.press(f".fold:last-of-type .segments button:nth-child({i + 1})")
        lab.page.wait(f"lab.engine.quality === '{q}' && !lab.engine.busy && lab.engine.time > 0", 40)
        lab.js("(document.querySelectorAll('.fold').forEach(d => d.open = true), 1)")
        time.sleep(1)
        r = lab.js("[lab.engine.solver.cells, lab.engine.stepsNow, lab.engine.frameMs]")
        lab.check(f"{q} grid runs", lab.healthy() and r[1] > 0, str(r))
    lab.page.press(".fold:last-of-type .segments button:nth-child(2)")


GROUPS = {f.__name__: f for f in (experiments, sliders_a, sliders_b, ideas, handling, workspaces, checks)}
chosen = [a for a in sys.argv[1:] if a in GROUPS] or list(GROUPS)


def run(name, slot):
    t0 = time.time()
    lab = None
    try:
        lab = Lab(9800 + slot * 7)
        GROUPS[name](lab)
    except Exception:
        if lab:
            lab.check(f"{name} finished", False, traceback.format_exc()[-700:])
        else:
            return [(False, f"{name} started", traceback.format_exc()[-700:])], time.time() - t0
    return lab.close(), time.time() - t0


total = failed = 0
with concurrent.futures.ThreadPoolExecutor(3) as pool:
    jobs = {pool.submit(run, name, i): name for i, name in enumerate(chosen)}
    for job in concurrent.futures.as_completed(jobs):
        results, seconds = job.result()
        good = sum(ok for ok, _, _ in results)
        total += len(results)
        failed += len(results) - good
        print(f"== {jobs[job]}: {good} of {len(results)} in {seconds:.0f}s", flush=True)
        for ok, what, detail in results:
            if not ok or "-v" in sys.argv:
                print(f"   {'ok  ' if ok else 'FAIL'} {what}  {detail if not ok else ''}", flush=True)
print(f"{total - failed} of {total} passed")
sys.exit(1 if failed else 0)
