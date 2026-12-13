#!/usr/bin/env bash
# Wire OpenClaw -> fraymus-memory (Hindsight External API, static bank "fraymus").
# Adapted from eyeoverthink/hindsight-Fraymus- docker/docker-compose/ollama/install-openclaw.sh (PRs #1, #4).
#
# Usage:
#   ./install-openclaw.sh                    # install plugin + write config
#   ./install-openclaw.sh --config-only      # plugin already installed; only (re)write config
#   ./install-openclaw.sh --token-env        # store the key as an OpenClaw SecretRef to env FRAYMUS_MEMORY_API_KEY
#                                            # (gateway process must then have that env var); default stores it
#                                            # inline in the local openclaw.json (never in git)
# Env: FRAYMUS_MEMORY_URL, FRAYMUS_MEMORY_API_KEY, FRAYMUS_MEMORY_BANK, OPENCLAW_CONFIG
# Single-user bank: do not point a multi-user gateway at it without an isolation policy.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/client-env.sh
source "${SCRIPT_DIR}/lib/client-env.sh"
OPENCLAW_CONFIG="${OPENCLAW_CONFIG:-${HOME}/.openclaw/openclaw.json}"
CONFIG_ONLY=0; TOKEN_ENV=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --config-only) CONFIG_ONLY=1; shift ;;
    --token-env) TOKEN_ENV=1; shift ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done
command -v openclaw >/dev/null 2>&1 || { echo "openclaw CLI not found on PATH" >&2; exit 1; }
if [[ "${CONFIG_ONLY}" -eq 0 ]]; then
  # Official plugin is NOT on ClawHub; bare "hindsight" packages there are third-party.
  openclaw plugins install "npm:@vectorize-io/hindsight-openclaw" --force
fi
fm_backup "${OPENCLAW_CONFIG}"
"${PY}" "${SCRIPT_DIR}/lib/merge_json.py" --in-place "${OPENCLAW_CONFIG}" "${SCRIPT_DIR}/examples/openclaw.fraymus.json"
FM_TOKEN_INLINE=$(( 1 - TOKEN_ENV )) "${PY}" - "${OPENCLAW_CONFIG}" <<'PY'
import json, os, sys
from pathlib import Path
p = Path(sys.argv[1]).expanduser()
cfg = json.loads(p.read_text()) if p.exists() else {}
plugins = cfg.setdefault("plugins", {})
plugins.setdefault("slots", {})["memory"] = "hindsight-openclaw"
entry = plugins.setdefault("entries", {}).setdefault("hindsight-openclaw", {})
entry["enabled"] = True
c = entry.setdefault("config", {})
c["hindsightApiUrl"] = os.environ["FRAYMUS_MEMORY_URL"]
c["dynamicBankId"] = False
c["bankId"] = os.environ["FRAYMUS_MEMORY_BANK"]
for k in ("agentBankMap", "dynamicBankGranularity", "bankIdTemplate", "llmProvider", "llmApiKey"):
    c.pop(k, None)
key = os.environ.get("FRAYMUS_MEMORY_API_KEY", "")
if os.environ.get("FM_TOKEN_INLINE") == "1" and key:
    c["hindsightApiToken"] = key
p.write_text(json.dumps(cfg, indent=2) + "\n")
try:
    os.chmod(p, 0o600)
except OSError:
    pass
print(f"OpenClaw -> {c['hindsightApiUrl']} bank={c['bankId']} (static), token={'inline' if 'hindsightApiToken' in c else 'not inline'}")
PY
if [[ "${TOKEN_ENV}" -eq 1 ]]; then
  openclaw config set plugins.entries.hindsight-openclaw.config.hindsightApiToken --ref-source env --ref-id FRAYMUS_MEMORY_API_KEY
fi
echo "Done. Restart the OpenClaw gateway so the memory slot reloads."
