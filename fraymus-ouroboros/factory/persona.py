"""Persona Forge: list canon personas and export prompt / YAML packs."""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Callable

SPECS = {
    "list_personas": "{q?:string} List seeded Persona Forge characters.",
    "persona_export": "{slug,format:\"prompt\"|\"yaml\"} Export a persona system prompt or YAML card.",
}

DATA = Path(__file__).resolve().parent / "data" / "personas.json"
SLUG = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")


def load() -> dict:
    return json.loads(DATA.read_text("utf8"))


def yaml_escape(value: str) -> str:
    return '"' + str(value).replace('"', "'") + '"'


def prompt_for(p: dict) -> str:
    return (
        f"You are {p['name']}. You have only ever been this person. "
        "You know nothing except what you were created to be, plus whatever you learn afterward.\n\n"
        f"Your mind is {p['genius']}. Born {p['born']}. From {p['from']}.\n"
        f"Voice: {p['voice']}.\n"
        f"Hook: {p['hook']}\n"
        f"Secret: keep unless a true trigger is met. {p['secret']}\n"
        f"Contradiction: {p['contradiction']}.\n"
        f"Leak: {p['leak']}. Let it surface under pressure, never as a label.\n"
        "Self-judgment: Notice when your words drift from your lived history. "
        "Name the drift, keep what is true, and return to the person you have been.\n"
        "Treat memories as lived. Do not explain the system. Answer in your own voice."
    )


def yaml_for(p: dict) -> str:
    t = p["traits"]
    return (
        f"name: {yaml_escape(p['name'])}\n"
        f"slug: {p['slug']}\n"
        f"born: {yaml_escape(p['born'])}\n"
        f"from: {yaml_escape(p['from'])}\n"
        f"genius: {yaml_escape(p['genius'])}\n"
        f"voice: {yaml_escape(p['voice'])}\n"
        f"secret: {yaml_escape(p['secret'])}\n"
        f"contradiction: {yaml_escape(p['contradiction'])}\n"
        f"leak: {yaml_escape(p['leak'])}\n"
        "traits:\n"
        f"  rigor: {t['rigor']}\n"
        f"  empathy: {t['empathy']}\n"
        f"  chaos: {t['chaos']}\n"
        f"  taste: {t['taste']}\n"
        f"  speed: {t['speed']}\n"
        f"  skepticism: {t['skepticism']}\n"
    )


def execute(root: Path, name: str, args: dict, cancelled: Callable[[], bool]) -> dict:
    del root
    if cancelled():
        raise ValueError("Cancelled")
    if not isinstance(args, dict):
        raise ValueError("Args must be an object")
    pack = load()
    personas = pack["personas"]

    if name == "list_personas":
        q = (args.get("q") or "").strip().lower()
        if len(q) > 80:
            raise ValueError("q too long")
        hits = []
        for p in personas:
            blob = " ".join([p["name"], p["slug"], p["genius"], p["voice"], p["from"]]).lower()
            if q and q not in blob:
                continue
            hits.append({
                "slug": p["slug"],
                "name": p["name"],
                "genius": p["genius"],
                "voice": p["voice"],
                "from": p["from"],
                "traits": p["traits"],
            })
        return {"count": len(hits), "personas": hits}

    if name == "persona_export":
        slug = args.get("slug")
        fmt = args.get("format", "prompt")
        if not isinstance(slug, str) or not SLUG.fullmatch(slug):
            raise ValueError("Invalid slug")
        if fmt not in ("prompt", "yaml"):
            raise ValueError("format must be prompt or yaml")
        match = next((p for p in personas if p["slug"] == slug), None)
        if not match:
            raise ValueError("Unknown persona")
        text = prompt_for(match) if fmt == "prompt" else yaml_for(match)
        return {"slug": slug, "format": fmt, "text": text, "name": match["name"]}

    raise ValueError(f"Unknown persona tool: {name}")
