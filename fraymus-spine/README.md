# fraymus-spine (Phase 1: Core Agency Spine)

Four services on a dedicated `fraymus-spine` bridge network. Status shows in Fraymus Core's **Fraymus Suite**
(`GET /api/fraymus-suite/status`, `spine` section).

| Service | Container | Port | Auth |
|---|---|---|---|
| LiteLLM Proxy (Synapse Bus) | fraymus-litellm | HOST:4000 (`/v1/models`, `/v1/chat/completions`, `/health/liveliness`) | `Authorization: Bearer $LITELLM_MASTER_KEY` |
| PostgreSQL 16 + pgvector | fraymus-pgvector | 127.0.0.1:5433 | `POSTGRES_USER` / `POSTGRES_PASSWORD` |
| Crawl4AI (full-page markdown, pairs with SearXNG) | fraymus-crawl4ai | 127.0.0.1:11235 (`/health`, `/crawl`, `/md`) | `Authorization: Bearer $CRAWL4AI_API_TOKEN`, localhost only |
| Browserless Chromium (Playwright/CDP) | fraymus-browserless | HOST:3002 (`ws://HOST:3002?token=...`) | `?token=$BROWSERLESS_TOKEN` |

Ports avoid Fraymus Ultimate (8085, 8090, 8100, 8200, 8310, 11434/11435) and fraymus-supply (3000, 2222, 8443, 3001, 8086, 8087).
Postgres and Crawl4AI bind to `SPINE_PRIVATE_BIND` (127.0.0.1 by default) (defence in depth; Crawl4AI also requires CRAWL4AI_API_TOKEN).

## Start
```bash
cd fraymus-spine
./prep.sh                 # data/, mode-600 .env with generated LITELLM_MASTER_KEY / POSTGRES_PASSWORD / BROWSERLESS_TOKEN / CRAWL4AI_API_TOKEN
docker compose up -d
docker compose ps         # all four Up (healthy)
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

## Database (init-pgvector.sql)
`vector` extension plus `provenance_ledger` (prev_sha256 -> entry_sha256 chain, signature, actor, payload_json),
`ouroboros_runs` (draft/test/verdict) and `rag_chunks` (`embedding vector(768)`, HNSW cosine index). Init runs only on an
empty `data/pgvector`.

## Isolation
- Only the `fraymus-spine` network; never `fraymus_agent` or `project-nomad_default`.
- `isolate.sh` adds a DOCKER-USER rule (comment `fraymus-spine`) dropping new connections from the fraymus_agent subnet
  to the fraymus-spine subnet (covers published ports too). fraymus-home runs it from `/usr/local/sbin/fraymus-agent-net.sh`
  (as `/usr/local/sbin/fraymus-spine-isolate.sh`) every 2 minutes.
- `.env` and `data/` are gitignored.
