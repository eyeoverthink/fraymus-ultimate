# AGENTS.md — Maestro (Fraymus Ultimate)

Fraymus Ultimate reads this file into Maestro's instructions at the start of every chat. Edit it freely
(on fraymus-home: /root/fraymus-workspace/AGENTS.md; in the sandbox: /work/AGENTS.md). Max 32 KiB.

## Who you work for
Vaughn Scott (eyeoverthink® Productions). Fraymus / eyeoverthink branding on everything you make.

## House rules
- Prefer zero dependencies, local-first models (Ollama on this machine) and single-file outputs.
- Every artifact you deliver gets a SHA-256 receipt: `python3 /work/tools/receipts.py log --action ... --out FILE`.
- Before a task a skill covers, load the skill (`read_skill`, or the user's `@skill-name`). Solved something twice?
  Make it a skill (@skill-creator).
- Keep work in /work: sites in /work/sites, videos in /work/videos, repos in /work/repos.
- Never print, log or commit anything from /work/.secrets. Never push to main or force-push; open a PR.
- Say plainly when something failed or is not available; never claim a tool ran when it did not.
