# fraymus-spine (Phase 1: Core Agency Spine)

Five services on a dedicated `fraymus-spine` bridge network. Status shows in Fraymus Core's **Fraymus Suite**
(`GET /api/fraymus-suite/status`, `spine` section).

| Service | Container | Port | Auth |
|---|---|---|---|
| LiteLLM Proxy (Synapse Bus) | fraymus-litellm | HOST:4000 (`/v1/models`, `/v1/chat/completions`, `/health/liveliness`) | `Authorization: Bearer $LITELLM_MASTER_KEY` |
| PostgreSQL 16 + pgvector | fraymus-pgvector | 127.0.0.1:5433 | `POSTGRES_USER` / `POSTGRES_PASSWORD` |
| Crawl4AI (full-page markdown, pairs with SearXNG) | fraymus-crawl4ai | 127.0.0.1:11235 (`/health`, `/crawl`, `/md`) | `Authorization: Bearer $CRAWL4AI_API_TOKEN`, localhost only |
| Browserless Chromium (Playwright/CDP) | fraymus-browserless | HOST:3002 (`ws://HOST:3002?token=...`) | `?token=$BROWSERLESS_TOKEN` |
| Hindsight agent memory (REST + MCP, UI on 8891) | fraymus-memory | 127.0.0.1:8890 / 127.0.0.1:8891 | API key / MCP token / UI access key |

Ports avoid Fraymus Ultimate (8085, 8090, 8100, 8200, 8310, 11434/11435) and fraymus-supply (3000, 2222, 8443, 3001, 8086, 8087); Hindsight uses 8890/8891 because Unsloth Jupyter has 8888.
Postgres and Crawl4AI bind to `SPINE_PRIVATE_BIND` (127.0.0.1 by default) (defence in depth; Crawl4AI also requires CRAWL4AI_API_TOKEN).

## Start
```bash
cd fraymus-spine
./prep.sh                 # data/, mode-600 .env with generated LITELLM_MASTER_KEY / POSTGRES_PASSWORD / BROWSERLESS_TOKEN / CRAWL4AI_API_TOKEN / HINDSIGHT_*
docker compose up -d
docker compose ps         # all five Up (healthy)
sudo ./isolate.sh         # Linux: fence fraymus_agent (Maestro sandbox) off from these containers
```
Same on a Mac or Windows PC with Docker Desktop (`host.docker.internal` reaches the host Ollama; isolate.sh is Linux-only).

## Failover chain (litellm_config.yaml)
`fraymus-local` (host Ollama, `FRAYMUS_LOCAL_MODEL`) -> `fraymus-gemini` (only when `GEMINI_API_KEY` is set; rpm 10) ->
`fraymus-offline` (a real HTTP error from the `fraymus-offline` model group, never a fake answer). Global spend guard `LITELLM_MAX_BUDGET_USD`
per 30 days; spend logs in the `litellm` database. Responses carry `x-litellm-model-group`, `x-litellm-model-id` and
`x-litellm-attempted-fallbacks` for model attribution.
```bash
curl -s localhost:4000/health/liveliness
curl -s localhost:4000/v1/chat/completions -H "Authorization: Bearer $LITELLM_MASTER_KEY" -H 'content-type: application/json' \
  -d '{"model":"fraymus-local","messages":[{"role":"user","content":"hi"}]}'
```

## Layer 5 model tiers (DE-FRAYMED Reflex / Deliberate)
Four more model groups sit beside the three above (all local Ollama, free, private):

| Alias | Env var | Chain on failure |
|---|---|---|
| `fraymus-reflex` | `FRAYMUS_REFLEX_MODEL` | `fraymus-reflex-fallback` -> `fraymus-offline` (never a cloud hop) |
| `fraymus-reflex-fallback` | `FRAYMUS_REFLEX_FALLBACK_MODEL` | `fraymus-offline` |
| `fraymus-deliberate` | `FRAYMUS_DELIBERATE_MODEL` | `fraymus-deliberate-fallback` -> `fraymus-local` -> `fraymus-gemini` -> `fraymus-offline` |
| `fraymus-deliberate-fallback` | `FRAYMUS_DELIBERATE_FALLBACK_MODEL` | `fraymus-local` -> `fraymus-gemini` -> `fraymus-offline` |

All four default to `ollama_chat/llama3.1:8b` (already pulled), so they answer with zero downloads. Once pulled, override in `.env`:
`FRAYMUS_REFLEX_MODEL=ollama_chat/llama3.2:3b`, `FRAYMUS_DELIBERATE_MODEL=ollama_chat/qwen3:14b`,
`FRAYMUS_DELIBERATE_FALLBACK_MODEL=ollama_chat/gpt-oss:20b`, then `docker compose up -d --no-deps litellm`. Keep one big model loaded at a
time on a 12 GB GPU. The spend cap (`LITELLM_MAX_BUDGET_USD`, 30 days) covers all groups; only `fraymus-gemini` is metered.
Maestro's contracts for these tiers (envelopes, receipts, gate) are in the `de-fraymed-protocol` skill.

