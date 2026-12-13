from pathlib import Path

import pytest

from factory import forge, hermes, persona, rsi


def test_list_and_compose_components():
    listed = forge.execute(Path("."), "list_components", {"domain": "Visual & Media"}, lambda: False)
    assert listed["count"] >= 1
    ids = [c["id"] for c in listed["components"][:3]]
    composed = forge.execute(Path("."), "compose_components", {"ids": ids, "name": "cinema-pack"}, lambda: False)
    assert composed["name"] == "cinema-pack"
    assert len(composed["components"]) == len(ids)


def test_persona_export_prompt_and_yaml():
    listed = persona.execute(Path("."), "list_personas", {}, lambda: False)
    assert listed["count"] >= 7
    slug = listed["personas"][0]["slug"]
    prompt = persona.execute(Path("."), "persona_export", {"slug": slug, "format": "prompt"}, lambda: False)
    assert listed["personas"][0]["name"] in prompt["text"]
    card = persona.execute(Path("."), "persona_export", {"slug": slug, "format": "yaml"}, lambda: False)
    assert "traits:" in card["text"]


def test_hermes_kit_and_verbal_brief():
    overview = hermes.execute(Path("."), "hermes_kit", {"section": "overview"}, lambda: False)
    assert overview["studio_agency_split"] is True
    assert "kickoff" in overview["script_ids"]
    script = hermes.execute(Path("."), "hermes_kit", {"section": "script", "id": "gate"}, lambda: False)
    assert "Promote" in script["text"]
    brief = hermes.execute(
        Path("."),
        "verbal_brief",
        {
            "what": "Wire Phase 2 factory tools",
            "who": "Claude profile",
            "output": "Working tools + tests",
            "done": "pytest green",
        },
        lambda: False,
    )
    assert brief["brief"].startswith("WHAT:")


def test_rsi_evolve_and_rollback(tmp_path: Path):
    state = rsi.execute(tmp_path, "rsi_state", {}, lambda: False)
    assert state["generation"] == 0
    evolved = rsi.execute(tmp_path, "rsi_evolve", {}, lambda: False)
    assert "trials" in evolved
    # Run a few cycles; gamma closed form usually wins
    for _ in range(3):
        evolved = rsi.execute(tmp_path, "rsi_evolve", {}, lambda: False)
    state = rsi.execute(tmp_path, "rsi_state", {}, lambda: False)
    if state["generation"] > 0:
        restored = rsi.execute(tmp_path, "rsi_rollback", {"generation": 0}, lambda: False)
        assert restored["status"] == "restored"
        assert restored["generation"] == 0
    else:
        with pytest.raises(ValueError):
            rsi.execute(tmp_path, "rsi_rollback", {"generation": 99}, lambda: False)
