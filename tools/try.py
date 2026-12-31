"""Run a JavaScript module snippet against the app's modules on the fast GPU and print what it returns.

    python tools/try.py snippet.js [seconds]

The snippet is a module body; `import` paths start at /app/js/. It should set window.result.
"""
import json
import os
import sys

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(root, "tools"))
import cdp  # noqa: E402

source = open(sys.argv[1], encoding="utf-8").read()
limit = float(sys.argv[2]) if len(sys.argv) > 2 else 45
page_file = os.path.join(root, "tests", f"_try{os.getpid()}.html")
with open(page_file, "w", encoding="utf-8") as f:
    f.write("<!doctype html><meta charset='utf-8'><link rel='icon' href='data:,'><script>window.log=[];"
            "addEventListener('error',e=>{window.result={error:e.message}});"
            "addEventListener('unhandledrejection',e=>{window.result={error:String(e.reason&&e.reason.stack||e.reason)}});"
            "</script><script type='module'>\n" + source + "\n</script>")
server, port = cdp.serve(root)
edge = cdp.Edge(f"http://127.0.0.1:{port}/tests/{os.path.basename(page_file)}", port=9500 + os.getpid() % 300, headless=True)
try:
    page = edge.page("_try")
    try:
        out = page.wait("window.result", limit)
    except TimeoutError:
        out = {"timeout": page.js("return window.log")}
    print(json.dumps(out, indent=1) if not isinstance(out, str) else out)
    for kind, text in page.console:
        if "crbug.com/369219127" not in text:
            print(f"[{kind}] {text}"[:1500])
finally:
    edge.close()
    os.remove(page_file)
