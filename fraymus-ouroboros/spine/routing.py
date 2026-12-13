"""Fixed two-turn local probes. No provider signup, real tool dispatch or paid fallback."""
import http.client
import json
import math
import os
from pathlib import Path
import re
import time

from spine import inference

ROOT = Path(__file__).resolve().parents[1]
SKILLS = {
    "cinema-director": ROOT / "agent/bot/skills/cinema-director.md",
    "software-factory": ROOT / "skills/software-factory.md",
    "ouroboros": ROOT / "skills/ouroboros.md",
}


def enrich(text):
    match = re.match(r"^@([\w-]+)\b", text)
    if not match or match[1] not in SKILLS:
        return text
    return SKILLS[match[1]].read_text("utf8") + "\nOperator brief: " + text[match.end():]


SUITE = "local-receipts-2"
PROBES = {
    "research": ("Read the archived excerpts. Then finish with only the reported daily energy "
                 "in kWh and its source ID in brackets, e.g. 5 kWh [ref-1].",
                 {"read_sources": "{} Read archived excerpts", "project_info": "{} Read board"},
                 "read_sources", {}, {"sources": [{"id": "ref-1", "text": "Capacity: 8 kW."},
                                                  {"id": "ref-7", "text": "Daily energy: 32 kWh."}]},
                 "32 kWh [ref-7]"),
    "editing": ("Inspect the current board. Then finish with only the total duration in whole "
                "seconds, excluding trim offsets. Example: 7s",
                {"project_info": "{} Read board", "read_sources": "{} Read excerpts"},
                "project_info", {}, {"board": {"shots": [{"duration": 3, "trim": 2}, {"duration": 6}]}}, "9s"),
    "coding": ("Inspect index.html in task site. Finish with only the stylesheet basename, no markup.",
               {"read_file": "{task,path} Read file", "diff": "{task} Report changes"},
               "read_file", {"task": "site", "path": "index.html"},
               {"content": '<link rel="stylesheet" href="css/sunrise.css">'}, "sunrise.css"),
}


def choose(profile, ranking):
    """Explicit model selections always win. Only route to the exact digest tested."""
    topic = {"dot": "editing", "grok": "research", "claude": "coding"}.get(profile)
    installed = inference.models()
    if os.getenv("FRAYMUS_MODEL"):
        explicit = os.environ["FRAYMUS_MODEL"]
        return explicit if explicit in installed else ""
    try:
        rows = json.loads(ranking.read_text("utf8"))
    except (OSError, ValueError):
        rows = []
    scores = {}
    for r in rows if isinstance(rows, list) else []:
        if not isinstance(r, dict):
            continue
        name, case, latency = r.get("model"), r.get("case"), r.get("seconds")
        if (r.get("suite") != SUITE or r.get("provider") != "local" or r.get("costUsd") != 0
                or not isinstance(name, str) or not installed.get(name) or installed[name] != r.get("digest")
                or not isinstance(case, str) or case not in PROBES or (topic and case != topic)
                or type(latency) not in (float, int) or not math.isfinite(latency) or latency < 0):
            continue
        passed = (r.get("valid") is True and r.get("verified") is True and
                  (case != "research" or r.get("citationSupported") is True))
        scores.setdefault(name, []).append((passed, latency))
    # Prefer repeatable outcomes over a single fast tool call.
    eligible = {name: (-sum(ok for ok, _ in runs) / len(runs),
                       sum(seconds for _, seconds in runs) / len(runs), name)
                for name, runs in scores.items() if any(ok for ok, _ in runs)}
    if eligible:
        return min(eligible, key=eligible.get)
    if scores:
        return ""  # No passing candidate: require explicit operator choice.
    return inference.preferred()


def benchmark(names):
    rows = []
    for model in names:
        model_digest = inference.models().get(model)
        if not model_digest:
            raise ValueError("Choose an installed Ollama model")
        for case, (prompt, catalog, op, expected, fixture, target) in PROBES.items():
            started = time.monotonic()
            valid = verified = False
            try:
                answer = inference.action(model, prompt, catalog, [], [])
                valid = answer.get("tool") == op and answer.get("args") == expected
                if valid:
                    history = [dict(tool=op, args=expected, status="done", result=inference.dump(fixture))]
                    final = inference.action(model, prompt, catalog, history, [])
                    verified = (final.get("tool") == "finish" and final.get("args") == {}
                                and final.get("reply", "").strip() == target)
            except (OSError, ValueError, KeyError, AttributeError, http.client.HTTPException):
                verified = False
            rows.append(dict(suite=SUITE, provider="local", case=case, model=model, digest=model_digest,
                             valid=valid, verified=verified, citationSupported=verified if case == "research" else None,
                             costUsd=0, interventions=0, seconds=round(time.monotonic() - started, 3)))
    return rows


if __name__ == "__main__":
    import sys
    rows = benchmark(sys.argv[1:] or [inference.preferred()])
    print(json.dumps(rows, indent=2))
    path = ROOT / ".local" / "ranking.json"
    path.parent.mkdir(exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(inference.dump(rows), "utf8")
    tmp.replace(path)
