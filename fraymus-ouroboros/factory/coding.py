"""Isolated Git checkouts for software tasks. No remote push; no shared working tree."""
from __future__ import annotations

from html import escape
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from typing import Callable

TASK = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$")
SAFE_PATH = re.compile(r"^(?!/)(?!.*(?:^|/)\.\.(?:/|$))[A-Za-z0-9._/-]+$")

SPECS = {
    "checkout": "{task} Create or reopen an isolated task checkout.",
    "list_files": "{task,path?} List files under a task path.",
    "read_file": "{task,path} Read a UTF-8 text file from a task checkout.",
    "write_file": "{task,path,content} Write a new UTF-8 file (no overwrite).",
    "edit_file": "{task,path,content} Replace an existing UTF-8 file.",
    "diff": "{task} Show the isolated checkout diff against its task base.",
    "test": "{task} Run offline syntax/link checks for the task checkout.",
    "landing_page": "{task,title,body} Scaffold a landing page, then run offline tests.",
}


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def git(cwd: Path, *args, input_text=None):
    env = {
        "PATH": os.environ.get("PATH", ""),
        "GIT_CONFIG_NOSYSTEM": "1",
        "GIT_TERMINAL_PROMPT": "0",
        "GIT_OPTIONAL_LOCKS": "0",
        "GIT_CONFIG_GLOBAL": os.devnull,
    }
    proc = subprocess.run(
        ["git", "-c", "safe.directory=*", "-c", "core.hooksPath=/dev/null",
         "-c", "user.name=Fraymus Duet", "-c", "user.email=duet@local",
         "-c", "protocol.file.allow=always", *args],
        cwd=cwd, env=env, input=input_text, capture_output=True, text=True, encoding="utf8", errors="replace", timeout=60,
    )
    require(proc.returncode == 0, (proc.stderr or proc.stdout or "git failed")[-600:])
    return proc.stdout


def task_name(args) -> str:
    name = args.get("task", "main")
    require(isinstance(name, str) and TASK.fullmatch(name), "Invalid task id")
    return name


def resolve_task(root: Path, name: str) -> Path:
    folder = (root / "tasks" / name).resolve()
    require(folder.parent == (root / "tasks").resolve() or (root / "tasks").resolve() in folder.parents,
            "Task path escape blocked")
    return folder


def ensure_checkout(root: Path, name: str, repo: Path | None, cancelled: Callable[[], bool]) -> Path:
    require(not cancelled(), "Cancelled")
    tasks = root / "tasks"
    tasks.mkdir(exist_ok=True)
    folder = resolve_task(root, name)
    if folder.exists():
        require((folder / ".git").exists(), "Task folder is not a git checkout")
        return folder
    tmp = Path(tempfile.mkdtemp(prefix="fraymus-co-", dir=str(tasks)))
    try:
        src = tmp / "src"
        if repo:
            require((repo / ".git").exists(), "Local source checkout unavailable")
            # Local clone without remotes / hooks / shared worktree.
            git(tmp, "clone", "--no-local", "--single-branch", str(repo), str(src))
            git(src, "remote", "remove", "origin")
        else:
            src.mkdir()
            git(src, "init")
            (src / "README.md").write_text(f"# Task {name}\n", "utf8")
            git(src, "add", "README.md")
            git(src, "commit", "-m", "seed")
        head = git(src, "rev-parse", "HEAD").strip()
        (src / ".git" / "fraymus-base").write_text(head, "utf8")
        os.replace(src, folder)
        return folder
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def safe_file(folder: Path, rel: str) -> Path:
    require(isinstance(rel, str) and SAFE_PATH.fullmatch(rel) and not rel.endswith("/"), "Invalid path")
    target = (folder / rel).resolve()
    require(folder.resolve() in target.parents or target == folder.resolve(), "Path escape blocked")
    require(".git" not in target.parts and ".fraymus-base" not in target.parts, "Protected path")
    if target.exists():
        require(target.is_file() and not target.is_symlink(), "Refusing symlink or non-file")
    return target


def list_files(folder: Path, rel: str = ".") -> list[str]:
    base = folder if rel in (".", "") else safe_file(folder, rel).parent if SAFE_PATH.fullmatch(rel) else folder
    if rel not in (".", ""):
        require(SAFE_PATH.fullmatch(rel.rstrip("/")), "Invalid path")
        base = (folder / rel).resolve()
        require(folder.resolve() in base.parents or base == folder.resolve(), "Path escape blocked")
        require(base.is_dir(), "Not a directory")
    out = []
    for path in sorted(base.rglob("*")):
        if not path.is_file() or ".git" in path.parts or path.name.startswith(".fraymus"):
            continue
        if path.is_symlink():
            continue
        out.append(path.relative_to(folder).as_posix())
        if len(out) >= 500:
            break
    return out


