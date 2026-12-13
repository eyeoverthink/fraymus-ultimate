"""Tool catalog, single policy boundary, and isolated optional integrations."""
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import urllib.parse
import uuid

from spine import inference

READ = {"list_files", "read_file", "diff", "list_tools", "project_info", "read_sources",
        "list_components", "compose_components", "list_personas", "persona_export",
        "hermes_kit", "verbal_brief", "rsi_state"}
ALWAYS_ASK = {"promote_tool", "rollback_tool", "rsi_rollback", "research", "gateway_review", "mcp_call"}
WRITE = {"checkout", "write_file", "edit_file", "test", "landing_page", "run_process",
         "propose_tool", "evaluate_tool", "save_source", "save_script", "render_video", "rsi_evolve"}
PROFILES = {
    "duet": None,
    "dot": {"project_info", "read_sources", "save_script", "render_video", "consult", "list_tools",
            "use_tool", "list_personas", "persona_export", "hermes_kit", "verbal_brief"},
    "grok": {"project_info", "read_sources", "save_source", "save_script", "research", "consult",
             "list_components", "compose_components", "hermes_kit", "verbal_brief"},
    "claude": {"project_info", "list_files", "read_file", "diff", "test", "checkout", "write_file",
               "edit_file", "landing_page", "run_process", "consult", "propose_tool", "evaluate_tool",
               "promote_tool", "rollback_tool", "list_tools", "use_tool", "list_components",
               "compose_components", "list_personas", "persona_export", "hermes_kit", "verbal_brief",
               "rsi_state", "rsi_evolve", "rsi_rollback"},
}
MODES = ("plan", "ask", "supervised", "full")
ROUTES = {"VEX": {"render_video"}, "KAI": {"read_sources", "save_source", "save_script", "research"},
          "NEX": {"consult", "gateway_review", "mcp_call"}}


def agency(tool, args):
    if tool == "consult" and args.get("role") in ("KAI", "VEX", "AUM", "NEX", "COR"):
        return args["role"]
    return next((role for role, entries in ROUTES.items() if tool in entries), "COR")


def catalog():
    from factory import coding, evolution, forge, hermes, persona, rsi
    tools = {
        **coding.SPECS, **evolution.SPECS, **forge.SPECS, **persona.SPECS, **hermes.SPECS, **rsi.SPECS,
        "project_info": "{} Inspect project, current board, assets and source IDs.",
        "read_sources": "{} Read saved source excerpts and latest sourced script.",
        "save_source": "{title,text,url} Archive a user-provided excerpt. Do not invent evidence.",
        "save_script": "{lines:[{text,sources:[sourceId]}]} Store script with real source IDs per line.",
        "consult": "{role,task} Ask one isolated specialist for advice only. Roles: " + ", ".join(inference.ROLES),
        "render_video": ('{title,aspect:"9:16"|"16:9"|"1:1",parent?:versionId,narration?:string,'
                         'audio?:project WAV basename,shots:[{prompt,'
                         'duration:1..10,move:"still"|"push"|"pull"|"pan-left"|"pan-right",seed:integer,'
                         'caption?:string,asset?:project JPEG/PNG/MP4 basename,trim?:MP4 start seconds,'
                         'freeze?:boolean,zoom?:[start,end]}]} 1–6 shots, <=30s, zoom 1–3 overrides preset zoom. '
                         'freeze holds the MP4 frame at trim; otherwise motion is preserved. '
                         'Keep parent for retakes. WAV overrides narration; clip audio is muted. '
                         'Local illustration or supplied media, not generative video. Returns verified MP4.'),
    }
    if os.getenv("FRAYMUS_RUNNER_IMAGE") and shutil.which("docker"):
        tools["run_process"] = "{task,argv:[program,...args]} Run inside offline Docker on a read-only task copy."
    if os.getenv("FRAYMUS_WEB") == "1":
        tools["research"] = "{topic} Request a public Wikipedia article summary by exact title, saving source."
    if all(os.getenv(k) for k in ("DUET_GATEWAY_URL", "DUET_GATEWAY_KEY", "DUET_GATEWAY_MODEL")):
        tools["gateway_review"] = "{text} Send just this text to " + os.environ["DUET_GATEWAY_MODEL"] + " for review."
    if os.getenv("FRAYMUS_MCP_URL") and os.getenv("FRAYMUS_MCP_TOOLS"):
        tools["mcp_call"] = "{name,arguments} Invoke operator MCP HTTP tool: " + os.environ["FRAYMUS_MCP_TOOLS"]
    return tools


def eligible(profile, mode):
    if mode not in MODES or profile not in PROFILES:
        raise ValueError("Unknown profile or permission mode")
    scope = PROFILES[profile]
    return {key: desc for key, desc in catalog().items() if (scope is None or key in scope)
            and (mode != "plan" or key in READ)}


def policy(profile, mode, name):
    if name not in eligible(profile, mode):
        return "deny"
    if name in ALWAYS_ASK or mode == "ask":
        return "ask"
    if name in READ or name in {"consult", "use_tool"}:
        return "allow"
    if name not in WRITE:
        return "deny"
    return "allow" if mode == "full" else "ask"


def bounded(value, limit):
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise ValueError(f"Expected nonblank text of at most {limit} characters")
    return value