## Database (init-pgvector.sql)
`vector` extension plus `provenance_ledger` (prev_sha256 -> entry_sha256 chain, signature, actor, payload_json),
`ouroboros_runs` (draft/test/verdict) and `rag_chunks` (`embedding vector(768)`, HNSW cosine index). Init runs only on an
empty `data/pgvector`.

## fraymus-memory: Hindsight agent memory (127.0.0.1:8890 API + MCP, 127.0.0.1:8891 UI)

[Hindsight](https://github.com/vectorize-io/hindsight) v1.3.2 by **Vectorize AI**, used unmodified from the official
image `ghcr.io/vectorize-io/hindsight:1.3.2` under the **MIT License** (Copyright (c) Vectorize AI). Hindsight is not part of
this repository's code; see its repository for the full license text.

- Storage: database `hindsight` (role `hindsight`, schema `hindsight`) on `fraymus-pgvector`, created by `init-hindsight.sh`
  (first boot), or on an existing data dir: `docker exec fraymus-pgvector bash /docker-entrypoint-initdb.d/20-init-hindsight.sh`.
  The `fraymus` database (provenance_ledger, ouroboros_runs, rag_chunks) is never touched.
- LLM: `http://litellm:4000/v1` with `LITELLM_MASTER_KEY`, model `HINDSIGHT_LLM_MODEL` (default `fraymus-local`), max 1 call
  at a time. Embeddings and reranker are local and forced onto CPU (no RTX VRAM). No bundled Ollama.
- Auth is on: REST needs `Authorization: Bearer $HINDSIGHT_API_KEY` (`ApiKeyTenantExtension`), MCP needs
  `Authorization: Bearer $HINDSIGHT_API_MCP_AUTH_TOKEN`, the UI asks for `HINDSIGHT_UI_ACCESS_KEY`. `/health` is open.

```bash
set -a; . ./.env; set +a
curl -s -X PUT localhost:8890/v1/default/banks/fraymus -H "Authorization: Bearer $HINDSIGHT_API_KEY" \
  -H 'content-type: application/json' -d '{"name":"fraymus"}'
curl -s -X POST localhost:8890/v1/default/banks/fraymus/memories -H "Authorization: Bearer $HINDSIGHT_API_KEY" \
  -H 'content-type: application/json' -d '{"async":false,"items":[{"content":"Vaughn prefers PRs per author."}]}'
curl -s -X POST localhost:8890/v1/default/banks/fraymus/memories/recall -H "Authorization: Bearer $HINDSIGHT_API_KEY" \
  -H 'content-type: application/json' -d '{"query":"How does Vaughn like PRs?"}'
```

MCP (streamable HTTP, per bank): `http://localhost:8890/mcp/fraymus/` with header `Authorization: Bearer <HINDSIGHT_API_MCP_AUTH_TOKEN>`.
- **Claude Code:** `claude mcp add --transport http fraymus-memory http://localhost:8890/mcp/fraymus/ --header "Authorization: Bearer $HINDSIGHT_API_MCP_AUTH_TOKEN"`
- **Codex** (`~/.codex/config.toml`): `[mcp_servers.fraymus-memory]` with `url = "http://localhost:8890/mcp/fraymus/"` and
  `bearer_token_env_var = "HINDSIGHT_API_MCP_AUTH_TOKEN"`
- **Hermes / OpenClaw:** add an HTTP MCP server with that URL and the same `Authorization` header (read the token from the env, never paste it into a committed file).

## Isolation
- Only the `fraymus-spine` network; never `fraymus_agent` or `project-nomad_default`.
- `isolate.sh` adds a DOCKER-USER rule (comment `fraymus-spine`) dropping new connections from the fraymus_agent subnet
  to the fraymus-spine subnet (covers published ports too). fraymus-home runs it from `/usr/local/sbin/fraymus-agent-net.sh`
  (as `/usr/local/sbin/fraymus-spine-isolate.sh`) every 2 minutes.
- `.env` and `data/` are gitignored.

## Maestro: Hindsight as admin-side MCP tools
`sudo ./wire-maestro-mcp.sh` (idempotent) gives Maestro `mcp__hindsight__recall` / `reflect` / `retain` (plus read-only
memory, mental-model and tag lookups; no delete/clear tools) on bank `fraymus` (`HINDSIGHT_MCP_BANK` to change it):
- attaches `nomad_admin` to the `fraymus-spine` network so the admin reaches `http://fraymus-memory:8888/mcp/fraymus/`;
- merges a `hindsight` entry (Bearer `HINDSIGHT_API_MCP_AUTH_TOKEN` from `.env`) into NOMAD's own
  `/opt/project-nomad/storage/mcp/servers.json` (`NOMAD_STORAGE`), atomically, mode 600. The token is never printed and never
  written to the Maestro workspace (`/root/fraymus-workspace` is mounted into the sandbox).
`isolate.sh` re-attaches the admin after a redeploy whenever that entry exists. The admin is not on `fraymus_agent`, and the
`fraymus_agent -> fraymus-spine` DROP also covers the admin's spine address, so the sandbox still cannot reach Hindsight.
Check: `curl -s 'http://127.0.0.1:8085/api/agent/status?force=1'` lists `hindsight` as available with its tools.
