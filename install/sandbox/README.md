# Maestro sandbox image + workspace (Fraymus Ultimate)

`fraymus-sandbox:tools` is the image run_shell / execute_python start (RUN_SHELL_IMAGE / PYTHON_SANDBOX_IMAGE).
Built in four verified stages (`stage.sh 1..4`, each `FROM` the one before):

| Stage | Adds | Verify (runs through Maestro's real run_shell) |
|---|---|---|
| 1 | skills + self-install paths, receipts.py, scheduler.py, skill.py, Playwright + Chromium | verify/stage1.sh |
| 2 | ffmpeg, Piper (en_US-lessac-medium), faster-whisper tiny.en, Pillow, make_video.py | verify/stage2.sh |
| 3 | Node 22 + npm, vercel CLI (`vercel-scoped` reads /work/.secrets/vercel_token) | verify/stage3.sh |
| 4 | git + gh (`gh` wrapper reads only /work/.secrets/gh_token) | verify/stage4.sh |
| A | admin: @skill preload, read_skill, AGENTS.md, tool_healing (rebuild + unit + live Ollama test) | maestro_live.mjs |

`workspace/` is seeded into FRAYMUS_WORKSPACE (/root/fraymus-workspace = /work in the sandbox = /fraymus-workspace in
nomad_admin). `verify/isolation.py` proves MySQL, Redis, the admin (by name, IP and published port) and the Docker
socket are unreachable from the sandbox.

Scheduler: `fraymus-scheduler.timer` runs `scheduler.py tick` every minute in the same locked-down container.
    install -m 644 fraymus-scheduler.service fraymus-scheduler.timer /etc/systemd/system/
    systemctl daemon-reload && systemctl enable --now fraymus-scheduler.timer

Secrets (never committed, never printed): /root/fraymus-workspace/.secrets/gh_token (fine-grained PAT) and
/root/fraymus-workspace/.secrets/vercel_token, mode 600, owner 65534.

The skill format and the @mention / read_skill / AGENTS.md / tool-healing behavior follow Unsloth Studio's documented
behavior (Scott-Studio fork); the code here is an independent implementation, not copied (Studio is AGPL-3.0).

## FRAYMUS Unsloth Mirror (09)
Mirror, not copy: no Unsloth code copied; training speed claims are Unsloth's, not verified here.
Admin panel `/mirror` (Synapse Endpoint Bar, Command & Chat Canvas, Live Telemetry Rail); API `/api/mirror/*`;
OpenAI-compatible `/v1/models` and `/v1/chat/completions` proxied to the local Ollama (503 NOT CONNECTED when it is down).
Every skill call goes through `tool_dispatcher.ts`: a signed PermissionGrant (read/write/network/exec/browser/gpu/remote),
a 2-turn dedup guard, self-heal (max 3) and a ToolReceipt in the shared `receipts/chain.jsonl`.
Sandbox CLI `fraymus start <claude|codex|vscode|opencode|hermes|openclaw> --model <id>` and `fraymus serve` (remote guard).
Trainer: NOT CONNECTED (train jobs queue behind the 008-G evidence gate; export writes a manifest only, no weights).
