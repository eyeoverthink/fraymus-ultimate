---
name: codebase-inspection
description: Map an unfamiliar repository quickly with offline tools (layout, entry points, dependencies, tests, hot spots) before changing or explaining it.
---

# Skill: inspect a codebase

All offline with git, grep, find, awk, python3 and node (no rg/ctags/tree in the image; install via @self-install
if you want them). Write findings to /work/repos/<repo>/MAP.md.

1. Shape:
       git -C REPO log --oneline -15 ; git -C REPO ls-files | wc -l
       git -C REPO ls-files | awk -F/ '{print $1}' | sort | uniq -c | sort -rn | head -20
       git -C REPO ls-files | sed -n 's/.*\.//p' | sort | uniq -c | sort -rn | head      # languages
2. Read the docs that steer it: README*, AGENTS.md, CLAUDE.md, CONTRIBUTING*, docs/ index.
3. Entry points and config: package.json scripts, pyproject.toml / requirements*.txt, Dockerfile, compose*.yml,
   Makefile, main/app/server/cli files: `git ls-files | grep -iE '(^|/)(main|app|server|cli|index)\.'`.
4. Find things: `grep -rnI --exclude-dir={node_modules,.git,dist,build} 'pattern' REPO`; definitions:
   `grep -rnE '^(export )?(async )?(function|class|def) Name'`. Python structure: `python3 -m pyclbr module`.
5. Hot spots: most-changed files `git log --format= --name-only | sort | uniq -c | sort -rn | head`; biggest files
   `git ls-files | xargs wc -l 2>/dev/null | sort -rn | head`; who/why for a line: `git log -L N,N:file`, `git blame`.
6. Tests: where they live and how they run; run them once to get a baseline before you change anything.
7. MAP.md: purpose (1 line), layout table, entry points, how to build/test, key data flow, risks/TODOs, open questions.

Don't paste whole files into chat; quote file:line. Large generated/vendored dirs (node_modules, dist, .venv) are
noise: exclude them.

Done when: MAP.md answers "where does X happen and how do I test it" with file:line references and a test baseline.
