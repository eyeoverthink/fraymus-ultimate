"""Extract Phase 2 seed JSON from research App.tsx uploads."""
from __future__ import annotations

import ast
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EXTRACT = ROOT / "research" / "uploads-extract"
OUT = ROOT / "factory" / "data"


def write(name: str, obj) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / name
    path.write_text(json.dumps(obj, indent=2, ensure_ascii=False) + "\n", "utf8")
    print(f"wrote {path} ({path.stat().st_size} bytes)")


def seed_forge() -> None:
    src = (EXTRACT / "Fraymus_Component_Forge_Team__3_" / "App.tsx").read_text("utf8")
    domains = ast.literal_eval(re.search(r"const DOMAINS = (\[.*?\]);", src, re.S).group(1))
    pairs = re.findall(r'\["([^"]+)","([^"]+)"\]', src)
    comps = []
    for i, (name, desc) in enumerate(pairs[:100]):
        status = ("VERIFIED", "REGISTERED", "SPECIFIED")[i % 3]
        comps.append({
            "id": f"C{i + 1:03d}",
            "name": name,
            "domain": domains[i // 10],
            "domainIdx": i // 10,
            "desc": desc,
            "status": status,
        })
    write("forge_components.json", {"domains": domains, "components": comps})


def seed_personas() -> None:
    src = (EXTRACT / "Fraymus_Persona_Forge__2___1_" / "App.tsx").read_text("utf8")
    block = re.search(r"const canon: Persona\[\] = \[(.*?)\];", src, re.S).group(1)
    chunks = re.findall(r"\{name:.*?traits:\{[^}]+\}\}", block, re.S)
    personas = []
    for chunk in chunks:
        def field(key: str) -> str:
            m = re.search(rf'{key}:"((?:\\.|[^"\\])*)"', chunk)
            if not m:
                raise ValueError(f"missing {key} in persona chunk")
            return bytes(m.group(1), "utf8").decode("unicode_escape")

        traits_m = re.search(
            r"traits:\{rigor:(\d+),empathy:(\d+),chaos:(\d+),taste:(\d+),speed:(\d+),skepticism:(\d+)\}",
            chunk,
        )
        personas.append({
            "name": field("name"),
            "slug": field("slug"),
            "born": field("born"),
            "from": field("from"),
            "genius": field("genius"),
            "hook": field("hook"),
            "voice": field("voice"),
            "secret": field("secret"),
            "leak": field("leak"),
            "contradiction": field("contradiction"),
            "traits": {
                "rigor": int(traits_m.group(1)),
                "empathy": int(traits_m.group(2)),
                "chaos": int(traits_m.group(3)),
                "taste": int(traits_m.group(4)),
                "speed": int(traits_m.group(5)),
                "skepticism": int(traits_m.group(6)),
            },
            "canon": True,
        })
    write("personas.json", {"personas": personas})


def seed_hermes() -> None:
    src = (EXTRACT / "Verbal_Kit_Hermes_Modelfile" / "App.tsx").read_text("utf8")
    modelfile = re.search(r"const MODEFILE = `([\s\S]*?)`;", src).group(1)
    say_this = re.search(r"const SAY_THIS = `([\s\S]*?)`;", src).group(1)
    scripts = []
    for m in re.finditer(
        r"\{ id:'([^']+)', title:'([^']+)', who:'([^']+)', text:`([\s\S]*?)` \}",
        src,
    ):
        scripts.append({
            "id": m.group(1),
            "title": m.group(2),
            "who": m.group(3),
            "text": m.group(4),
        })
    write(
        "hermes_kit.json",
        {
            "modelfile": modelfile,
            "say_this": say_this,
            "scripts": scripts,
            "studio_agency_split": True,
        },
    )


if __name__ == "__main__":
    seed_forge()
    seed_personas()
    seed_hermes()
