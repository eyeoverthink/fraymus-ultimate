"""Single-operator loopback server. Run `python server.py` to pair your browser."""
import argparse
import hashlib
import hmac
import http.cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import threading
import urllib.parse
import webbrowser

from spine import inference, tools
from spine.runtime import Runtime, project_for

HERE = Path(__file__).resolve().parent
STATIC = {"/": "index.html", "/duet": "index.html", "/style.css": "style.css",
          "/ui.js": "ui.js", "/home.js": "home.js"}
TYPES = {"html": "text/html; charset=utf-8", "css": "text/css", "js": "text/javascript",
         "png": "image/png", "jpg": "image/jpeg", "wav": "audio/wav", "mp4": "video/mp4"}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        # Never emit request paths: one-time launch URLs contain a capability.
        pass

    def send(self, code, body=b"", mime="application/json", headers=None, size=None):
        self.send_response(code)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body) if size is None else size))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; "
                         "object-src 'none'; base-uri 'none'; img-src 'self' data: blob:; "
                         "media-src 'self' blob:; style-src 'self' 'unsafe-inline'")
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.end_headers()
        if body:
            self.wfile.write(body)

    def response(self, value, code=200):
        self.send(code, inference.dump(value).encode())

    def handle_request(self):
        srv = self.server
        self.connection.settimeout(30)
        url = urllib.parse.urlsplit(self.path)
        path = url.path
        query = dict(urllib.parse.parse_qsl(url.query))
        if self.headers.get("Host") != srv.host:
            return self.response({"error": "Unexpected host"}, 403)
        if path == "/open" and self.command == "GET":
            with srv.guard:
                if not srv.launch or not hmac.compare_digest(query.get("key", ""), srv.launch):
                    return self.response({"error": "Invalid or used launch URL"}, 403)
                srv.launch = None
            return self.send(303, headers={"Location": "/duet", "Set-Cookie":
                f"fraymus={srv.key}; HttpOnly; Path=/; SameSite=Strict; Max-Age=2592000"})
        cookies = http.cookies.SimpleCookie(self.headers.get("Cookie", ""))
        if "fraymus" not in cookies or not hmac.compare_digest(cookies["fraymus"].value, srv.key):
            return self.response({"error": "Open the private link from the Fraymus launcher."}, 403)
        rt, owner = srv.runtime, srv.owner
        if self.command == "GET":
            if path in STATIC:
                file = HERE / "apps" / STATIC[path]
                return self.send(200, file.read_bytes(), TYPES[file.suffix[1:]])
            if path == "/api/state":
                return self.response(dict(rt.state(owner, query.get("project")), csrf=srv.csrf))
            if path == "/api/duet/capabilities":
                return self.response({"tools": tools.eligible(query.get("profile", "duet"),
                                     query.get("mode", "supervised")), "models": list(inference.models())})
            match = re.fullmatch(r"/assets/([0-9a-f-]{36})/([A-Za-z0-9_.-]+\.(?:mp4|jpg|png|wav))", path)
            if match:
                project, file = match.groups()
                with rt.tx() as bus:
                    project_for(bus.db, owner, project)
                folder = rt.data / project / "assets"
                target = folder / file
                if target.is_file() and target.resolve().parent == folder and not file.startswith("."):
                    return self.stream(target)
            return self.response({"error": "Not found"}, 404)
        if (self.headers.get("Origin", "http://" + srv.host) != "http://" + srv.host or
                not hmac.compare_digest(self.headers.get("X-CSRF", ""), srv.csrf)):
            return self.response({"error": "Reload this local session."}, 403)
        size = int(self.headers.get("Content-Length", "0"))
        if path == "/api/upload":
            with rt.tx() as bus:
                project_for(bus.db, owner, query["project"])
            if not 0 < size <= 64 * 1024 ** 2:
                raise ValueError("File must be 1 byte to 64 MiB")
            data = self.rfile.read(size)
            if len(data) != size:
                raise ValueError("Incomplete upload")
            return self.response({"name": upload(rt.data / query["project"] / "assets", data)})
        if not 0 < size < 100000 or self.headers.get_content_type() != "application/json":
            raise ValueError("Expected a JSON body under 100 KB")
        req = json.loads(self.rfile.read(size))
        if not isinstance(req, dict):
            raise ValueError("Expected an object")
        if path == "/api/projects":
            return self.response({"id": rt.create(owner, req["title"], req.get("budget", 200))})
        if path in {"/api/jobs", "/api/duet/messages"}:
            if self.headers.get("Idempotency-Key"):
                req["key"] = self.headers["Idempotency-Key"]
            return self.response({"id": rt.submit(owner, req)}, 202)
        if path == "/api/decision":
            rt.decide(owner, req["project"], req["job"], req["step"], req["approve"])
        elif path == "/api/cancel":
            rt.cancel(owner, req["project"], req["job"])
        else:
            return self.response({"error": "Not found"}, 404)
        self.response({"ok": True})

    def stream(self, path):
        length = path.stat().st_size
        start, end, code = 0, length - 1, 200
        headers = {"Accept-Ranges": "bytes"}
        if self.headers.get("Range"):
            match = re.fullmatch(r"bytes=(\d+)-(\d*)", self.headers["Range"])
            if not match:
                return self.send(416)
            start, end = int(match[1]), min(int(match[2] or end), end)
            if start > end:
                return self.send(416)
            code = 206
            headers["Content-Range"] = f"bytes {start}-{end}/{length}"
        remaining = end - start + 1
        self.send(code, mime=TYPES[path.suffix[1:]], headers=headers, size=remaining)
        with path.open("rb") as src:
            src.seek(start)
            while remaining:
                chunk = src.read(min(131072, remaining))
                if not chunk:
                    return
                self.wfile.write(chunk)
                remaining -= len(chunk)

    def do_GET(self):
        try:
            self.handle_request()
        except (ConnectionError, TimeoutError):
            pass
        except (ValueError, KeyError, TypeError, OverflowError, http.cookies.CookieError) as exc:
            self.response({"error": str(exc)[:400]}, 400)
        except Exception:
            self.response({"error": "Local service error. Check terminal."}, 500)
            raise

    do_POST = do_GET


