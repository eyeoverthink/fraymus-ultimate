#!/usr/bin/env python3
"""Run shot.py after blocking loopback, private-network, and metadata targets.

Chromium is patched before shot.py launches it, so the document, redirects,
and subresources all pass the same check. CREATION_AGENT_ALLOW_LOCAL_PAGES=1
is the operator opt-in for trusted local pages. File URLs still have to land
inside CREATION_WORKSPACE_REAL.
"""
from __future__ import annotations

import ipaddress
import os
import runpy
import socket
import sys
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


def private_ip(text: str) -> bool:
    try:
        ip = ipaddress.ip_address(text.split("%", 1)[0])
    except ValueError:
        return False
    mapped = getattr(ip, "ipv4_mapped", None)
    if mapped is not None:
        ip = mapped
    return bool(
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def host_blocked(host: str) -> bool:
    name = host.strip("[]").rstrip(".").lower()
    if name in METADATA or name.endswith(".localhost") or name.endswith(".local") or name.endswith(".internal"):
        return True
    if private_ip(name):
        return True
    try:
        infos = socket.getaddrinfo(name, None)
    except socket.gaierror:
        return True
    return any(private_ip(info[4][0]) for info in infos)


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
    return not host_blocked(parsed.hostname)


def install() -> None:
    import playwright.sync_api as api

    original = api.sync_playwright

    def sync_playwright():
        manager = original()

        class Guarded:
            def __enter__(self):
                playwright = manager.__enter__()
                launch = playwright.chromium.launch

                def guarded_launch(*args, **kwargs):
                    browser = launch(*args, **kwargs)
                    new_page = browser.new_page

                    def guarded_page(*page_args, **page_kwargs):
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
    install()
    shot = sys.argv[1]
    sys.argv = sys.argv[1:]
    runpy.run_path(shot, run_name="__main__")


if __name__ == "__main__":
    main()
