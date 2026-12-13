#!/usr/bin/env bash
# Wire coding agents (Claude Code, Codex, ...) -> fraymus-memory, self-hosted mode (NOT daemon: daemon embeds a
# private DB and splits the brain). Adapted from eyeoverthink/hindsight-Fraymus- install-coding-agents.sh.
#
# Usage:
#   ./install-coding-agents.sh                    # claude-code + codex
#   ./install-coding-agents.sh claude-code
#   ./install-coding-agents.sh --config-only      # hooks already installed; only repoint ~/.hindsight/coding-agent.json
# Env: FRAYMUS_MEMORY_URL, FRAYMUS_MEMORY_API_KEY, FRAYMUS_MEMORY_BANK, CODING_AGENT_CONFIG
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/client-env.sh
source "${SCRIPT_DIR}/lib/client-env.sh"
CODING_AGENT_CONFIG="${CODING_AGENT_CONFIG:-${HINDSIGHT_CONFIG:-${HOME}/.hindsight/coding-agent.json}}"
export HINDSIGHT_CONFIG="${CODING_AGENT_CONFIG}"
CONFIG_ONLY=0; HARNESSES=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --config-only) CONFIG_ONLY=1; shift ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    --*) echo "Unknown flag: $1" >&2; exit 2 ;;
    *) HARNESSES+=("$1"); shift ;;
  esac
done
[[ "${#HARNESSES[@]}" -eq 0 ]] && HARNESSES=(claude-code codex)
mkdir -p "$(dirname "${CODING_AGENT_CONFIG}")"
fm_backup "${CODING_AGENT_CONFIG}"
if [[ "${CONFIG_ONLY}" -eq 0 ]]; then
  command -v npx >/dev/null 2>&1 || { echo "npx not found; install Node.js first" >&2; exit 1; }
  for h in "${HARNESSES[@]}"; do
    npx --yes @vectorize-io/hindsight-coding-agents install "$h" --server self-hosted --api-url "${FRAYMUS_MEMORY_URL}"
  done
fi
"${PY}" "${SCRIPT_DIR}/lib/merge_json.py" --in-place "${CODING_AGENT_CONFIG}" "${SCRIPT_DIR}/examples/coding-agents.fraymus.json"
"${PY}" - "${CODING_AGENT_CONFIG}" <<'PY'
import json, os, sys
from pathlib import Path
p = Path(sys.argv[1]).expanduser()
d = json.loads(p.read_text()) if p.exists() else {}
d["serverMode"] = "self-hosted"
d["apiUrl"] = os.environ["FRAYMUS_MEMORY_URL"]
d["bankId"] = os.environ["FRAYMUS_MEMORY_BANK"]
d["dynamicBankId"] = False
d["manageBankConfig"] = False
for k in ("bankIdTemplate", "mapPathToBank", "banks"):
    d.pop(k, None)
key = os.environ.get("FRAYMUS_MEMORY_API_KEY", "")
if key:
    d["apiToken"] = key
p.write_text(json.dumps(d, indent=2) + "\n")
try:
    os.chmod(p, 0o600)
except OSError:
    pass
print(f"coding agents -> {d['apiUrl']} bank={d['bankId']} token={'set' if key else 'missing'}")
PY
echo "Done. New Claude Code / Codex sessions pick this up."
