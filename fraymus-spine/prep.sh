#!/usr/bin/env bash
# Prepare fraymus-spine: data folder and a mode-600 .env with generated LITELLM_MASTER_KEY, POSTGRES_PASSWORD,
# BROWSERLESS_TOKEN and CRAWL4AI_API_TOKEN (only filled when empty; values are never printed). Works on Linux, macOS and WSL/Git Bash.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p data/pgvector data/hindsight-cache
# Hindsight runs as a non-root user and caches its CPU embedding/reranker models here
if [ "$(id -u)" = 0 ]; then chown 1000:1000 data/hindsight-cache 2>/dev/null || true; fi
umask 077
[ -f .env ] || { cp .env.example .env; echo "created .env from .env.example"; }
chmod 600 .env
gen() { LC_ALL=C tr -dc 'a-f0-9' </dev/urandom | head -c "$1" || true; }
setvar() { # name value (hex / URL characters only, so the sed is safe)
  if grep -q "^$1=" .env; then sed -i.bak "s|^$1=.*|$1=$2|" .env && rm -f .env.bak; else echo "$1=$2" >> .env; fi
}
filled() { grep -q "^$1=..*" .env; }
filled LITELLM_MASTER_KEY || { setvar LITELLM_MASTER_KEY "sk-fraymus-$(gen 40)"; echo "generated LITELLM_MASTER_KEY (in .env, not printed)"; }
filled POSTGRES_PASSWORD  || { setvar POSTGRES_PASSWORD "$(gen 40)"; echo "generated POSTGRES_PASSWORD (in .env, not printed)"; }
filled BROWSERLESS_TOKEN  || { setvar BROWSERLESS_TOKEN "$(gen 40)"; echo "generated BROWSERLESS_TOKEN (in .env, not printed)"; }
filled CRAWL4AI_API_TOKEN || { setvar CRAWL4AI_API_TOKEN "$(gen 40)"; echo "generated CRAWL4AI_API_TOKEN (in .env, not printed)"; }
for v in HINDSIGHT_API_KEY HINDSIGHT_API_MCP_AUTH_TOKEN HINDSIGHT_UI_ACCESS_KEY HINDSIGHT_DB_PASSWORD; do
  filled "$v" || { setvar "$v" "$(gen 48)"; echo "generated $v (in .env, not printed)"; }
done
# Point LiteLLM at whichever local Ollama port answers (11434 native, 11435 Fraymus/NOMAD), unless set by hand.
if grep -q '^OLLAMA_API_BASE=http://host.docker.internal:11434$' .env && command -v curl >/dev/null; then
  if ! curl -fsS -m 2 http://127.0.0.1:11434/api/tags >/dev/null 2>&1 && curl -fsS -m 2 http://127.0.0.1:11435/api/tags >/dev/null 2>&1; then
    setvar OLLAMA_API_BASE http://host.docker.internal:11435; echo "Ollama found on :11435; OLLAMA_API_BASE updated"
  fi
fi
chmod 600 .env
echo "prep OK: data/pgvector ready, .env mode $(stat -c %a .env 2>/dev/null || stat -f %Lp .env)"
