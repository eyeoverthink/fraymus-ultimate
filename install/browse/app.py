"""
Fraymus Ultimate (agent tools, stage 2): the browse_url service.

POST /fetch {"url": "..."} -> {"status": "ok"|"blocked"|"offline"|"error"|"unsupported", ...}

Fetches one public web page and returns it as clean Markdown (trafilatura, readability as a fallback), with its
title and the final URL after redirects. Guards against SSRF: http/https only, no credentials in the URL, every
address the host name resolves to must be public (no private, loopback, link-local, CGNAT, multicast, reserved or
metadata address), checked after DNS and again after every redirect, and the connection goes to the address that
was checked (no second lookup, so DNS rebinding cannot swap it). Time, size and redirect count are capped.
Standard library only, except the extractors, which are imported lazily so the guard is testable without them.
"""
import http.client
import ipaddress
import json
import os
import re
import socket
import ssl
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urljoin, urlsplit

MAX_BYTES = int(os.environ.get("BROWSE_MAX_BYTES", 3_000_000))
MAX_MARKDOWN_CHARS = int(os.environ.get("BROWSE_MAX_MARKDOWN", 12_000))
TOTAL_TIMEOUT_S = float(os.environ.get("BROWSE_TIMEOUT", 15))
MAX_REDIRECTS = 5
USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) FraymusNOMAD-browse/1.0 (+offline-first assistant)"
PROBE_HOSTS = tuple(h for h in os.environ.get("BROWSE_PROBE_HOSTS", "one.one.one.one,dns.google").split(",") if h)

# Not "global" for our purposes even where Python's is_global says otherwise, plus anything configured
# (BROWSE_BLOCK_CIDRS, e.g. the Docker networks, which are private ranges and blocked anyway).
_EXTRA_BLOCKED = [
    ipaddress.ip_network(n)
    for n in (
        "0.0.0.0/8",
        "100.64.0.0/10",  # carrier-grade NAT / tailnets
        "169.254.0.0/16",  # link-local, cloud metadata 169.254.169.254
        "192.0.0.0/24",
        "198.18.0.0/15",
        "fd00:ec2::254/128",  # AWS IPv6 metadata
        "64:ff9b::/96",  # NAT64 can reach IPv4 private space
    )
] + [ipaddress.ip_network(c.strip()) for c in os.environ.get("BROWSE_BLOCK_CIDRS", "").split(",") if c.strip()]


class BrowseError(Exception):
    status = "error"


class Blocked(BrowseError):
    status = "blocked"


class Offline(BrowseError):
    status = "offline"


class Unsupported(BrowseError):
    status = "unsupported"


def ip_allowed(raw: str) -> bool:
    try:
        ip = ipaddress.ip_address(raw.split("%", 1)[0])
    except ValueError:
        return False
    if ip.version == 6 and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    if not ip.is_global or ip.is_multicast:
        return False
    return not any(ip in net for net in _EXTRA_BLOCKED if net.version == ip.version)


def check_url(url: str):
    """Scheme, host and credentials check. Returns (scheme, host, port, path_and_query)."""
    if not isinstance(url, str) or len(url) > 2048:
        raise BrowseError("URL missing or too long")
    parts = urlsplit(url.strip())
    scheme = parts.scheme.lower()
    if scheme not in ("http", "https"):
        raise Blocked(f"only http and https URLs can be opened (got {scheme or 'none'})")
    if parts.username or parts.password or "@" in parts.netloc:
        raise Blocked("URLs with a user name or password are not opened")
    host = parts.hostname
    if not host:
        raise BrowseError("URL has no host")
    try:
        port = parts.port or (443 if scheme == "https" else 80)
    except ValueError:
        raise BrowseError("URL has an invalid port")
    path = parts.path or "/"
    if parts.query:
        path += "?" + parts.query
    return scheme, host, port, path


def _network_up() -> bool:
    for h in PROBE_HOSTS:
        try:
            socket.getaddrinfo(h, 443, type=socket.SOCK_STREAM)
            return True
        except OSError:
            continue
    return False