def run_process(root, args, cancelled):
    """No host shell and no writable bind mount, even in Full Access."""
    task = args.get("task", "main")
    argv = args.get("argv")
    image = os.environ["FRAYMUS_RUNNER_IMAGE"]
    if (not isinstance(argv, list) or not 1 <= len(argv) <= 60
            or any(not isinstance(a, str) or len(a) > 8192 for a in argv)
            or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._:/@-]*", image)
            or not re.fullmatch("[A-Za-z0-9_-]{1,64}", task)):
        raise ValueError("Invalid task or argv or runner image")
    folder = root / "tasks" / task
    if not folder.is_dir() or folder.resolve() != folder.absolute() or "," in str(folder):
        raise ValueError("Create a task checkout first")
    name = "fraymus-" + uuid.uuid4().hex
    cmd = ["docker", "run", "--rm", "--name", name, "--pull=never", "--network=none", "--read-only",
           "--cap-drop=ALL", "--security-opt=no-new-privileges", "--user=65534:65534", "--pids-limit=64",
           "--cpus=1", "--memory=512m", "--tmpfs=/tmp:size=64m", "--workdir=/work",
           "--mount", f"type=bind,source={folder},target=/work,readonly", image, *argv]
    with tempfile.TemporaryFile() as out:
        proc = subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT)
        try:
            deadline = time.monotonic() + 60
            while proc.poll() is None:
                if cancelled() or time.monotonic() >= deadline or os.fstat(out.fileno()).st_size > 2_000_000:
                    raise ValueError("Process stopped: cancellation, timeout or output limit")
                time.sleep(.1)
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
                subprocess.run(["docker", "rm", "-f", name], capture_output=True, timeout=10)
        out.seek(0)
        return {"exit": proc.returncode, "log": out.read(32000).decode("utf8", "replace"), "task": task}


def request(url, body=None, headers=None):
    parts = urllib.parse.urlsplit(url)
    if parts.scheme == "https":
        connection = http.client.HTTPSConnection
    elif parts.scheme == "http" and parts.hostname in ("localhost", "127.0.0.1", "::1"):
        connection = http.client.HTTPConnection
    else:
        raise ValueError("Operator connection requires HTTPS or loopback")
    conn = connection(parts.hostname, parts.port, timeout=45)
    try:
        conn.request("GET" if body is None else "POST", parts.path + ("?" + parts.query if parts.query else ""),
                     inference.dump(body).encode() if body is not None else None,
                     {"User-Agent": "FraymusLocal/1.0", "Content-Type": "application/json", **(headers or {})})
        r = conn.getresponse()
        if not 200 <= r.status < 300:
            raise ValueError(f"Provider returned HTTP {r.status}; no retry")
        raw = r.read(512001)
        if len(raw) > 512000:
            raise ValueError("Provider response too large")
        return (json.loads(raw) if raw else None), r.getheader("Mcp-Session-Id")
    finally:
        conn.close()


def external(name, args):
    if name == "research":
        topic = urllib.parse.quote(bounded(args["topic"], 140).replace(" ", "_"), safe="")
        doc, _ = request("https://en.wikipedia.org/api/rest_v1/page/summary/" + topic)
        return {"title": doc["title"], "url": doc["content_urls"]["desktop"]["page"], "text": doc["extract"]}
    if name == "gateway_review":
        model = os.environ["DUET_GATEWAY_MODEL"]
        doc, _ = request(os.environ["DUET_GATEWAY_URL"].rstrip("/") + "/chat/completions",
                         dict(model=model, messages=[dict(role="user", content=bounded(args["text"], 12000))],
                              max_tokens=1024), {"Authorization": "Bearer " + os.environ["DUET_GATEWAY_KEY"]})
        return {"model": model, "reply": doc["choices"][0]["message"]["content"], "usage": doc.get("usage")}
    if name == "mcp_call":
        if (args.get("name") not in os.environ["FRAYMUS_MCP_TOOLS"].split(",")
                or not isinstance(args.get("arguments"), dict)):
            raise ValueError("MCP operation is not allowlisted")
        url = os.environ["FRAYMUS_MCP_URL"]
        headers = {"Accept": "application/json, text/event-stream"}
        def rpc(method, params, seq=None):
            data = dict(jsonrpc="2.0", method=method, params=params)
            if seq:
                data["id"] = seq
            doc, sid = request(url, data, headers)
            if sid:
                headers["Mcp-Session-Id"] = sid
            if seq:
                if not isinstance(doc, dict) or doc.get("id") != seq or "result" not in doc:
                    raise ValueError("MCP JSON request failed")
                return doc["result"]
        hello = rpc("initialize", dict(protocolVersion="2025-06-18", capabilities={},
                                       clientInfo=dict(name="fraymus", version="1")), 1)
        headers["MCP-Protocol-Version"] = hello["protocolVersion"]
        rpc("notifications/initialized", {})
        return rpc("tools/call", {"name": args["name"], "arguments": args["arguments"]}, 2)
    raise ValueError("Unknown operation")


def execute(root: Path, name, args, model, cancelled, repo=None):
    if name == "consult":
        return inference.consult(model, args["role"], args["task"])
    if name == "run_process":
        return run_process(root, args, cancelled)
    if name == "save_source":
        return {k: bounded(args[k], n) for k, n in (("title", 256), ("url", 2048), ("text", 16000))}
    if name == "render_video":
        from apps.media import render
        return render(root, args, cancelled)
    from factory import coding, evolution, forge, hermes, persona, rsi
    if name in coding.SPECS:
        return coding.execute(root, name, args, cancelled, repo=repo)
    if name in evolution.SPECS:
        return evolution.execute(root, name, args, cancelled)
    if name in forge.SPECS:
        return forge.execute(root, name, args, cancelled)
    if name in persona.SPECS:
        return persona.execute(root, name, args, cancelled)
    if name in hermes.SPECS:
        return hermes.execute(root, name, args, cancelled)
    if name in rsi.SPECS:
        return rsi.execute(root, name, args, cancelled)
    return external(name, args)