def offline_test(folder: Path) -> dict:
    checks = []
    ok = True
    for path in folder.rglob("*"):
        if not path.is_file() or path.is_symlink() or ".git" in path.parts:
            continue
        rel = path.relative_to(folder).as_posix()
        if path.suffix.lower() == ".py":
            src = path.read_text("utf8", errors="replace")
            try:
                compile(src, rel, "exec")
                checks.append({"file": rel, "ok": True, "check": "py_compile"})
            except SyntaxError as exc:
                ok = False
                checks.append({"file": rel, "ok": False, "check": "py_compile", "error": str(exc)})
        if path.suffix.lower() in {".html", ".htm"}:
            text = path.read_text("utf8", errors="replace")
            if "<script" in text.lower() and "src=" not in text.lower().split("<script", 1)[-1][:80]:
                # allow external script tags with src; flag inline for review note only
                checks.append({"file": rel, "ok": True, "check": "html_present"})
            else:
                checks.append({"file": rel, "ok": True, "check": "html_present"})
            # broken local relative links
            for match in re.findall(r'(?:href|src)=["\']([^"\']+)["\']', text, flags=re.I):
                if match.startswith(("http:", "https:", "data:", "mailto:", "#")):
                    continue
                target = (path.parent / match).resolve()
                if folder.resolve() not in target.parents and target != folder.resolve():
                    continue
                if not target.exists():
                    ok = False
                    checks.append({"file": rel, "ok": False, "check": "local_link", "error": match})
    return {"ok": ok, "checks": checks[:200]}


def commit_files(folder, message, *paths):
    git(folder, "add", "--", *paths)
    if git(folder, "diff", "--cached", "--name-only", "--", *paths).strip():
        git(folder, "commit", "-m", message, "--", *paths)
    return git(folder, "rev-parse", "HEAD").strip()


def landing_page(folder: Path, title: str, body: str) -> dict:
    require(isinstance(title, str) and 0 < len(title.strip()) <= 120, "Invalid title")
    require(isinstance(body, str) and 0 < len(body.strip()) <= 4000, "Invalid body")
    title, body = escape(title), escape(body)
    html = f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8"/>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <title>{title.strip()}</title>
  <link rel="stylesheet" href="styles.css"/>
</head>
<body>
  <main>
    <p class="brand">Fraymus</p>
    <h1>{title.strip()}</h1>
    <p id="brief" class="lede">{body.strip()}</p>
    <p><a class="cta" href="#brief">Open the brief</a></p>
  </main>
</body>
</html>
"""
    css = """:root{--ink:#12151a;--paper:#efe8dc;--accent:#6f8f5c;}
*{box-sizing:border-box}body{margin:0;font:18px/1.5 Georgia,serif;background:
radial-gradient(1200px 600px at 10% -10%,#2a3340,transparent),linear-gradient(160deg,#1a1f27,#0e1116);color:var(--paper);min-height:100vh}
main{max-width:40rem;margin:0 auto;padding:18vh 1.5rem}
.brand{letter-spacing:.18em;text-transform:uppercase;font:12px/1 ui-sans-serif,system-ui;opacity:.7}
h1{font:clamp(2.4rem,6vw,4rem)/1.05 "Palatino Linotype",Palatino,serif;margin:.4rem 0 1rem}
.lede{opacity:.9;max-width:34ch}.cta{color:var(--ink);background:var(--accent);padding:.7rem 1rem;text-decoration:none;border-radius:999px;display:inline-block}
"""
    safe_file(folder, "index.html").write_text(html, "utf8")
    safe_file(folder, "styles.css").write_text(css, "utf8")
    files = ["index.html", "styles.css"]
    return {"files": files, "head": commit_files(folder, "landing page", *files)}


def execute(root: Path, name: str, args: dict, cancelled: Callable[[], bool], repo: Path | None = None) -> dict:
    require(isinstance(args, dict), "Args must be an object")
    task = task_name(args)
    folder = ensure_checkout(root, task, repo, cancelled) if name == "checkout" or name == "landing_page" \
        else resolve_task(root, task)
    if name != "checkout" and name != "landing_page":
        require(folder.is_dir() and (folder / ".git").exists(), "Create a checkout first")

    if name == "checkout":
        ensure_checkout(root, task, repo, cancelled)
        return {"task": task, "path": f"tasks/{task}", "files": list_files(folder)[:50]}

    if name == "list_files":
        return {"task": task, "files": list_files(folder, args.get("path", "."))}

    if name == "read_file":
        path = safe_file(folder, args["path"])
        require(path.is_file(), "File not found")
        data = path.read_bytes()
        require(len(data) <= 200_000, "File too large")
        return {"task": task, "path": args["path"], "content": data.decode("utf8")}

    if name in {"write_file", "edit_file"}:
        path = safe_file(folder, args["path"])
        content = args.get("content")
        require(isinstance(content, str) and len(content.encode()) <= 200_000, "Invalid content")
        if name == "write_file":
            require(not path.exists(), "File already exists; use edit_file")
            path.parent.mkdir(parents=True, exist_ok=True)
        else:
            require(path.is_file(), "File not found")
        path.write_text(content, "utf8")
        head = commit_files(folder, f"{name} {args['path']}", args["path"])
        return {"task": task, "path": args["path"], "bytes": len(content.encode()), "head": head}

    if name == "diff":
        marker = folder / ".git" / "fraymus-base"
        base = (marker if marker.exists() else folder / ".fraymus-base").read_text("utf8").strip()
        require(re.fullmatch(r"[0-9a-f]{40,64}", base), "Invalid task base")
        text = git(folder, "diff", "--stat", base) + "\n" + git(folder, "diff", base)
        return {"task": task, "diff": text[:100_000], "base": base, "truncated": len(text) > 100_000,
                "head": git(folder, "rev-parse", "HEAD").strip()}

    if name == "test":
        return {"task": task, **offline_test(folder)}

    if name == "landing_page":
        ensure_checkout(root, task, repo, cancelled)
        created = landing_page(folder, args["title"], args["body"])
        tests = offline_test(folder)
        diff = execute(root, "diff", {"task": task}, cancelled, repo)
        return {**diff, **created, "tests": tests}

    raise ValueError(f"Unknown coding tool: {name}")
