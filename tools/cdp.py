"""Drive a Chromium window (Edge or the packaged app) from Python.

Standard library only: a static file server for the app folder and a small
DevTools-protocol client. Used by the tests and to capture screenshots.
"""
import base64
import http.server
import json
import os
import socket
import struct
import subprocess
import tempfile
import threading
import time
import urllib.request

EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
GPU_FLAGS = ["--force_high_performance_gpu", "--enable-features=WebGPUDeveloperFeatures"]


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript", ".mjs": "text/javascript",
        ".wgsl": "text/plain", ".svg": "image/svg+xml", ".woff2": "font/woff2",
    }

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        super().end_headers()

    def log_message(self, *args):
        pass


def serve(folder, port=0):
    """Serve a folder on localhost; returns (server, port)."""
    handler = lambda *a, **k: QuietHandler(*a, directory=folder, **k)
    http.server.ThreadingHTTPServer.request_queue_size = 128     # browsers open many connections at once
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
    server.handle_error = lambda *a: None                         # and drop them without notice
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, server.server_address[1]


class WebSocket:
    """Minimal RFC 6455 client: text frames, fragmentation, ping."""

    def __init__(self, url, timeout=120):
        host_port, path = url[len("ws://"):].split("/", 1)
        host, port = host_port.split(":")
        self.sock = socket.create_connection((host, int(port)), timeout=timeout)
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall((
            f"GET /{path} HTTP/1.1\r\nHost: {host_port}\r\nUpgrade: websocket\r\n"
            f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n\r\n").encode())
        self.buffer = b""
        while b"\r\n\r\n" not in self.buffer:
            self.buffer += self.sock.recv(4096)
        head, self.buffer = self.buffer.split(b"\r\n\r\n", 1)
        if b" 101 " not in head.split(b"\r\n")[0]:
            raise ConnectionError(head.decode(errors="replace"))

    def _read(self, n):
        while len(self.buffer) < n:
            chunk = self.sock.recv(1 << 20)
            if not chunk:
                raise ConnectionError("browser closed the connection")
            self.buffer += chunk
        out, self.buffer = self.buffer[:n], self.buffer[n:]
        return out

    def send(self, text, opcode=1):
        data = text.encode() if isinstance(text, str) else text
        mask = os.urandom(4)
        n = len(data)
        head = bytes([0x80 | opcode])
        if n < 126:
            head += bytes([0x80 | n])
        elif n < 65536:
            head += bytes([0x80 | 126]) + struct.pack(">H", n)
        else:
            head += bytes([0x80 | 127]) + struct.pack(">Q", n)
        repeated = (mask * (n // 4 + 1))[:n]
        body = (int.from_bytes(data, "big") ^ int.from_bytes(repeated, "big")).to_bytes(n, "big") if n else b""
        self.sock.sendall(head + mask + body)

    def recv(self):
        parts = []
        while True:
            b0, b1 = self._read(2)
            n = b1 & 0x7F
            if n == 126:
                n = struct.unpack(">H", self._read(2))[0]
            elif n == 127:
                n = struct.unpack(">Q", self._read(8))[0]
            data = self._read(n)
            op = b0 & 0x0F
            if op == 9:
                self.send(data, opcode=10)
                continue
            if op == 8:
                raise ConnectionError("browser closed the connection")
            parts.append(data)
            if b0 & 0x80:
                return b"".join(parts).decode()


class Page:
    """One browser page under remote control."""

    def __init__(self, port, match=None, timeout=40):
        deadline = time.time() + timeout
        target = None
        while target is None:
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/json", timeout=5) as r:
                    pages = [t for t in json.load(r) if t["type"] == "page"]
                pages = [t for t in pages if match is None or match in t["url"]]
                target = pages[0] if pages else None
            except OSError:
                pass
            if target is None:
                if time.time() > deadline:
                    raise TimeoutError("the browser page did not appear")
                time.sleep(0.2)
        self.ws = WebSocket(target["webSocketDebuggerUrl"])
        self.next_id = 0
        self.events = []
        self.console = []
        for domain in ("Runtime", "Page", "Log"):
            self.call(domain + ".enable")

    def call(self, method, **params):
        self.next_id += 1
        wanted = self.next_id
        self.ws.send(json.dumps({"id": wanted, "method": method, "params": params}))
        while True:
            m = json.loads(self.ws.recv())
            if m.get("id") == wanted:
                if "error" in m:
                    raise RuntimeError(f"{method}: {m['error']}")
                return m.get("result", {})
            self._event(m)

    def _event(self, m):
        method = m.get("method")
        p = m.get("params", {})
        if method == "Runtime.consoleAPICalled":
            text = " ".join(str(a.get("value", a.get("description", ""))) for a in p["args"])
            self.console.append((p["type"], text))
        elif method == "Runtime.exceptionThrown":
            d = p["exceptionDetails"]
            self.console.append(("exception", d.get("exception", {}).get("description", d.get("text"))))
        elif method == "Log.entryAdded":
            e = p["entry"]
            self.console.append((e["level"], f"{e['text']} {e.get('url', '')}"))
        else:
            self.events.append(m)

    def js(self, code, timeout=None):
        """Evaluate JavaScript (await allowed) and return its value."""
        r = self.call("Runtime.evaluate", expression=f"(async () => {{ {code} }})()",
                      awaitPromise=True, returnByValue=True, userGesture=True)
        if "exceptionDetails" in r:
            d = r["exceptionDetails"]
            raise RuntimeError(d.get("exception", {}).get("description", d.get("text")))
        return r["result"].get("value")

    def wait(self, expression, timeout=60):
        """Wait until a JavaScript expression is truthy; returns its value."""
        end = time.time() + timeout
        while time.time() < end:
            try:
                v = self.js(f"return {expression};")
            except RuntimeError as e:          # the page is still being created
                if "execution context" not in str(e):
                    raise
                v = None
            if v:
                return v
            time.sleep(0.1)
        raise TimeoutError(f"{expression} stayed false; console: {self.console[-8:]}")

    def shot(self, path, clip=None, quality=None):
        kind = "jpeg" if path.lower().endswith((".jpg", ".jpeg")) else "png"
        args = {"format": kind}
        if kind == "jpeg":
            args["quality"] = quality or 92
        if clip:
            args["clip"] = dict(zip(("x", "y", "width", "height"), clip), scale=1)
        data = base64.b64decode(self.call("Page.captureScreenshot", **args)["data"])
        with open(path, "wb") as f:
            f.write(data)
        return path

    # ---- real input events -------------------------------------------------
    def mouse(self, kind, x, y, button="none", buttons=0, clicks=0, **more):
        self.call("Input.dispatchMouseEvent", type=kind, x=x, y=y, button=button,
                  buttons=buttons, clickCount=clicks, **more)

    def click(self, x, y, button="left", clicks=1):
        self.mouse("mouseMoved", x, y)
        bit = {"left": 1, "right": 2, "middle": 4}[button]
        for n in range(1, clicks + 1):
            self.mouse("mousePressed", x, y, button, bit, n)
            self.mouse("mouseReleased", x, y, button, 0, n)

    def drag(self, x0, y0, x1, y1, steps=12, button="left", pause=0.012):
        bit = {"left": 1, "right": 2, "middle": 4}[button]
        self.mouse("mouseMoved", x0, y0)
        self.mouse("mousePressed", x0, y0, button, bit, 1)
        for i in range(1, steps + 1):
            t = i / steps
            self.mouse("mouseMoved", x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, button, bit)
            time.sleep(pause)
        self.mouse("mouseReleased", x1, y1, button, 0, 1)

    def wheel(self, x, y, dy):
        self.mouse("mouseWheel", x, y, deltaX=0, deltaY=dy)

    def key(self, key, code=None, vk=0, text=None, modifiers=0):
        base = dict(key=key, code=code or key, windowsVirtualKeyCode=vk, modifiers=modifiers)
        self.call("Input.dispatchKeyEvent", type="keyDown", **base, **({"text": text} if text else {}))
        self.call("Input.dispatchKeyEvent", type="keyUp", **base)

    def centre(self, selector):
        """Centre of the first element matching a selector, scrolled into view."""
        r = self.js(f"""const e = document.querySelector({json.dumps(selector)});
            if (!e) return null; e.scrollIntoView({{block: 'nearest'}});
            const r = e.getBoundingClientRect(); return [r.x + r.width/2, r.y + r.height/2, r.width, r.height];""")
        if not r or r[2] == 0:
            raise LookupError(f"{selector} is not on screen")
        return r[0], r[1]

    def press(self, selector):
        self.click(*self.centre(selector))


class Edge:
    """A private Edge window with its own temporary profile."""

    def __init__(self, url, port=9410, size=(1600, 900), headless=False, flags=()):
        self.profile = tempfile.mkdtemp(prefix="qtl-edge-")
        args = [EDGE, f"--user-data-dir={self.profile}", f"--remote-debugging-port={port}",
                "--remote-allow-origins=*", "--no-first-run", "--no-default-browser-check",
                "--disable-background-timer-throttling", "--disable-renderer-backgrounding",
                "--disable-backgrounding-occluded-windows", "--hide-crash-restore-bubble",
                "--disable-sync", "--disable-extensions",
                f"--window-size={size[0]},{size[1]}", *GPU_FLAGS, *flags]
        if headless:
            args.append("--headless=new")
        args.append(f"--app={url}" if not headless else url)
        self.process = subprocess.Popen(args)
        self.port = port

    def page(self, match=None):
        return Page(self.port, match)

    def close(self):
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/json/version", timeout=3) as r:
                ws = WebSocket(json.load(r)["webSocketDebuggerUrl"])
            ws.send(json.dumps({"id": 1, "method": "Browser.close"}))
        except OSError:
            pass
        try:
            self.process.wait(10)
        except subprocess.TimeoutExpired:
            self.process.terminate()
        import shutil
        time.sleep(0.5)
        shutil.rmtree(self.profile, ignore_errors=True)
