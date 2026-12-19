#!/usr/bin/env python3
"""Run shot.py behind a pinning proxy.

Chromium is launched with service workers blocked and with a local proxy that
connects to the address it just validated. Redirects and subresources use that
same proxy, including targets Chromium would otherwise bypass. Shared address
space (100.64.0.0/10) is refused along with every other non-global address.
CREATION_AGENT_ALLOW_LOCAL_PAGES=1 is the operator opt-in for trusted local
pages. File URLs still have to land inside CREATION_WORKSPACE_REAL.
"""
from __future__ import annotations

import ipaddress
import os
import runpy
import select
import socket
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

ALLOW_LOCAL = os.environ.get("CREATION_AGENT_ALLOW_LOCAL_PAGES") == "1"
METADATA = {
    "localhost",
    "localhost.localdomain",
    "metadata",
    "metadata.google.internal",
    "metadata.google.com",
}


def address_blocked(text: str) -> bool:
    if ALLOW_LOCAL:
        return False
    try:
        ip = ipaddress.ip_address(text.split("%", 1)[0])
    except ValueError:
        return False
    mapped = getattr(ip, "ipv4_mapped", None)
    if mapped is not None:
        ip = mapped
    return not ip.is_global


def pinned_address(host: str) -> str | None:
    name = host.strip("[]").rstrip(".").lower()
    if not ALLOW_LOCAL and (
        name in METADATA or name.endswith(".localhost") or name.endswith(".local") or name.endswith(".internal")
    ):
        return None
    if address_blocked(name):
        return None
    try:
        ipaddress.ip_address(name.split("%", 1)[0])
        return name
    except ValueError:
        pass
    try:
        infos = socket.getaddrinfo(name, None, type=socket.SOCK_STREAM)
    except socket.gaierror:
        return None
    if not infos:
        return None
    chosen = None
    for info in infos:
        addr = info[4][0]
        if address_blocked(addr):
            return None
        if chosen is None:
            chosen = addr
    return chosen


def file_inside_workspace(url: str) -> bool:
    root = os.environ.get("CREATION_WORKSPACE_REAL", "").strip()
    if not root:
        return False
    parsed = urlparse(url)
    target = Path(unquote(parsed.path)).resolve()
    base = Path(root).resolve()
    try:
        target.relative_to(base)
    except ValueError:
        return False
    return True


