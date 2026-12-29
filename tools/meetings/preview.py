"""Serve one simulated Meetings walkthrough locally. Use --redesign for the new screens."""

import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

PAGE = Path(__file__).resolve().parents[2] / "docs" / "MEETINGS-UX.html"
ADDRESS = ("127.0.0.1", 4173)


class Preview(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.headers.get("Host") != f"{ADDRESS[0]}:{ADDRESS[1]}" or urlsplit(self.path).path != "/":
            self.send_error(404)
            return
        content = PAGE.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; "
                         "script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        self.send_header("Permissions-Policy", "microphone=(), camera=(), display-capture=()")
        self.end_headers()
        if self.command == "GET":
            self.wfile.write(content)

    do_HEAD = do_GET


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--redesign", action="store_true", help="Preview the new recording screens on port 4174")
    if parser.parse_args().redesign:
        PAGE = PAGE.with_name("MEETINGS-REDESIGN.html")
        ADDRESS = ("127.0.0.1", 4174)
    with ThreadingHTTPServer(ADDRESS, Preview) as server:
        print(f"Vaak Meetings preview at http://{ADDRESS[0]}:{ADDRESS[1]}/", flush=True)
        server.serve_forever()
