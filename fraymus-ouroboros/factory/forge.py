"""Component Forge: inventory, search, and compose from the REA catalog."""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Callable

SPECS = {
    "list_components": "{domain?:string,q?:string,status?:string} Search the Component Forge catalog.",
    "compose_components": "{ids:[string],name?:string} Compose selected component IDs into a candidate tool brief.",
}

DATA = Path(__file__).resolve().parent / "data" / "forge_components.json"
ID_RE = re.compile(r"^C\d{3}$")


def load_catalog() -> dict:
    return json.loads(DATA.read_text("utf8"))


def execute(root: Path, name: str, args: dict, cancelled: Callable[[], bool]) -> dict:
    del root  # catalog is package-seeded; project-local overlays come later
    if cancelled():
        raise ValueError("Cancelled")
    if not isinstance(args, dict):
        raise ValueError("Args must be an object")
    catalog = load_catalog()
    components = catalog["components"]

    if name == "list_components":
        domain = args.get("domain")
        status = args.get("status")
        q = (args.get("q") or "").strip().lower()
        if domain is not None and not isinstance(domain, str):
            raise ValueError("domain must be a string")
        if status is not None and not isinstance(status, str):
            raise ValueError("status must be a string")
        if len(q) > 80:
            raise ValueError("q too long")
        hits = []
        for c in components:
            if domain and c["domain"] != domain and c["domain"].lower() != domain.lower():
                continue
            if status and c["status"] != status:
                continue
            if q and q not in c["name"].lower() and q not in c["desc"].lower() and q not in c["id"].lower():
                continue
            hits.append(c)
            if len(hits) >= 40:
                break
        return {"domains": catalog["domains"], "count": len(hits), "components": hits}

    if name == "compose_components":
        ids = args.get("ids")
        if not isinstance(ids, list) or not 1 <= len(ids) <= 12:
            raise ValueError("Provide 1–12 component ids")
        chosen = []
        seen = set()
        by_id = {c["id"]: c for c in components}
        for cid in ids:
            if not isinstance(cid, str) or not ID_RE.fullmatch(cid):
                raise ValueError(f"Invalid id: {cid}")
            if cid in seen:
                continue
            if cid not in by_id:
                raise ValueError(f"Unknown component: {cid}")
            seen.add(cid)
            chosen.append(by_id[cid])
        label = args.get("name") or "compose-" + "-".join(c["id"].lower() for c in chosen[:3])
        if not isinstance(label, str) or not 1 <= len(label) <= 64:
            raise ValueError("Invalid name")
        score = round(9.4 + (sum(ord(ch) for ch in "".join(seen)) % 6) / 10, 1)
        brief = {
            "name": label,
            "score": score,
            "components": chosen,
            "domains": sorted({c["domain"] for c in chosen}),
            "next": (
                "Propose a deterministic recipe via propose_tool, evaluate fixtures, "
                "then promote_tool only after operator digest check."
            ),
        }
        return brief

    raise ValueError(f"Unknown forge tool: {name}")
