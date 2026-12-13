# fraymus-memory clients

Wires Vaughn's agents to **fraymus-memory** (Hindsight 1.3.2 in `fraymus-spine`, bank `fraymus`, auth on), so OpenClaw,
Claude Code / Codex and Hermes share one memory. There is no second Hindsight and no extra compose stack here.

Adapted from `eyeoverthink/hindsight-Fraymus-` (`docker/docker-compose/ollama/`, PRs #1, #4 and the #5 Hermes fix). Changes from the fork:

- They point at fraymus-memory (default `http://127.0.0.1:8890`), not a separate Hindsight on :8888/:9999.
- They send the Hindsight API key, which the fork's `--no-token` setup did not, because fraymus-memory has auth on.
- One value repoints every client: `FRAYMUS_MEMORY_URL`. When NOMAD moves to the i9, change it and re-run.
- Recall uses `world`, `experience` and `observation`.
- Every config file is backed up as `<file>.bak-YYYYMMDD-HHMMSS` before it's edited.
- `--config-only` repoints a machine without reinstalling plugins or hooks.

## Per machine

```bash
mkdir -p ~/.config/fraymus-memory && cp fraymus-spine/clients/env.example ~/.config/fraymus-memory/env
chmod 600 ~/.config/fraymus-memory/env
# edit it: FRAYMUS_MEMORY_URL (tailnet URL of the NOMAD host) and FRAYMUS_MEMORY_API_KEY
#          (= HINDSIGHT_API_KEY in fraymus-spine/.env on the host; never commit it)
./fraymus-spine/clients/verify.sh            # health, 401 without key, retain -> recall
./fraymus-spine/clients/install-clients.sh   # or install-openclaw.sh / install-coding-agents.sh / install-hermes.sh
```

The API key ends up only in local user config: `~/.openclaw/openclaw.json` (`hindsightApiToken`, or a SecretRef with
`--token-env`), `~/.hindsight/coding-agent.json` (`apiToken`) and `~/.hermes/hindsight/config.json` (`api_key`).
Each is written with mode 600 where the OS allows it.

| Client | Mode | Notes |
|---|---|---|
| OpenClaw | External API, static `bankId` | `npm:@vectorize-io/hindsight-openclaw --force` (not ClawHub). Restart the gateway afterwards. |
| Claude Code / Codex | `self-hosted` | Never `--server daemon`, which embeds a private DB and splits the brain. |
| Hermes | `local_external` | Uses `--enable` and `memory.provider hindsight`. A `HINDSIGHT_BANK_ID` in `~/.hermes/.env` overrides the bank. |

## Reaching it from other machines

fraymus-memory binds `127.0.0.1:8890` on the NOMAD host. Expose it **tailnet-only** with `tailscale serve`, never Funnel,
and keep Hindsight auth on so every request still needs the key.

## Rollback

Restore the `.bak-*` file next to each edited config. For OpenClaw, also set `plugins.slots.memory` back to `memory-core`.
For Hermes, run `hermes config set memory.provider <previous>`.
