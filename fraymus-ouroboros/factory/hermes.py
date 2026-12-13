"""Hermes verbal kit: Modelfile + WHAT/WHO/OUTPUT/DONE/CONSTRAINT scripts."""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Callable

SPECS = {
    "hermes_kit": "{section?:\"overview\"|\"modelfile\"|\"scripts\"|\"script\",id?:string} "
                  "Read the Studio/Agency verbal kit and Hermes Modelfile.",
    "verbal_brief": "{what,who,output,done,constraint?:string} Format a gated verbal brief.",
}

DATA = Path(__file__).resolve().parent / "data" / "hermes_kit.json"
SECTION = {"overview", "modelfile", "scripts", "script"}


def load() -> dict:
    return json.loads(DATA.read_text("utf8"))


def execute(root: Path, name: str, args: dict, cancelled: Callable[[], bool]) -> dict:
    del root
    if cancelled():
        raise ValueError("Cancelled")
    if not isinstance(args, dict):
        raise ValueError("Args must be an object")
    kit = load()

    if name == "hermes_kit":
        section = args.get("section", "overview")
        if section not in SECTION:
            raise ValueError("Unknown section")
        if section == "overview":
            return {
                "studio_agency_split": kit["studio_agency_split"],
                "say_this": kit["say_this"],
                "script_ids": [s["id"] for s in kit["scripts"]],
                "note": "Studio creates; Agency orchestrates; human Promote + green tests required.",
            }
        if section == "modelfile":
            return {"modelfile": kit["modelfile"]}
        if section == "scripts":
            return {"scripts": [{"id": s["id"], "title": s["title"], "who": s["who"]} for s in kit["scripts"]]}
        sid = args.get("id")
        if not isinstance(sid, str) or not re.fullmatch(r"[a-z0-9_-]{1,32}", sid):
            raise ValueError("script id required")
        match = next((s for s in kit["scripts"] if s["id"] == sid), None)
        if not match:
            raise ValueError("Unknown script id")
        return match

    if name == "verbal_brief":
        fields = {}
        for key, limit in (("what", 400), ("who", 200), ("output", 400), ("done", 400)):
            value = args.get(key)
            if not isinstance(value, str) or not value.strip() or len(value) > limit:
                raise ValueError(f"{key} required (max {limit})")
            fields[key] = value.strip()
        constraint = args.get("constraint", "free only, no stubs, receipts on every asset")
        if not isinstance(constraint, str) or not constraint.strip() or len(constraint) > 400:
            raise ValueError("Invalid constraint")
        fields["constraint"] = constraint.strip()
        text = (
            f"WHAT: {fields['what']}\n"
            f"WHO: {fields['who']}\n"
            f"OUTPUT: {fields['output']}\n"
            f"DONE: {fields['done']}\n"
            f"CONSTRAINT: {fields['constraint']}"
        )
        return {"brief": text, **fields}

    raise ValueError(f"Unknown hermes tool: {name}")
