#!/usr/bin/env python3
"""Headless Chromium check: shot.py URL OUT.png [--width 1280 --height 800] [--full]
Prints JSON {title, status, console_errors, page_errors, png_bytes}; exit 1 if the page errored or the PNG is empty."""
import argparse, json, sys
from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser()
ap.add_argument("url"); ap.add_argument("out")
ap.add_argument("--width", type=int, default=1280); ap.add_argument("--height", type=int, default=800)
ap.add_argument("--full", action="store_true"); ap.add_argument("--timeout", type=int, default=30000)
a = ap.parse_args()
errors, perrs = [], []
with sync_playwright() as p:
    b = p.chromium.launch(args=["--disable-dev-shm-usage", "--disable-gpu"])
    pg = b.new_page(viewport={"width": a.width, "height": a.height})
    pg.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    pg.on("pageerror", lambda e: perrs.append(str(e)))
    resp = pg.goto(a.url, wait_until="networkidle", timeout=a.timeout)
    pg.screenshot(path=a.out, full_page=a.full)
    title = pg.title()
    b.close()
png = open(a.out, "rb").read()
valid = png[:8] == b"\x89PNG\r\n\x1a\n" and len(png) > 1000
print(json.dumps({"title": title, "status": resp.status if resp else None, "console_errors": errors,
                  "page_errors": perrs, "png_bytes": len(png), "png_valid": valid}))
sys.exit(0 if valid and not perrs else 1)
