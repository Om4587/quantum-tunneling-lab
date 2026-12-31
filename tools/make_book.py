"""Make the booklet "Through the Wall" that explains the lab's theories.

    python tools/make_book.py pictures [name ...]     photographs, taken with the lab's engine
    python tools/make_book.py pdf                      the booklet, into dist/

Text and layout are in book/book.html and book/book.css, the drawings in book/figures.js.
"""
import base64
import os
import sys
import time

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(root, "tools"))
import cdp  # noqa: E402

BOOK = os.path.join(root, "book")
NAME = "Through the Wall - quantum tunneling in simple words.pdf"
STUDIO = """<!doctype html><meta charset="utf-8"><title>studio</title><link rel="icon" href="data:,">
<body style="margin:0;background:#000"><canvas id="c"></canvas>
<script>addEventListener('unhandledrejection', e => { window.trouble = String(e.reason && e.reason.stack || e.reason); });</script>
<script type="module">
import { Photographer, SHOTS } from './pictures.js';
window.names = Object.keys(SHOTS);
window.studio = await Photographer.create(document.getElementById('c'));
</script>"""


def browser(path):
    server, port = cdp.serve(root)
    edge = cdp.Edge(f"http://127.0.0.1:{port}/book/{path}", port=9450 + os.getpid() % 90, headless=True)
    return edge, edge.page(path)


def complain(page):
    bad = [f"[{k}] {t}"[:400] for k, t in page.console if k in ("error", "exception", "warning") and "crbug.com" not in t]
    print("\n".join(dict.fromkeys(bad)))


def pictures(names):
    out = os.path.join(BOOK, "pictures")
    os.makedirs(out, exist_ok=True)
    temp = os.path.join(BOOK, f"_studio{os.getpid()}.html")
    with open(temp, "w", encoding="utf-8") as f:
        f.write(STUDIO)
    edge, page = browser(os.path.basename(temp))
    try:
        page.wait("window.studio || window.trouble", 60)
        for name in names or page.js("return window.names"):
            t0 = time.time()
            data = base64.b64decode(page.js(f"return await window.studio.take({name!r})"))
            with open(os.path.join(out, name + ".jpg"), "wb") as f:
                f.write(data)
            print(f"{name}: {len(data) / 1e3:.0f} KB in {time.time() - t0:.1f} s", flush=True)
        complain(page)
    finally:
        edge.close()
        os.remove(temp)


def pdf():
    edge, page = browser("book.html")
    try:
        t0 = time.time()
        page.wait("window.finished || window.trouble", 90)
        print("drawn in", round(time.time() - t0, 1), "s")
        report = page.js("return window.trouble || window.report")
        print(report)
        r = page.call("Page.printToPDF", preferCSSPageSize=True, printBackground=True, displayHeaderFooter=False,
                      generateTaggedPDF=True, generateDocumentOutline=True, transferMode="ReturnAsStream")
        parts = []
        while True:
            chunk = page.call("IO.read", handle=r["stream"], size=1 << 20)
            parts.append(base64.b64decode(chunk["data"]) if chunk.get("base64Encoded") else chunk["data"].encode())
            if chunk.get("eof"):
                break
        page.call("IO.close", handle=r["stream"])
        path = os.environ.get("BOOK_FILE", os.path.join(root, "dist", NAME))
        with open(path, "wb") as f:
            f.write(b"".join(parts))
        print(f"{path}: {os.path.getsize(path) / 1e6:.1f} MB")
        complain(page)
    finally:
        edge.close()


if __name__ == "__main__":
    if sys.argv[1:2] == ["pictures"]:
        pictures(sys.argv[2:])
    else:
        pdf()