def resolve_public(host: str, port: int, resolver=socket.getaddrinfo, network_up=None) -> str:
    """Every address the name resolves to must be public; returns one to connect to (IPv4 preferred)."""
    try:
        infos = resolver(host, port, type=socket.SOCK_STREAM)
    except socket.gaierror as e:
        if not (network_up or _network_up)():
            raise Offline("no internet: DNS lookups are failing")
        raise BrowseError(f"could not resolve host {host!r} ({e.strerror or e})")
    ips = []
    for info in infos:
        ip = info[4][0]
        if ip not in ips:
            ips.append(ip)
    if not ips:
        raise BrowseError(f"host {host!r} has no address")
    bad = [ip for ip in ips if not ip_allowed(ip)]
    if bad:
        raise Blocked("that host resolves to a private, local or reserved address; only public web pages can be opened")
    ips.sort(key=lambda ip: ":" in ip)
    return ips[0]


class _PinnedHTTP(http.client.HTTPConnection):
    def __init__(self, host, ip, port, timeout):
        super().__init__(host, port, timeout=timeout)
        self._ip = ip

    def connect(self):
        self.sock = socket.create_connection((self._ip, self.port), self.timeout)


class _PinnedHTTPS(http.client.HTTPSConnection):
    def __init__(self, host, ip, port, timeout):
        super().__init__(host, port, timeout=timeout, context=ssl.create_default_context())
        self._ip = ip

    def connect(self):
        sock = socket.create_connection((self._ip, self.port), self.timeout)
        self.sock = self._context.wrap_socket(sock, server_hostname=self.host)


def fetch(url: str, resolver=socket.getaddrinfo, opener=None, network_up=None):
    """GET with redirects, each hop re-checked. Returns dict(final_url, status, content_type, body, truncated)."""
    deadline = time.monotonic() + TOTAL_TIMEOUT_S
    current = url
    for _hop in range(MAX_REDIRECTS + 1):
        scheme, host, port, path = check_url(current)
        ip = resolve_public(host, port, resolver, network_up)
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise BrowseError("timed out")
        if opener is not None:
            resp, conn = opener(scheme, host, ip, port, path, min(8.0, remaining))
        else:
            cls = _PinnedHTTPS if scheme == "https" else _PinnedHTTP
            conn = cls(host, ip, port, min(8.0, remaining))
            try:
                conn.request(
                    "GET",
                    path,
                    headers={
                        "User-Agent": USER_AGENT,
                        "Accept": "text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.5",
                        "Accept-Encoding": "identity",
                        "Accept-Language": "en;q=0.9,*;q=0.5",
                    },
                )
                resp = conn.getresponse()
            except (socket.timeout, TimeoutError):
                conn.close()
                raise BrowseError("timed out connecting")
            except OSError as e:
                conn.close()
                if not (network_up or _network_up)():
                    raise Offline("no internet: the connection failed and DNS lookups are failing")
                raise BrowseError(f"connection failed ({e})")
        try:
            if resp.status in (301, 302, 303, 307, 308):
                loc = resp.getheader("Location")
                if not loc:
                    raise BrowseError(f"redirect ({resp.status}) without a Location")
                current = urljoin(current, loc)
                continue
            body = bytearray()
            truncated = False
            while len(body) < MAX_BYTES:
                if time.monotonic() > deadline:
                    truncated = True
                    break
                chunk = resp.read(min(65536, MAX_BYTES - len(body)))
                if not chunk:
                    break
                body.extend(chunk)
            else:
                truncated = bool(resp.read(1))
            return {
                "final_url": current,
                "status": resp.status,
                "content_type": (resp.getheader("Content-Type") or "").lower(),
                "body": bytes(body),
                "truncated": truncated,
            }
        finally:
            conn.close()
    raise BrowseError(f"more than {MAX_REDIRECTS} redirects")


