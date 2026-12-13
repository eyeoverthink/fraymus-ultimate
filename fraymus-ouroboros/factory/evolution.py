"""Bounded tool invention: declarative recipes only. Operator must promote."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import re
import time
from typing import Callable

SPECS = {
    "propose_tool": "{name,description,recipe,fixtures} Propose a versioned deterministic recipe.",
    "evaluate_tool": "{name,version} Run fixed fixtures against a candidate.",
    "promote_tool": "{name,version,digest} Install an evaluated candidate into the active registry.",
    "rollback_tool": "{name,version} Restore a previously promoted version.",
    "use_tool": "{name,input} Run a promoted tool on text or JSON input.",
    "list_tools": "{} List proposed, evaluated, and promoted tools.",
}

OPS = ("upper", "lower", "trim", "slug", "lines", "join", "prefix", "suffix", "replace", "take", "shot_prompts")
NAME = re.compile(r"^[a-z][a-z0-9_]{1,40}$")


def dump(obj) -> str:
    return json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def digest(obj) -> str:
    return hashlib.sha256(dump(obj).encode()).hexdigest()


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def rea(root: Path) -> Path:
    path = root / "REA"
    path.mkdir(parents=True, exist_ok=True)
    (path / "components").mkdir(exist_ok=True)
    reg = path / "registry.json"
    if not reg.exists():
        reg.write_text("{}", "utf8")
    return path


def load_registry(root: Path) -> dict:
    return json.loads((rea(root) / "registry.json").read_text("utf8"))


def save_registry(root: Path, data: dict):
    path = rea(root) / "registry.json"
    tmp = path.with_suffix(".tmp")
    tmp.write_text(dump(data), "utf8")
    tmp.replace(path)


def validate_recipe(recipe: list) -> list:
    require(isinstance(recipe, list) and 1 <= len(recipe) <= 12, "Recipe must have 1–12 steps")
    cleaned = []
    for step in recipe:
        require(isinstance(step, dict) and step.get("op") in OPS, "Unknown or invalid recipe step")
        op = step["op"]
        item = {"op": op}
        if op in {"prefix", "suffix"}:
            require(isinstance(step.get("text"), str) and len(step["text"]) <= 200, "Invalid text")
            item["text"] = step["text"]
        if op == "replace":
            require(isinstance(step.get("find"), str) and isinstance(step.get("with"), str), "replace needs find/with")
            require(len(step["find"]) <= 200 and len(step["with"]) <= 200, "replace strings too long")
            item["find"] = step["find"]
            item["with"] = step["with"]
        if op == "join":
            sep = step.get("sep", "\n")
            require(isinstance(sep, str) and len(sep) <= 20, "Invalid sep")
            item["sep"] = sep
        if op == "take":
            require(type(step.get("n")) is int and 1 <= step["n"] <= 100, "take needs n 1–100")
            item["n"] = step["n"]
        cleaned.append(item)
    return cleaned


def apply_recipe(recipe: list, value):
    cur = value
    for step in recipe:
        op = step["op"]
        if op == "upper":
            require(isinstance(cur, str), "upper expects string")
            cur = cur.upper()
        elif op == "lower":
            require(isinstance(cur, str), "lower expects string")
            cur = cur.lower()
        elif op == "trim":
            require(isinstance(cur, str), "trim expects string")
            cur = cur.strip()
        elif op == "slug":
            require(isinstance(cur, str), "slug expects string")
            cur = re.sub(r"[^a-z0-9]+", "-", cur.lower()).strip("-")
        elif op == "lines":
            require(isinstance(cur, str), "lines expects string")
            cur = [line for line in cur.splitlines() if line.strip()]
        elif op == "join":
            require(isinstance(cur, list) and all(isinstance(x, str) for x in cur), "join expects string list")
            cur = step.get("sep", "\n").join(cur)
        elif op == "prefix":
            require(isinstance(cur, str), "prefix expects string")
            cur = step["text"] + cur
        elif op == "suffix":
            require(isinstance(cur, str), "suffix expects string")
            cur = cur + step["text"]
        elif op == "replace":
            require(isinstance(cur, str), "replace expects string")
            cur = cur.replace(step["find"], step["with"])
        elif op == "take":
            require(isinstance(cur, list), "take expects list")
            cur = cur[: step["n"]]
        elif op == "shot_prompts":
            require(isinstance(cur, dict) and isinstance(cur.get("shots"), list), "shot_prompts expects board")
            cur = [s.get("prompt", "") for s in cur["shots"] if isinstance(s, dict)]
    return cur


def component_dir(root: Path, name: str, version: str) -> Path:
    return rea(root) / "components" / name / version


def execute(root: Path, name: str, args: dict, cancelled: Callable[[], bool]) -> dict:
    require(isinstance(args, dict), "Args must be an object")
    require(not cancelled(), "Cancelled")
    registry = load_registry(root)

    if name == "list_tools":
        return {"tools": registry}

    if name == "propose_tool":
        tool = args.get("name")
        require(isinstance(tool, str) and NAME.fullmatch(tool), "Invalid tool name")
        description = args.get("description")
        require(isinstance(description, str) and 0 < len(description) <= 400, "Invalid description")
        recipe = validate_recipe(args.get("recipe"))
        fixtures = args.get("fixtures")
        require(isinstance(fixtures, list) and 1 <= len(fixtures) <= 8, "Provide 1–8 fixtures")
        clean_fixtures = []
        for fx in fixtures:
            require(isinstance(fx, dict) and "input" in fx and "expect" in fx, "Fixture needs input/expect")
            clean_fixtures.append({"input": fx["input"], "expect": fx["expect"]})
        versions = registry.setdefault(tool, {"active": None, "versions": {}})
        version = f"1.0.{len(versions['versions'])}"
        manifest = {
            "name": tool,
            "version": version,
            "description": description,
            "recipe": recipe,
            "fixtures": clean_fixtures,
            "created": int(time.time()),
            "status": "proposed",
        }
        manifest["digest"] = digest({k: manifest[k] for k in ("name", "version", "description", "recipe", "fixtures")})
        folder = component_dir(root, tool, version)
        require(not folder.exists(), "Version folder exists")
        folder.mkdir(parents=True)
        (folder / "component.json").write_text(dump(manifest), "utf8")
        versions["versions"][version] = {
            "digest": manifest["digest"],
            "status": "proposed",
            "description": description,
        }
        save_registry(root, registry)
        return {"name": tool, "version": version, "digest": manifest["digest"], "status": "proposed"}

    if name == "evaluate_tool":
        tool, version = args.get("name"), args.get("version")
        require(isinstance(tool, str) and isinstance(version, str), "name and version required")
        folder = component_dir(root, tool, version)
        require(folder.exists(), "Candidate not found")
        manifest = json.loads((folder / "component.json").read_text("utf8"))
        results = []
        passed = 0
        for fx in manifest["fixtures"]:
            require(not cancelled(), "Cancelled")
            try:
                got = apply_recipe(manifest["recipe"], fx["input"])
                ok = got == fx["expect"]
            except Exception as exc:
                got, ok = str(exc), False
            results.append({"ok": ok, "got": got, "expect": fx["expect"]})
            passed += int(ok)
        status = "evaluated" if passed == len(results) else "failed"
        evidence = {"passed": passed, "failed": len(results) - passed, "results": results, "digest": manifest["digest"]}
        (folder / "evidence.json").write_text(dump(evidence), "utf8")
        registry[tool]["versions"][version]["status"] = status
        save_registry(root, registry)
        return {"name": tool, "version": version, "status": status, **evidence}

    if name == "promote_tool":
        tool, version, want = args.get("name"), args.get("version"), args.get("digest")
        require(isinstance(tool, str) and isinstance(version, str) and isinstance(want, str), "name/version/digest required")
        meta = registry.get(tool, {}).get("versions", {}).get(version)
        require(meta and meta["status"] == "evaluated" and meta["digest"] == want,
                "Promote only an evaluated candidate with the exact digest shown to the operator")
        registry[tool]["active"] = version
        meta["status"] = "promoted"
        save_registry(root, registry)
        return {"name": tool, "version": version, "digest": want, "status": "promoted"}

    if name == "rollback_tool":
        tool, version = args.get("name"), args.get("version")
        require(isinstance(tool, str) and isinstance(version, str), "name and version required")
        meta = registry.get(tool, {}).get("versions", {}).get(version)
        require(meta and meta["status"] in {"promoted", "evaluated"}, "Unknown rollback target")
        # Prefer previously promoted versions only
        require(meta["status"] == "promoted" or registry[tool].get("active") == version,
                "Rollback target must be a promoted version")
        registry[tool]["active"] = version
        save_registry(root, registry)
        return {"name": tool, "version": version, "status": "active"}

    if name == "use_tool":
        tool = args.get("name")
        require(isinstance(tool, str) and tool in registry and registry[tool].get("active"),
                "No promoted tool with that name")
        version = registry[tool]["active"]
        manifest = json.loads((component_dir(root, tool, version) / "component.json").read_text("utf8"))
        require(not cancelled(), "Cancelled")
        return {
            "name": tool,
            "version": version,
            "digest": manifest["digest"],
            "output": apply_recipe(manifest["recipe"], args.get("input")),
        }

    raise ValueError(f"Unknown evolution tool: {name}")
