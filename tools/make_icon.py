"""Draw the program icon in a hidden browser and pack it as host/app.ico."""
import base64
import json
import os
import struct
import sys

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(root, "tools"))
import cdp  # noqa: E402

SVG = """<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'>
<defs><linearGradient id='g' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='#161c2b'/><stop offset='1' stop-color='#080a10'/></linearGradient>
<linearGradient id='w' x1='0' y1='0' x2='0' y2='1'><stop offset='0' stop-color='#c5ccff'/><stop offset='1' stop-color='#7f8cf0'/></linearGradient></defs>
<rect x='1.500' y='1.500' width='61' height='61' rx='14' fill='url(#g)' stroke='#2b3550' stroke-width='1.500'/>
<rect x='28' y='11' width='8' height='42' rx='2' fill='url(#w)' fill-opacity='.38' stroke='#c5ccff' stroke-width='1.600'/>
<path d='M6 32c2.700-17 6-17 8.700 0s6 17 8.700 0c1.500-9.500 3-11 4.600-6' fill='none' stroke='#45a3ff' stroke-width='4.400' stroke-linecap='round'/>
<path d='M37 32c1.900-6 4-6 5.900 0s4 6 5.900 0 4-6 5.900 0 2.500 4 3.800 2' fill='none' stroke='#ffc04d' stroke-width='3.600' stroke-linecap='round'/></svg>"""

page_file = os.path.join(root, "tests", "_icon.html")
open(page_file, "w", encoding="utf-8").write("<!doctype html><link rel='icon' href='data:,'><title>icon</title>")
server, port = cdp.serve(root)
edge = cdp.Edge(f"http://127.0.0.1:{port}/tests/_icon.html", port=9466, headless=True)
try:
    page = edge.page("_icon")
    page.wait("document.title === 'icon'")
    images = []
    for size in (256, 128, 64, 48, 32, 24, 16):
        data = page.js(f"""const i = new Image(); i.src = 'data:image/svg+xml,' + encodeURIComponent({json.dumps(SVG)}); await i.decode();
            const c = document.createElement('canvas'); c.width = c.height = {size}; c.getContext('2d').drawImage(i, 0, 0, {size}, {size});
            return c.toDataURL('image/png').split(',')[1];""")
        images.append((size, base64.b64decode(data)))
finally:
    edge.close()
    os.remove(page_file)
head = struct.pack("<HHH", 0, 1, len(images))
offset = 6 + 16 * len(images)
table = b""
for size, png in images:
    table += struct.pack("<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32, len(png), offset)
    offset += len(png)
with open(os.path.join(root, "host", "app.ico"), "wb") as f:
    f.write(head + table + b"".join(p for _, p in images))
print("app.ico", offset, "bytes")