def upload(folder, data):
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        ext = ".png"
    elif data.startswith(b"\xff\xd8\xff"):
        ext = ".jpg"
    elif data[:4] == b"RIFF" and data[8:12] == b"WAVE":
        ext = ".wav"
    elif data[4:8] == b"ftyp":
        ext = ".mp4"
    else:
        raise ValueError("Choose a PNG, JPEG, WAV or MP4.")
    path = folder / (hashlib.sha256(data).hexdigest() + ext)
    if not path.exists():
        with path.open("xb") as dest:
            dest.write(data)
    return path.name


def make_server(data, port, repo=None):
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.host = f"127.0.0.1:{server.server_port}"
    server.runtime = Runtime(data, repo)
    keyfile = server.runtime.data / "operator.key"
    if not keyfile.exists():
        with os.fdopen(os.open(keyfile, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w") as f:
            f.write(secrets.token_hex(32))
    server.key = keyfile.read_text()
    if not re.fullmatch(r"[0-9a-f]{64}", server.key):
        raise ValueError("Invalid operator file")
    server.owner = inference.digest(server.key)
    server.launch = secrets.token_urlsafe(32)
    server.csrf = secrets.token_urlsafe(32)
    server.guard = threading.Lock()
    return server


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, help="Trusted local Git source for isolated checkouts")
    parser.add_argument("--port", type=int, default=7819)
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--data", type=Path, default=HERE / ".local")
    options = parser.parse_args()
    if options.repo and not (options.repo / ".git").exists():
        parser.error("Choose a local Git checkout with .git")
    with make_server(options.data, options.port, options.repo) as app:
        url = f"http://{app.host}/open?key={app.launch}"
        if options.no_browser or not webbrowser.open(url):
            print("Private one-time launch link (do not share):", url, flush=True)
        print(f"Duet listening on http://{app.host}/duet — Ctrl+C to stop.", flush=True)
        try:
            app.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            app.runtime.pool.shutdown(cancel_futures=True)
