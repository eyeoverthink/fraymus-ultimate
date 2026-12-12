"""browse_url service: SSRF guard, redirects, caps, offline. Run: python -m unittest discover -s tests"""
import os
import socket
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import app  # noqa: E402


def resolver_for(mapping):
    def resolve(host, port, type=0):
        if host not in mapping:
            raise socket.gaierror(socket.EAI_NONAME, "Name or service not known")
        return [(socket.AF_INET6 if ":" in ip else socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, port)) for ip in mapping[host]]

    return resolve


class FakeResp:
    def __init__(self, status, headers=None, body=b""):
        self.status = status
        self._h = {k.lower(): v for k, v in (headers or {}).items()}
        self._body = body

    def getheader(self, k, default=None):
        return self._h.get(k.lower(), default)

    def read(self, n=-1):
        if n < 0:
            n = len(self._body)
        out, self._body = self._body[:n], self._body[n:]
        return out


class FakeConn:
    def close(self):
        pass


def opener_for(routes, log):
    def opener(scheme, host, ip, port, path, timeout):
        log.append((scheme, host, ip, port, path))
        return routes[(host, path)], FakeConn()

    return opener


HTML = b"<html><head><title>Hello Page</title></head><body><article><h1>Hello</h1>" + b"<p>Real content sentence here. </p>" * 40 + b"</article></body></html>"


class IpPolicy(unittest.TestCase):
    def test_blocks_non_public(self):
        for ip in ["127.0.0.1", "10.0.0.5", "172.31.250.13", "192.168.250.10", "169.254.169.254", "100.100.100.100",
                   "0.0.0.0", "::1", "fe80::1", "fc00::1", "::ffff:127.0.0.1", "::ffff:10.1.2.3", "224.0.0.1",
                   "198.18.0.1", "64:ff9b::a00:1", "fd00:ec2::254", "not-an-ip"]:
            self.assertFalse(app.ip_allowed(ip), ip)

    def test_allows_public(self):
        for ip in ["93.184.215.14", "1.1.1.1", "2606:4700:4700::1111"]:
            self.assertTrue(app.ip_allowed(ip), ip)


class UrlChecks(unittest.TestCase):
    def test_schemes_and_credentials(self):
        for url in ["file:///etc/passwd", "ftp://example.com/", "gopher://x", "javascript:alert(1)", "http://user:pw@example.com/", "http://example.com@127.0.0.1/"]:
            with self.assertRaises(app.Blocked, msg=url):
                app.check_url(url)
        self.assertEqual(app.check_url("https://example.com/a?b=1"), ("https", "example.com", 443, "/a?b=1"))
        self.assertEqual(app.check_url("http://example.com:8080"), ("http", "example.com", 8080, "/"))


class Guard(unittest.TestCase):
    def test_private_dns_answer_is_blocked_even_if_one_record_is_public(self):
        r = app.browse("http://evil.test/", resolver=resolver_for({"evil.test": ["93.184.215.14", "127.0.0.1"]}), opener=lambda *a: self.fail("must not connect"))
        self.assertEqual(r["status"], "blocked")

    def test_docker_service_names_and_metadata_are_blocked(self):
        res = resolver_for({"nomad_mysql": ["172.31.250.5"], "metadata.google.internal": ["169.254.169.254"], "localhost": ["127.0.0.1", "::1"]})
        for url in ["http://nomad_mysql:3306/", "http://metadata.google.internal/computeMetadata/v1/", "http://localhost:8080/", "http://169.254.169.254/latest/meta-data/", "http://[::1]/"]:
            res2 = (lambda h, p, type=0: [(socket.AF_INET6 if ":" in h else socket.AF_INET, 1, 6, "", (h, p))]) if url.split("/")[2].startswith(("169.", "[")) else res
            r = app.browse(url, resolver=res2, opener=lambda *a: self.fail("must not connect"))
            self.assertEqual(r["status"], "blocked", url)

    def test_redirect_to_private_is_blocked_after_the_hop(self):
        log = []
        routes = {("good.test", "/"): FakeResp(302, {"Location": "http://inside.test/admin"})}
        r = app.browse("http://good.test/", resolver=resolver_for({"good.test": ["93.184.215.14"], "inside.test": ["10.0.0.7"]}), opener=opener_for(routes, log))
        self.assertEqual(r["status"], "blocked")
        self.assertEqual(len(log), 1, "the private hop was never connected to")

    def test_redirect_to_file_scheme_is_blocked(self):
        routes = {("good.test", "/"): FakeResp(301, {"Location": "file:///etc/passwd"})}
        r = app.browse("http://good.test/", resolver=resolver_for({"good.test": ["93.184.215.14"]}), opener=opener_for(routes, []))
        self.assertEqual(r["status"], "blocked")

    def test_connects_to_the_checked_address(self):
        log = []
        routes = {("good.test", "/p"): FakeResp(200, {"Content-Type": "text/plain"}, b"hi")}
        app.browse("https://good.test/p", resolver=resolver_for({"good.test": ["93.184.215.14"]}), opener=opener_for(routes, log))
        self.assertEqual(log[0][2], "93.184.215.14")

    def test_redirect_loop_is_capped(self):
        routes = {("loop.test", "/"): FakeResp(302, {"Location": "/"})}

        def opener(scheme, host, ip, port, path, timeout):
            return FakeResp(302, {"Location": "/"}), FakeConn()

        r = app.browse("http://loop.test/", resolver=resolver_for({"loop.test": ["93.184.215.14"]}), opener=opener)
        self.assertEqual(r["status"], "error")
        self.assertIn("redirects", r["message"])


