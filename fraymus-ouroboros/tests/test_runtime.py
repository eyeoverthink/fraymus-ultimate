import http.client
import json
import sqlite3
import threading
import time
import pytest

from server import make_server
from spine import inference, tools
from spine.runtime import Runtime, fetch, save, records


@pytest.fixture(autouse=True)
def stub_adapters(monkeypatch):
    # Exercise the coordinator independently of installed optional adapters.
    monkeypatch.setattr(tools, "catalog", lambda: dict.fromkeys(
        tools.READ | tools.WRITE | tools.ALWAYS_ASK | {"consult", "use_tool"}, "test tool"))


@pytest.fixture
def rt(tmp_path, monkeypatch):
    monkeypatch.setattr(inference, "models", lambda: {"fake": "mock-model-digest"})
    monkeypatch.setattr(inference, "preferred", lambda: "fake")
    runtime = Runtime(tmp_path)
    runtime.pid = runtime.create("alice", "Acceptance", 50)
    yield runtime
    runtime.pool.shutdown()


def wait(rt, jid, status=None):
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        with rt.tx() as bus:
            job = fetch(bus.db, rt.pid, jid)
        if job["status"] not in ("running", "queued"):
            if status:
                assert job["status"] == status, job
            return job
        time.sleep(.02)
    raise TimeoutError(jid)


def start(rt, tool="landing_page", **kwargs):
    return rt.submit("alice", dict(project=rt.pid, tool=tool, **kwargs))


def test_operator_binding_denial_expiry(rt, monkeypatch):
    calls = []
    monkeypatch.setattr(rt, "invoke", lambda *args: calls.append(args))
    jid = start(rt)
    step = wait(rt, jid, "approval")["steps"][0]["id"]
    with pytest.raises(ValueError):
        rt.decide("eve", rt.pid, jid, step, True)
    with pytest.raises(ValueError):
        rt.decide("alice", rt.pid, jid, "another", True)
    rt.decide("alice", rt.pid, jid, step, False)
    with pytest.raises(ValueError):
        rt.decide("alice", rt.pid, jid, step, True)
    wait(rt, jid, "denied")
    monkeypatch.setattr("spine.runtime.APPROVAL_TTL", -1)
    second = start(rt)
    step = wait(rt, second, "approval")["steps"][0]["id"]
    rt.decide("alice", rt.pid, second, step, True)
    wait(rt, second, "expired")
    assert not calls


def test_policy_executable_not_just_prompt(rt, monkeypatch):
    monkeypatch.setenv("FRAYMUS_WEB", "1")
    for name, mode, profile, expected in [
        ("checkout", "plan", "duet", "denied"), ("read_file", "ask", "duet", "approval"),
        ("read_file", "full", "dot", "denied"), ("promote_tool", "full", "duet", "approval"),
        ("research", "full", "duet", "approval"), ("unknown", "full", "duet", "denied"),
        ("render_video", "full", "claude", "denied"), ("rollback_tool", "full", "duet", "approval")]:
        jid = start(rt, name, mode=mode, profile=profile)
        wait(rt, jid, expected)
        rt.cancel("alice", rt.pid, jid)


def test_chat_recovers_and_rechecks_policy(rt, monkeypatch):
    actions = iter([{"tool": "save_source", "args": {}},
                    {"tool": "save_source", "args": dict(text="fact", title="Citation", url="local:brief")},
                    {"tool": "finish", "reply": "Captured."}])
    monkeypatch.setattr(inference, "action", lambda *a: next(actions))
    jid = start(rt, "", text="Save the brief")
    for index in (0, 1):
        job = wait(rt, jid, "approval")
        rt.decide("alice", rt.pid, jid, job["steps"][index]["id"], True)
    job = wait(rt, jid, "done")
    assert [a["status"] for a in job["steps"]] == ["failed", "done"]
    assert rt.state("alice")["sources"][0]["text"] == "fact"


def test_idempotency_budget_and_manifest(rt, monkeypatch):
    calls = []
    monkeypatch.setattr(rt, "invoke", lambda *args: calls.append(1) or {"sha256": "example"})
    rt.pid = rt.create("alice", "Limited", 1)
    jid = start(rt, "render_video", key="export1", mode="full")
    assert start(rt, "render_video", key="export1", mode="full") == jid
    wait(rt, jid, "done")
    with pytest.raises(ValueError):
        start(rt, "render_video", key="export1", mode="full", args={"changed": True})
    wait(rt, start(rt, "render_video", mode="full"), "failed")
    assert calls == [1]
    with rt.tx() as bus:
        assert len(records(bus.db, rt.pid, "version")) == 1
        assert bus.verify_audit()["ok"]
        with pytest.raises(sqlite3.IntegrityError):
            bus.db.execute("UPDATE records SET body='{}'")


def test_no_replay_of_interrupted_action(rt, monkeypatch):
    monkeypatch.setattr(rt, "schedule", lambda *a: None)
    jid = start(rt, "write_file", mode="full")
    with rt.tx() as bus:
        job = fetch(bus.db, rt.pid, jid)
        job.update(status="running", steps=[dict(tool="write_file", status="running")])
        save(bus, job, "claimed")
    rt.recover()
    wait(rt, jid, "review")


def test_stop_after_model_started(rt, monkeypatch):
    entered, release = threading.Event(), threading.Event()
    def model(*args):
        entered.set()
        release.wait(3)
        return dict(tool="save_source", args=dict(title="A", text="B", url="local"))
    monkeypatch.setattr(inference, "action", model)
    jid = start(rt, "", text="Make a note", mode="full")
    assert entered.wait(3)
    rt.cancel("alice", rt.pid, jid)
    release.set()
    rt.pool.shutdown()
    assert not wait(rt, jid, "cancelled")["steps"]


def test_browser_session_and_csrf(tmp_path, monkeypatch):
    monkeypatch.setattr(inference, "models", lambda: {})
    with make_server(tmp_path, 0) as srv:
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        def request(path, headers=None, data=None):
            conn = http.client.HTTPConnection(srv.host)
            conn.request("POST" if data else "GET", path, json.dumps(data) if data else None, headers or {})
            res = conn.getresponse()
            body = res.read()
            conn.close()
            return res, json.loads(body) if body else {}
        assert request("/api/state")[0].status == 403
        path = "/open?key=" + srv.launch
        res, _ = request(path)
        assert res.status == 303 and request(path)[0].status == 403
        headers = {"Cookie": res.getheader("Set-Cookie").split(";")[0], "Content-Type": "application/json"}
        _, state = request("/api/state", headers)
        assert request("/api/projects", headers, {"title": "test"})[0].status == 403
        headers["X-CSRF"] = state["csrf"]
        assert request("/api/projects", headers, {"title": "test"})[0].status == 200
        headers["Origin"] = "https://another.example"
        assert request("/api/projects", headers, {"title": "test"})[0].status == 403
        srv.shutdown()
        srv.runtime.pool.shutdown()
