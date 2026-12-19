#!/usr/bin/env python3
"""Call Fraymus Ouroboros creators. One JSON object on stdin, one on stdout."""
import json
import re
import sys
from pathlib import Path

PROJECT_ID = re.compile(r"[A-Za-z0-9_-]{1,80}")


def cancelled():
    return False


def guard_path(root: Path, relative) -> None:
    """Refuse a path whose real destination leaves the workspace. Missing leaves stay under the real parent."""
    root_real = root.resolve()
    relative = Path(relative)
    if relative.is_absolute() or ".." in relative.parts:
        raise ValueError("Path escapes the creation workspace")
    lexical = root_real.joinpath(*relative.parts) if relative.parts else root_real
    try:
        lexical.relative_to(root_real)
    except ValueError:
        raise ValueError("Path escapes the creation workspace") from None
    current = lexical
    missing = []
    while True:
        try:
            current.lstat()
            break
        except FileNotFoundError:
            parent = current.parent
            if parent == current:
                break
            missing.append(current.name)
            current = parent
    try:
        real = current.resolve(strict=True)
    except OSError:
        raise ValueError("Path escapes the creation workspace") from None
    try:
        real.relative_to(root_real)
    except ValueError:
        raise ValueError("Path escapes the creation workspace") from None
    for part in reversed(missing):
        if part in {"", ".", ".."}:
            raise ValueError("Path escapes the creation workspace")
        real = real / part
    try:
        real.relative_to(root_real)
    except ValueError:
        raise ValueError("Path escapes the creation workspace") from None


def _contained_dir(path: Path) -> bool:
    """True when path is a directory whose real location was already accepted."""
    try:
        return path.is_dir()
    except OSError:
        return False


def guard_recipes(root: Path, name: str | None) -> None:
    guard_path(root, "REA")
    guard_path(root, Path("REA") / "components")
    guard_path(root, Path("REA") / "registry.json")
    components = root / "REA" / "components"
    names: list[str] = []
    if name and re.fullmatch(r"[a-z][a-z0-9_]{1,40}", name):
        names.append(name)
    if _contained_dir(components):
        for child in components.iterdir():
            if re.fullmatch(r"[a-z][a-z0-9_]{1,40}", child.name) and child.name not in names:
                names.append(child.name)
    for tool in names:
        guard_path(root, Path("REA") / "components" / tool)
        tool_dir = components / tool
        if not _contained_dir(tool_dir):
            continue
        for version in tool_dir.iterdir():
            if version.name in {".", ".."} or "/" in version.name or "\\" in version.name:
                continue
            guard_path(root, Path("REA") / "components" / tool / version.name)
            guard_path(root, Path("REA") / "components" / tool / version.name / "component.json")


