#!/usr/bin/env python3
"""Serve the fingerprint probe and save what each browser reports.

Usage: server.py OUT_DIR [--port 18900]

Open http://127.0.0.1:PORT/?label=NAME in the browser under test (loopback keeps
the page a secure context). The page posts its result, merged with the exact
request headers of the navigation, to OUT_DIR/NAME.json.
"""

import argparse
import json
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

PAGE = Path(__file__).with_name("index.html")
ACCEPT_CH = ", ".join([
    "Sec-CH-UA-Arch", "Sec-CH-UA-Bitness", "Sec-CH-UA-Form-Factors", "Sec-CH-UA-Full-Version",
    "Sec-CH-UA-Full-Version-List", "Sec-CH-UA-Model", "Sec-CH-UA-Platform-Version",
    "Sec-CH-UA-WoW64", "Sec-CH-Device-Memory", "Sec-CH-DPR", "Sec-CH-Viewport-Width",
    "Sec-CH-Viewport-Height", "Sec-CH-Prefers-Color-Scheme", "Sec-CH-Prefers-Reduced-Motion",
    "Device-Memory", "DPR", "Viewport-Width", "Downlink", "ECT", "RTT",
])
LABEL = re.compile(r"^[A-Za-z0-9._-]{1,64}$")


def make_handler(out_dir: Path):
    navigations: dict[str, list[list[str]]] = {}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):  # quiet by default
            pass

        def _headers(self):
            # Keep order and original casing: both are part of the fingerprint.
            return [[k, v] for k, v in self.headers.items()]

        def _send(self, status, body: bytes, content_type: str, extra=None):
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Cache-Control", "no-store")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _label(self, url):
            label = parse_qs(url.query).get("label", ["unlabeled"])[0]
            return label if LABEL.match(label) else "unlabeled"

        def do_GET(self):
            url = urlparse(self.path)
            if url.path == "/":
                navigations[self._label(url)] = self._headers()
                self._send(200, PAGE.read_bytes(), "text/html; charset=utf-8", {"Accept-CH": ACCEPT_CH})
            elif url.path == "/headers":
                self._send(200, json.dumps(self._headers()).encode(), "application/json")
            else:
                self._send(404, b"not found", "text/plain")

        def do_POST(self):
            url = urlparse(self.path)
            if url.path != "/result":
                self._send(404, b"not found", "text/plain")
                return
            label = self._label(url)
            length = int(self.headers.get("Content-Length", "0"))
            result = json.loads(self.rfile.read(length))
            result["headersNavigation"] = navigations.get(label)
            path = out_dir / f"{label}.json"
            path.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n")
            print(f"saved {path}", flush=True)
            self._send(200, b"ok", "text/plain")

    return Handler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("out_dir", type=Path)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=18900)
    args = parser.parse_args()
    args.out_dir.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer((args.host, args.port), make_handler(args.out_dir))
    print(f"serving on http://{args.host}:{args.port}/", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