def _decode(body: bytes, content_type: str) -> str:
    m = re.search(r"charset=([\w.-]+)", content_type)
    if not m:
        m2 = re.search(rb'<meta[^>]+charset=["\']?([\w.-]+)', body[:4096], re.I)
        enc = m2.group(1).decode("ascii", "ignore") if m2 else "utf-8"
    else:
        enc = m.group(1)
    try:
        return body.decode(enc, errors="replace")
    except LookupError:
        return body.decode("utf-8", errors="replace")


def _title_from_html(html: str) -> str:
    m = re.search(r"<title[^>]*>(.*?)</title>", html, re.I | re.S)
    return re.sub(r"\s+", " ", m.group(1)).strip()[:300] if m else ""


def extract(body: bytes, content_type: str, final_url: str):
    """Returns (title, markdown, extractor)."""
    text = _decode(body, content_type)
    if "pdf" in content_type or body[:5] == b"%PDF-":
        raise Unsupported("PDF files cannot be read yet")
    if "json" in content_type:
        return "", text, "raw-json"
    if content_type.startswith("text/plain") or content_type.startswith("text/markdown"):
        return "", text, "raw-text"
    if content_type and "html" not in content_type and "xml" not in content_type:
        raise Unsupported(f"cannot read {content_type.split(';')[0]} content")
    title = _title_from_html(text)
    md = None
    try:
        import trafilatura

        md = trafilatura.extract(
            text,
            url=final_url,
            output_format="markdown",
            include_links=True,
            include_tables=True,
            include_comments=False,
            favor_recall=True,
        )
        meta = trafilatura.extract_metadata(text)
        if meta is not None and getattr(meta, "title", None):
            title = meta.title
    except Exception:
        md = None
    if md and len(md) >= 200:
        return title, md, "trafilatura"
    try:
        from markdownify import markdownify
        from readability import Document

        doc = Document(text)
        title = title or doc.short_title()
        md2 = markdownify(doc.summary(html_partial=True), heading_style="ATX")
        md2 = re.sub(r"\n{3,}", "\n\n", md2).strip()
        if md2 and len(md2) > len(md or ""):
            return title, md2, "readability"
    except Exception:
        pass
    return title, md or "", "trafilatura"


def browse(url: str, resolver=socket.getaddrinfo, opener=None, network_up=None) -> dict:
    try:
        got = fetch(url, resolver=resolver, opener=opener, network_up=network_up)
        title, md, extractor = extract(got["body"], got["content_type"], got["final_url"])
        cut = len(md) > MAX_MARKDOWN_CHARS
        if cut:
            md = md[:MAX_MARKDOWN_CHARS] + f"\n\n...[truncated, {len(md) - MAX_MARKDOWN_CHARS} more characters]"
        return {
            "status": "ok",
            "url": url,
            "final_url": got["final_url"],
            "http_status": got["status"],
            "title": title,
            "markdown": md,
            "truncated": cut or got["truncated"],
            "extractor": extractor,
            "bytes": len(got["body"]),
        }
    except BrowseError as e:
        return {"status": e.status, "url": url, "message": str(e)}
    except Exception as e:  # never a 500 to the chat
        return {"status": "error", "url": url, "message": f"{type(e).__name__}: {e}"}


class Handler(BaseHTTPRequestHandler):
    server_version = "fraymus-browse/1.0"

    def _send(self, code, obj):
        data = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/health":
            return self._send(200, {"ok": True})
        self._send(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/fetch":
            return self._send(404, {"error": "not found"})
        try:
            n = int(self.headers.get("Content-Length", "0"))
            req = json.loads(self.rfile.read(min(n, 8192)) or b"{}")
        except Exception:
            return self._send(400, {"status": "error", "message": "body must be JSON"})
        self._send(200, browse(str(req.get("url", ""))))

    def log_message(self, fmt, *args):  # no URLs in logs
        pass


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", int(os.environ.get("PORT", 8080))), Handler).serve_forever()