def url_allowed(url: str) -> bool:
    parsed = urlparse(url)
    if parsed.scheme in {"data", "blob", "about"}:
        return True
    if parsed.scheme == "file":
        return ALLOW_LOCAL and file_inside_workspace(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        return False
    if ALLOW_LOCAL:
        return True
    return pinned_address(parsed.hostname) is not None


def split_host_port(target: str, default: int) -> tuple[str, int]:
    if target.startswith("["):
        host, _, rest = target[1:].partition("]")
        port = int(rest[1:]) if rest.startswith(":") and rest[1:].isdigit() else default
        return host, port
    host, sep, port_s = target.rpartition(":")
    if sep and port_s.isdigit():
        return host, int(port_s)
    return target, default


def tunnel(left: socket.socket, right: socket.socket) -> None:
    pair = [left, right]
    try:
        while True:
            readable, _, _ = select.select(pair, [], [], 20)
            if not readable:
                return
            for sock in readable:
                other = right if sock is left else left
                data = sock.recv(65536)
                if not data:
                    return
                other.sendall(data)
    except OSError:
        return
    finally:
        for sock in pair:
            try:
                sock.close()
            except OSError:
                pass


def _recv_until(sock: socket.socket, marker: bytes, limit: int) -> bytes:
    data = b""
    while marker not in data:
        chunk = sock.recv(4096)
        if not chunk:
            break
        data += chunk
        if len(data) > limit:
            break
    return data


def _header_value(head: bytes, name: str) -> str | None:
    target = name.lower().encode()
    for raw in head.split(b"\r\n")[1:]:
        if b":" not in raw:
            continue
        key, value = raw.split(b":", 1)
        if key.strip().lower() == target:
            return value.strip().decode("latin1")
    return None


def _read_line(sock: socket.socket, buf: bytes, limit: int = 65536) -> tuple[bytes | None, bytes]:
    while b"\r\n" not in buf:
        chunk = sock.recv(4096)
        if not chunk:
            return None, buf
        buf += chunk
        if len(buf) > limit:
            return None, buf
    line, _, buf = buf.partition(b"\r\n")
    return line, buf


def _relay_chunked(upstream: socket.socket, client: socket.socket, buf: bytes) -> tuple[bytes, bool]:
    """Forward chunks in bounded pieces. Return leftover bytes and whether the body was truncated."""
    while True:
        line, buf = _read_line(upstream, buf)
        if line is None:
            if buf:
                client.sendall(buf)
            return b"", True
        client.sendall(line + b"\r\n")
        try:
            size = int(line.split(b";", 1)[0].strip() or b"0", 16)
        except ValueError:
            return b"", True
        if size < 0:
            return b"", True
        if size == 0:
            while True:
                if buf.startswith(b"\r\n"):
                    client.sendall(b"\r\n")
                    return buf[2:], False
                trailer, buf = _read_line(upstream, buf)
                if trailer is None:
                    if buf:
                        client.sendall(buf)
                    return b"", True
                client.sendall(trailer + b"\r\n")
                if trailer == b"":
                    return buf, False
        remaining = size
        while remaining > 0:
            if buf:
                take = buf[:remaining]
                client.sendall(take)
                remaining -= len(take)
                buf = buf[len(take):]
                continue
            chunk = upstream.recv(min(65536, remaining))
            if not chunk:
                return b"", True
            client.sendall(chunk)
            remaining -= len(chunk)
        while len(buf) < 2:
            chunk = upstream.recv(2 - len(buf))
            if not chunk:
                if buf:
                    client.sendall(buf)
                return b"", True
            buf += chunk
        client.sendall(buf[:2])
        buf = buf[2:]


def _read_headers(upstream: socket.socket, pending: bytes) -> bytes:
    data = pending
    while b"\r\n\r\n" not in data:
        chunk = upstream.recv(4096)
        if not chunk:
            break
        data += chunk
        if len(data) > 1024 * 1024:
            break
    return data


def relay_response(upstream: socket.socket, client: socket.socket, method: str) -> bool:
    """Forward responses until the final one. True means the client must be closed."""
    pending = b""
    while True:
        blob = _read_headers(upstream, pending)
        marker = b"\r\n\r\n"
        if marker not in blob:
            if blob:
                client.sendall(blob)
            return True
        head, extra = blob.split(marker, 1)
        client.sendall(head + marker)
        status = head.split(b"\r\n", 1)[0].split(b" ")
        code = int(status[1]) if len(status) > 1 and status[1].isdigit() else 0
        if 100 <= code < 200 and code != 101:
            pending = extra
            continue
        if code == 101:
            return True
        if method.upper() == "HEAD" or code in {204, 304}:
            return False
        encoding = (_header_value(head, "transfer-encoding") or "").lower()
        if "chunked" in encoding:
            _rest, truncated = _relay_chunked(upstream, client, extra)
            return truncated
        length = _header_value(head, "content-length")
        if length is not None and length.isdigit():
            total = int(length)
            client.sendall(extra[:total])
            remaining = total - len(extra)
            while remaining > 0:
                chunk = upstream.recv(min(65536, remaining))
                if not chunk:
                    return True
                client.sendall(chunk)
                remaining -= len(chunk)
            return False
        if extra:
            client.sendall(extra)
        while True:
            chunk = upstream.recv(65536)
            if not chunk:
                break
            client.sendall(chunk)
        return True


class PinHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args) -> None:
        return

    def do_CONNECT(self) -> None:
        host, port = split_host_port(self.path, 443)
        ip = pinned_address(host)
        if ip is None:
            self.send_error(403, "blocked")
            return
        try:
            upstream = socket.create_connection((ip, port), timeout=20)
        except OSError:
            self.send_error(502, "unreachable")
            return
        self.send_response(200, "Connection Established")
        self.end_headers()
        tunnel(self.connection, upstream)

    def _forward(self) -> None:
        parsed = urlparse(self.path)
        if parsed.scheme != "http" or not parsed.hostname:
            self.send_error(400, "blocked")
            return
        ip = pinned_address(parsed.hostname)
        if ip is None:
            self.send_error(403, "blocked")
            return
        length = int(self.headers.get("Content-Length", "0") or "0")
        body = self.rfile.read(length) if length else None
        try:
            upstream = socket.create_connection((ip, parsed.port or 80), timeout=20)
        except OSError:
            self.send_error(502, "unreachable")
            return
        path = parsed.path or "/"
        if parsed.query:
            path = f"{path}?{parsed.query}"
        header_lines = [f"{self.command} {path} HTTP/1.1", f"Host: {parsed.netloc}", "Connection: close"]
        for key, value in self.headers.items():
            if key.lower() in {"host", "proxy-connection", "proxy-authorization", "connection"}:
                continue
            header_lines.append(f"{key}: {value}")
        payload = ("\r\n".join(header_lines) + "\r\n\r\n").encode()
        try:
            upstream.sendall(payload)
            if body:
                upstream.sendall(body)
            if relay_response(upstream, self.connection, self.command):
                self.close_connection = True
        except OSError:
            self.send_error(502, "unreachable")
        finally:
            upstream.close()

    def do_GET(self) -> None:
        self._forward()

    def do_HEAD(self) -> None:
        self._forward()

    def do_POST(self) -> None:
        self._forward()

    def do_PUT(self) -> None:
        self._forward()

    def do_DELETE(self) -> None:
        self._forward()

    def do_OPTIONS(self) -> None:
        self._forward()

    def do_PATCH(self) -> None:
        self._forward()


