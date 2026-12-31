"""Load a snippet page, run a list of JavaScript calls, and save a screenshot after each.

    python tools/look.py snippet.js outdir WIDTHxHEIGHT "name=js expression" ...
"""
import json
import os
import sys

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(root, "tools"))
import cdp  # noqa: E402

snippet, outdir, size, *shots = sys.argv[1:]
w, h = map(int, size.split("x"))
os.makedirs(outdir, exist_ok=True)
page_file = os.path.join(root, "tests", f"_look{os.getpid()}.html")
with open(page_file, "w", encoding="utf-8") as f:
    f.write("<!doctype html><meta charset='utf-8'><link rel='icon' href='data:,'><body><script>"
            "addEventListener('error',e=>{window.result={error:e.message}});"
            "addEventListener('unhandledrejection',e=>{window.result={error:String(e.reason&&e.reason.stack||e.reason)}});"
            "</script><script type='module'>\n" + open(snippet, encoding="utf-8").read() + "\n</script>")
server, port = cdp.serve(root)
edge = cdp.Edge(f"http://127.0.0.1:{port}/tests/{os.path.basename(page_file)}", port=9500 + os.getpid() % 300, headless=True)
try:
    page = edge.page("_look")
    page.call("Emulation.setDeviceMetricsOverride", width=w, height=h, deviceScaleFactor=1, mobile=False)
    print(json.dumps(page.wait("window.result", 45))[:1500])
    for shot in shots:
        name, code = shot.split("=", 1)
        print(name, json.dumps(page.js("return " + code))[:600])
        page.shot(os.path.join(outdir, name + ".png"))
    for kind, text in page.console:
        if "crbug.com/369219127" not in text:
            print(f"[{kind}] {text}"[:1500])
finally:
    edge.close()
    os.remove(page_file)