def guard_creator(root: Path, args: dict) -> None:
    """Check every directory and file a delegated creator will open before it runs."""
    guard_path(root, "spine.db")
    guard_path(root, "tasks")
    tasks = root / "tasks"
    if _contained_dir(tasks):
        for child in tasks.iterdir():
            if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", child.name):
                guard_path(root, Path("tasks") / child.name)
    task = args.get("task")
    if isinstance(task, str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", task):
        guard_path(root, Path("tasks") / task)
        rel = args.get("path")
        if isinstance(rel, str) and rel and not Path(rel).is_absolute() and ".." not in Path(rel).parts:
            guard_path(root, Path("tasks") / task / rel)
        for leaf in ("index.html", "styles.css"):
            guard_path(root, Path("tasks") / task / leaf)
    name = args.get("name") if isinstance(args.get("name"), str) else None
    guard_recipes(root, name)
    project = args.get("project")
    if isinstance(project, str) and PROJECT_ID.fullmatch(project):
        guard_path(root, project)
        guard_path(root, Path(project) / "assets")
    else:
        guard_path(root, "assets")


def known_project(runtime, project: str) -> Path:
    from spine.runtime import project_for

    if not isinstance(project, str) or not PROJECT_ID.fullmatch(project):
        raise ValueError("Unknown project")
    with runtime.tx() as bus:
        project_for(bus.db, "creation-agent", project)
    folder = (runtime.data / project).resolve()
    try:
        folder.relative_to(runtime.data.resolve())
    except ValueError:
        raise ValueError("Unknown project") from None
    guard_path(runtime.data, Path(project) / "assets")
    (folder / "assets").mkdir(parents=True, exist_ok=True)
    return folder


def save_script(workspace: Path, args: dict) -> dict:
    from spine.runtime import Runtime, record
    from spine import tools

    guard_path(workspace, "spine.db")
    runtime = Runtime(workspace)
    project = args.get("project")
    if isinstance(project, str) and project:
        known_project(runtime, project)
    else:
        project = runtime.create("creation-agent", args.get("title") or "Creation script")
    source_id = None
    source = args.get("source")
    if isinstance(source, dict):
        saved = tools.execute(workspace / project, "save_source", source, "", cancelled)
        with runtime.tx() as bus:
            source_id = record(bus.db, project, "source", saved)
    lines = []
    for line in args["lines"]:
        sources = line.get("sources")
        if source_id and not sources:
            sources = [source_id]
        lines.append({"text": line["text"], "sources": sources})
    action = {"tool": "save_script", "args": {"lines": lines}, "id": "direct"}
    job = {"project": project, "model": "", "tool": "save_script"}
    result = runtime.invoke(project, job, action, cancelled)
    with runtime.tx() as bus:
        action["result"] = result
        Runtime.archive(bus.db, job, action)
        record_id = action.get("record")
    return {
        "project": project,
        "sourceId": source_id,
        "record": record_id,
        "path": str((workspace / project).resolve()),
        "script": result,
    }


def dispatch(op: str, workspace: Path, args: dict):
    guard_creator(workspace, args)
    if op == "verbal_brief":
        from factory.hermes import execute
        return execute(workspace, "verbal_brief", args, cancelled)
    if op == "persona_export":
        from factory.persona import execute
        return execute(workspace, "persona_export", args, cancelled)
    if op == "landing_page":
        from factory.coding import execute
        return execute(workspace, "landing_page", args, cancelled, repo=None)
    if op in {"write_file", "edit_file"}:
        from factory.coding import execute
        execute(workspace, "checkout", {"task": args["task"]}, cancelled, repo=None)
        return execute(workspace, op, args, cancelled, repo=None)
    if op in {"propose_tool", "use_tool"}:
        from factory.evolution import execute
        return execute(workspace, op, args, cancelled)
    if op == "render_video":
        from spine.runtime import Runtime
        from spine.tools import execute

        guard_path(workspace, "spine.db")
        runtime = Runtime(workspace)
        project = args.get("project")
        board = {key: value for key, value in args.items() if key != "project"}
        root = known_project(runtime, project) if isinstance(project, str) and project else workspace.resolve()
        rendered = execute(root, "render_video", board, "", cancelled)
        assets = str((root / "assets").resolve())
        if isinstance(rendered, dict):
            return {**rendered, "projectRoot": str(root), "assets": assets}
        return {"projectRoot": str(root), "assets": assets, "output": rendered}
    if op == "save_script":
        return save_script(workspace, args)
    raise ValueError(f"Unknown creator: {op}")


def main():
    payload = json.load(sys.stdin)
    workspace = Path(payload["workspace"]).expanduser()
    ouro = Path(payload["ouroboros"])
    sys.path.insert(0, str(ouro))
    workspace.mkdir(parents=True, exist_ok=True)
    workspace = workspace.resolve()
    try:
        result = dispatch(payload["op"], workspace, payload.get("args") or {})
        json.dump(
            {"ok": True, "created": True, "workspace": str(workspace), "result": result},
            sys.stdout,
            default=str,
        )
    except Exception as exc:
        json.dump(
            {
                "ok": False,
                "created": False,
                "workspace": str(workspace),
                "error": (str(exc) or type(exc).__name__)[:1200],
            },
            sys.stdout,
        )


if __name__ == "__main__":
    main()