def start_proxy() -> ThreadingHTTPServer:
    server = ThreadingHTTPServer(("127.0.0.1", 0), PinHandler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def install(proxy_port: int) -> None:
    import playwright.sync_api as api

    original = api.sync_playwright
    proxy = f"http://127.0.0.1:{proxy_port}"

    def sync_playwright():
        manager = original()

        class Guarded:
            def __enter__(self):
                playwright = manager.__enter__()
                launch = playwright.chromium.launch

                def guarded_launch(*args, **kwargs):
                    launch_args = list(kwargs.get("args") or [])
                    launch_args.append("--proxy-bypass-list=<-loopback>")
                    kwargs["args"] = launch_args
                    kwargs["proxy"] = {"server": proxy}
                    browser = launch(*args, **kwargs)
                    new_page = browser.new_page

                    def guarded_page(*page_args, **page_kwargs):
                        page_kwargs["service_workers"] = "block"
                        page = new_page(*page_args, **page_kwargs)

                        def handle(route):
                            if url_allowed(route.request.url):
                                route.continue_()
                            else:
                                route.abort("blockedbyclient")

                        page.route("**/*", handle)
                        return page

                    browser.new_page = guarded_page
                    return browser

                playwright.chromium.launch = guarded_launch
                return playwright

            def __exit__(self, exc_type, exc, tb):
                return manager.__exit__(exc_type, exc, tb)

        return Guarded()

    api.sync_playwright = sync_playwright


def main() -> None:
    if len(sys.argv) < 2:
        raise SystemExit("shot_guard.py needs the shot.py path and its arguments")
    server = start_proxy()
    try:
        install(server.server_address[1])
        shot = sys.argv[1]
        sys.argv = sys.argv[1:]
        runpy.run_path(shot, run_name="__main__")
    finally:
        server.shutdown()


if __name__ == "__main__":
    main()
