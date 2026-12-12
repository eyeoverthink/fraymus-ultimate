#!/usr/bin/env python3
"""Skill library tool (stdlib only). Skills: /work/skills/<name>/SKILL.md with YAML frontmatter `name` + `description`
(the Scott-Studio / Unsloth Studio format, so a skill folder works in both).

  skill.py list                      name, description, sha256 of every skill
  skill.py check [NAME]              validate frontmatter (all skills when NAME is omitted)
  skill.py load NAME                 print SKILL.md and log a skill:load receipt with its sha256
  skill.py run NAME [ARGS...]        run the skill's run.py / run.sh, log a skill:run receipt (SKILL.md + output hashes)
  skill.py new NAME --description D [--script]   scaffold a skill and add it to README.md
"""
import hashlib, json, os, re, subprocess, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import receipts  # noqa: E402

ROOT = os.environ.get("FRAYMUS_SKILLS", "/work/skills")
NAME_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")


def parse(path):
    text = open(path, encoding="utf-8").read()
    meta = {}
    if text.startswith("---\n"):
        end = text.find("\n---", 4)
        if end > 0:
            for line in text[4:end].splitlines():
                if ":" in line and not line.startswith(" "):
                    k, v = line.split(":", 1)
                    meta[k.strip()] = v.strip().strip('"').strip("'")
    return meta, text


def problems(name):
    p = os.path.join(ROOT, name, "SKILL.md")
    if not os.path.isfile(p):
        return [f"{name}: no SKILL.md"]
    meta, _ = parse(p)
    out = []
    if not NAME_RE.match(name) or len(name) > 64:
        out.append(f"{name}: folder must be lowercase kebab-case")
    if meta.get("name") != name:
        out.append(f"{name}: frontmatter name is {meta.get('name')!r}, must equal the folder name")
    if len(meta.get("description", "")) < 10:
        out.append(f"{name}: frontmatter needs a description that says when to use it")
    return out


def names():
    return sorted(d for d in os.listdir(ROOT) if os.path.isfile(os.path.join(ROOT, d, "SKILL.md")))


def main(a):
    if not a or a[0] in ("-h", "--help"):
        print(__doc__); return 0
    op, rest = a[0], a[1:]
    if op == "list":
        for n in names():
            meta, text = parse(os.path.join(ROOT, n, "SKILL.md"))
            print(json.dumps({"name": n, "description": meta.get("description", ""),
                              "sha256": hashlib.sha256(text.encode()).hexdigest()}))
        return 0
    if op == "check":
        errs = [e for n in (rest[:1] or names()) for e in problems(n)]
        print("\n".join(errs) if errs else f"OK {len(rest[:1] or names())} skill(s)")
        return 1 if errs else 0
    if op == "new":
        n = rest[0]; desc = rest[rest.index("--description") + 1] if "--description" in rest else ""
        d = os.path.join(ROOT, n)
        if not NAME_RE.match(n) or os.path.exists(d):
            print(f"refused: {n} is not kebab-case or already exists"); return 1
        os.makedirs(d)
        with open(os.path.join(d, "SKILL.md"), "w") as f:
            f.write(f"---\nname: {n}\ndescription: {desc}\n---\n\n# {n}\n\n1. \n\nDone when: \n")
        if "--script" in rest:
            sp = os.path.join(d, "run.py")
            with open(sp, "w") as f:
                f.write('#!/usr/bin/env python3\nimport sys\nprint("TODO", *sys.argv[1:])\n')
            os.chmod(sp, 0o755)
        rp = os.path.join(ROOT, "README.md"); row = f"| [{n}]({n}/SKILL.md) | {desc} |"
        lines = open(rp).read().splitlines() if os.path.exists(rp) else []
        idx = max([i for i, l in enumerate(lines) if l.startswith("| [")], default=len(lines) - 1)
        lines.insert(idx + 1, row)
        with open(rp, "w") as f:
            f.write("\n".join(lines) + "\n")
        receipts.append("skill:new:" + n, outputs=[os.path.join(d, "SKILL.md")])
        print(f"created {d}"); return 0
    if op in ("load", "run"):
        n = rest[0]; p = os.path.join(ROOT, n, "SKILL.md")
        errs = problems(n)
        if errs:
            print("\n".join(errs)); return 1
        if op == "load":
            _, text = parse(p)
            r = receipts.append("skill:load:" + n, inputs=[p])
            print(text); print(f"\n[loaded {n} sha256 {r['inputs'][0]['sha256']} receipt {r['hash']}]"); return 0
        d = os.path.join(ROOT, n)
        script = next((os.path.join(d, s) for s in ("run.py", "run.sh") if os.path.isfile(os.path.join(d, s))), None)
        if not script:
            print(f"{n} has no run.py/run.sh; it is instructions only (use load)"); return 1
        cmd = ([sys.executable] if script.endswith(".py") else ["sh"]) + [script, *rest[1:]]
        pr = subprocess.run(cmd, capture_output=True, text=True)
        sys.stdout.write(pr.stdout); sys.stderr.write(pr.stderr)
        r = receipts.append("skill:run:" + n, inputs=[p, script, " ".join(rest[1:])], outputs=[pr.stdout + pr.stderr],
                            note=f"exit={pr.returncode}", meta={"exit": pr.returncode})
        print(f"[run {n} exit {pr.returncode} receipt {r['hash']}]"); return pr.returncode
    print(__doc__); return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
