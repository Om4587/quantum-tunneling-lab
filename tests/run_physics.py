"""Physics tests, run on the fast GPU in hidden Edge windows.

    python tests/run_physics.py             every part, a few at a time
    python tests/run_physics.py theory 2    chosen parts only      (-v for details)
"""
import concurrent.futures
import json
import os
import sys

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(root, "tools"))
import cdp  # noqa: E402

LIMIT = 50          # seconds allowed for one part
verbose = "-v" in sys.argv
chosen = [a for a in sys.argv[1:] if not a.startswith("-")]
server, port = cdp.serve(root)


def run(part, slot):
    edge = cdp.Edge(f"http://127.0.0.1:{port}/tests/index.html?part={part}", port=9420 + slot, headless=True)
    try:
        page = edge.page("tests/index.html")
        try:
            out = page.wait("window.result", LIMIT)
        except TimeoutError:
            return {"crash": f"still running after {LIMIT}s", "progress": page.js("return window.progress"), "console": page.console[-6:]}
        out["parts"] = page.js("return window.parts")
        return out
    except Exception as e:          # a browser that would not start, or that died
        return {"crash": repr(e)}
    finally:
        edge.close()


def report(part, out):
    if "crash" in out:
        print(f"FAIL part {part}: {out['crash']}  {out.get('progress', '')}  {out.get('console', '')}", flush=True)
        return 1, 1
    bad = 0
    for r in out["results"]:
        bad += not r["pass"]
        time = f"  {r['seconds']:.1f}s" if r.get("seconds") else ""
        print(f"{'ok  ' if r['pass'] else 'FAIL'} {r['name']:<44} got {r['got']:<14.8g} want {r['want']:<14.8g} tol {r['tol']:g}{time}", flush=True)
        if verbose and r.get("extra"):
            print("       ", json.dumps(r["extra"])[:400])
    for e in out["errors"]:
        print("GPU error:", e[:600])
    return len(out["results"]), bad + len(out["errors"])


if not chosen:
    with open(os.path.join(root, "app", "js", "verify.js"), encoding="utf-8") as f:
        chosen = ["theory", "waves", "corral", "paths", "slanted", "heavy", "pair", "resonant", "volume", "calm", "longest", "wells"]
        chosen += [str(i) for i in range(f.read().count("\n    tolerance:"))]
total = failed = 0
with concurrent.futures.ThreadPoolExecutor(3) as pool:
    jobs = {pool.submit(run, p, i): p for i, p in enumerate(chosen)}
    for job in concurrent.futures.as_completed(jobs):
        n, bad = report(jobs[job], job.result())
        total += n
        failed += bad
print(f"{total - failed} of {total} passed")
sys.exit(1 if failed else 0)