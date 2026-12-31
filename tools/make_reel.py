"""Render the "how it was built" film.

    python tools/make_reel.py preview 1.5 7 12.25 ...    still frames, to check the design
    python tools/make_reel.py film [from to]             the finished video in dist/

reel/facts.json holds the numbers shown; reel/assets the early pictures. The environment variables
REEL_FILE and REEL_BITRATE (bits per second) choose another file name and a smaller or larger file.
"""
import base64
import os
import sys
import time

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(root, "tools"))
import cdp  # noqa: E402

PAGE = """<!doctype html><meta charset="utf-8"><title>reel</title><link rel="icon" href="data:,">
<body style="margin:0;background:#000;overflow:hidden"><canvas id="c" style="display:block;width:540px;height:960px"></canvas>
<script>addEventListener('unhandledrejection', e => { window.trouble = String(e.reason && e.reason.stack || e.reason); });</script>
<script type="module">
import { Film, film } from './reel.js';
const facts = await (await fetch('facts.json')).json();
const movie = window.movie = await Film.create(document.getElementById('c'), facts);
window.show = async (t) => {               // jump to a moment, letting its scene run up to it
  const s = movie.scenes.find((q) => t < q.end);
  movie.current = null;
  for (let u = s.start; u < t; u += 1 / 60) await movie.frame(u);
  await movie.frame(t);
  await movie.gpu.queue.onSubmittedWorkDone();
};
window.make = (from, to, bitrate) => { window.part = 0; film(movie, (p) => { window.part = p; }, { from, to: to ?? movie.length, bitrate }).then((b) => { window.blob = b; }, (e) => { window.trouble = String(e.stack || e); }); };
window.ready = movie.length;
</script>"""

mode, *numbers = sys.argv[1:]
numbers = [float(n) for n in numbers]
folder = os.path.join(root, "reel")
page_file = os.path.join(folder, f"_page{os.getpid()}.html")
with open(page_file, "w", encoding="utf-8") as f:
    f.write(PAGE)
server, port = cdp.serve(root)
edge = cdp.Edge(f"http://127.0.0.1:{port}/reel/{os.path.basename(page_file)}", port=9350 + os.getpid() % 90, headless=True)
try:
    page = edge.page("_page")
    page.call("Emulation.setDeviceMetricsOverride", width=540, height=960, deviceScaleFactor=1, mobile=False)
    length = page.wait("window.ready || (window.trouble && {trouble: window.trouble})", 60)
    print("length", length)
    if mode == "preview":
        out = os.environ.get("REEL_OUT", os.path.join(folder, "preview"))
        os.makedirs(out, exist_ok=True)
        for t in numbers:
            page.js(f"await window.show({t}); return 1")
            page.shot(os.path.join(out, f"t{t:05.2f}.png"))
    else:
        page.js(f"window.make({numbers[0] if numbers else 0}, {numbers[1] if len(numbers) > 1 else 'undefined'}, {os.environ.get('REEL_BITRATE', 'undefined')}); return 1")
        t0 = time.time()
        while True:
            state = page.js("return [window.part, window.blob ? window.blob.size : 0, window.trouble || null]")
            if state[2]:
                print("FAILED", state[2])
                sys.exit(1)
            if state[1]:
                break
            time.sleep(1)
        size = state[1]
        name = os.environ.get("REEL_FILE", os.path.join(root, "dist", "How it was built (reel).mp4"))
        with open(name, "wb") as f:
            step = 3 << 20
            for at in range(0, size, step):
                f.write(base64.b64decode(page.js(
                    f"const b = new Uint8Array(await window.blob.slice({at}, {at + step}).arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768)); return btoa(s);")))
        print(f"{name}: {size / 1e6:.1f} MB, rendered in {time.time() - t0:.0f} s")
        print("seconds spent:", {k: round(v / 1000, 1) for k, v in page.js("return window.movie.spent").items()})
    for kind, text in page.console:
        if kind in ("error", "exception"):
            print(f"[{kind}] {text}"[:500])
finally:
    edge.close()
    os.remove(page_file)
