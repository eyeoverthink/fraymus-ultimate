import json

import pytest

from spine import inference, routing


def test_receipt_quality_beats_first_call_speed(tmp_path, monkeypatch):
    monkeypatch.delenv("FRAYMUS_MODEL", raising=False)
    installed = {"fast": "a", "careful": "b"}
    monkeypatch.setattr(inference, "models", lambda: installed)
    monkeypatch.setattr(inference, "preferred", lambda: "fast")

    def action(model, prompt, catalog, history, memory):
        case, probe = next((k, v) for k, v in routing.PROBES.items() if v[0] == prompt)
        if not history:
            return dict(tool=probe[2], args=probe[3])
        assert json.loads(history[0]["result"]) == probe[4]
        reply = "32 kWh [ref-1]" if case == "research" and model == "fast" else probe[5]
        return dict(tool="finish", args={}, reply=reply)

    monkeypatch.setattr(inference, "action", action)
    rows = routing.benchmark(installed)
    assert len(rows) == 6 and all(r["valid"] for r in rows)
    assert not rows[0]["citationSupported"] and not rows[0]["verified"]
    for row in rows:
        row["seconds"] = 1 if row["model"] == "fast" else 5
    path = tmp_path / "ranking.json"
    path.write_text(json.dumps(rows))
    assert routing.choose("grok", path) == routing.choose("duet", path) == "careful"
    assert routing.choose("dot", path) == routing.choose("claude", path) == "fast"
    installed["careful"] = "changed"
    assert routing.choose("grok", path) == ""
    monkeypatch.setenv("FRAYMUS_MODEL", "fast")
    assert routing.choose("grok", path) == "fast"


def test_failed_calls_and_paid_rows_never_trigger_gateway(tmp_path, monkeypatch):
    monkeypatch.delenv("FRAYMUS_MODEL", raising=False)
    monkeypatch.setattr(inference, "models", lambda: {"local": "a", "other": "b"})
    calls = []

    def offline(model, *args):
        calls.append(model)
        raise OSError("offline")

    monkeypatch.setattr(inference, "action", offline)
    rows = routing.benchmark(["local"])
    assert calls == ["local"] * 3
    assert all(not r["valid"] and not r["verified"] for r in rows)
    path = tmp_path / "ranking.json"
    rows.append(dict(rows[1], model="other", digest="b", provider="gateway", valid=True, verified=True))
    path.write_text(json.dumps(rows))
    assert routing.choose("dot", path) == ""
    with pytest.raises(ValueError):
        routing.benchmark(["not-installed"])