class Content(unittest.TestCase):
    res = staticmethod(resolver_for({"good.test": ["93.184.215.14"]}))

    def test_follows_redirect_and_reports_final_url_and_title(self):
        routes = {("good.test", "/old"): FakeResp(301, {"Location": "https://good.test/new"}), ("good.test", "/new"): FakeResp(200, {"Content-Type": "text/html; charset=utf-8"}, HTML)}
        r = app.browse("http://good.test/old", resolver=self.res, opener=opener_for(routes, []))
        self.assertEqual(r["status"], "ok", r)
        self.assertEqual(r["final_url"], "https://good.test/new")
        self.assertIn(r["title"], ("Hello Page", "Hello"))
        self.assertIn("Real content sentence", r["markdown"])

    def test_byte_cap(self):
        old = app.MAX_BYTES
        app.MAX_BYTES = 1000
        try:
            routes = {("good.test", "/"): FakeResp(200, {"Content-Type": "text/plain"}, b"x" * 5000)}
            r = app.browse("http://good.test/", resolver=self.res, opener=opener_for(routes, []))
            self.assertEqual(r["bytes"], 1000)
            self.assertTrue(r["truncated"])
        finally:
            app.MAX_BYTES = old

    def test_markdown_cap(self):
        old = app.MAX_MARKDOWN_CHARS
        app.MAX_MARKDOWN_CHARS = 100
        try:
            routes = {("good.test", "/"): FakeResp(200, {"Content-Type": "text/plain"}, b"y" * 500)}
            r = app.browse("http://good.test/", resolver=self.res, opener=opener_for(routes, []))
            self.assertTrue(r["markdown"].startswith("y" * 100))
            self.assertIn("truncated", r["markdown"])
            self.assertTrue(r["truncated"])
        finally:
            app.MAX_MARKDOWN_CHARS = old

    def test_pdf_and_binary_unsupported(self):
        for ctype, body in [("application/pdf", b"%PDF-1.4"), ("image/png", b"\x89PNG")]:
            routes = {("good.test", "/"): FakeResp(200, {"Content-Type": ctype}, body)}
            r = app.browse("http://good.test/", resolver=self.res, opener=opener_for(routes, []))
            self.assertEqual(r["status"], "unsupported", ctype)


class OfflinePaths(unittest.TestCase):
    def test_dns_failing_everywhere_is_offline(self):
        r = app.browse("https://news.ycombinator.com/", resolver=resolver_for({}), network_up=lambda: False)
        self.assertEqual(r["status"], "offline")

    def test_unknown_host_with_network_up_is_an_error_not_offline(self):
        r = app.browse("https://no-such-host.invalid/", resolver=resolver_for({}), network_up=lambda: True)
        self.assertEqual(r["status"], "error")
        self.assertIn("resolve", r["message"])


if __name__ == "__main__":
    unittest.main()
