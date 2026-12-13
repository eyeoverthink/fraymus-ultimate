"""Fixed offline first-action probes. No provider signup or paid fallback."""
import json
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


PROBES = {
    "research": ("Call read_sources to inspect the archived excerpts before drafting a script.",
                 {"read_sources": "{} Read archived excerpts", "project_info": "{} Read board"},
                 "read_sources", {}),
    "editing": ("Use project_info to inspect the current board for a retake.",
                {"project_info": "{} Read board", "read_sources": "{} Read excerpts"},
                "project_info", {}),
    "coding": ("Call read_file to inspect index.html in task site. Do not modify it.",
               {"read_file": "{task,path} Read file", "diff": "{task} Report changes"},
               "read_file", {"task": "site", "path": "index.html"}),
}


def choose(profile, ranking):
    """Explicit model selections always win. Only route to the exact digest tested."""
    topic = {"dot": "editing", "grok": "research", "claude": "coding"}.get(profile)
    if not topic or not ranking.exists() or os.getenv("FRAYMUS_MODEL"):
        return inference.preferred()
    rows = json.loads(ranking.read_text("utf8"))
    eligible = [r for r in rows if r["case"] == topic and r["valid"] and
                inference.models().get(r["model"]) == r["digest"]]
    return min(eligible, key=lambda r: r["seconds"])["model"] if eligible else inference.preferred()


def benchmark(names):
    rows = []
    for model in names:
        if model not in inference.models():
            raise ValueError("Choose an installed Ollama model")
        for case, (prompt, catalog, op, expected) in PROBES.items():
            started = time.monotonic()
            try:
                answer = inference.action(model, prompt, catalog, [], [])
                valid = answer.get("tool") == op and answer.get("args") == expected
            except (OSError, ValueError, KeyError, AttributeError):
                valid = False
            rows.append(dict(case=case, model=model, digest=inference.models()[model],
                             valid=valid, seconds=round(time.monotonic() - started, 3)))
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
