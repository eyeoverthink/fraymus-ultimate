"""Agent home shell: local spaces and sessions, served with the Duet page."""
import http.client
import json
import shutil
import subprocess
import threading
from pathlib import Path

import pytest

from server import make_server

ROOT = Path(__file__).resolve().parents[1]
MARKS = (
    'data-shell-card',
    'data-app-left-column',
    'data-app-page-column',
    'data-right-sidebar',
    'id="agent-home"',
    'id="session-list"',
    'id="needs-you"',
    'data-space="factory"',
    'data-tab="factory"',
    'id="render"',
    'id="composer"',
    'src="/home.js"',
)


def test_home_page_keeps_the_workspace_controls():
    html = (ROOT / "apps" / "index.html").read_text(encoding="utf-8")
    for mark in MARKS:
        assert mark in html


def test_home_script_places_sessions_in_a_space():
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed")
    script = r"""
const home = require("./apps/home.js");
const places = home.assignPlaces({}, [{id:"a"},{id:"b"}], null);
if (places.a !== "studio" || places.b !== "studio") process.exit(1);
const next = home.assignPlaces(places, [{id:"a"},{id:"c"}], "factory");
if (next.a !== "studio" || next.c !== "factory") process.exit(1);
const sessions = home.sessionsIn(next, [{id:"a", title:"A"}, {id:"c", title:"C"}], "factory");
if (sessions.length !== 1 || sessions[0].id !== "c") process.exit(1);
const needs = home.needsYou([
  {id:"j", status:"approval", profile:"dot", mode:"ask", text:"Render", steps:[{tool:"render_video"}]},
  {id:"k", status:"done", steps:[]},
]);
if (needs.length !== 1 || needs[0].tool !== "render_video" || needs[0].profile !== "dot") process.exit(1);
"""
    subprocess.run([node, "-e", script], cwd=ROOT, check=True)


def test_home_script_is_served_on_the_local_session(tmp_path, monkeypatch):
    from spine import inference
    monkeypatch.setattr(inference, "models", lambda: {})
    with make_server(tmp_path, 0) as srv:
        threading.Thread(target=srv.serve_forever, daemon=True).start()

        def request(path, headers=None):
            conn = http.client.HTTPConnection(srv.host)
            conn.request("GET", path, headers=headers or {})
            res = conn.getresponse()
            body = res.read()
            conn.close()
            return res, body

        opened, _ = request("/open?key=" + srv.launch)
        cookie = opened.getheader("Set-Cookie").split(";")[0]
        page, html = request("/duet", {"Cookie": cookie})
        script, source = request("/home.js", {"Cookie": cookie})
        assert page.status == 200 and b"data-shell-card" in html
        assert script.status == 200 and b"assignPlaces" in source
        assert b"text/javascript" in script.getheader("Content-Type").encode()
        state_res, raw = request("/api/state", {"Cookie": cookie})
        assert state_res.status == 200
        assert "projects" in json.loads(raw)
        srv.shutdown()
        srv.runtime.pool.shutdown()
