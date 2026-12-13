#!/usr/bin/env bash
# Wire Hermes -> fraymus-memory (local_external, bank "fraymus").
# Adapted from eyeoverthink/hindsight-Fraymus- install-hermes.sh, including the PR #5 fix
# (--enable, and memory.provider=hindsight, without which Hermes keeps its built-in memory).
#
# Usage: ./install-hermes.sh [--config-only]
# Env: FRAYMUS_MEMORY_URL, FRAYMUS_MEMORY_API_KEY, FRAYMUS_MEMORY_BANK, HERMES_HOME
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/client-env.sh
source "${SCRIPT_DIR}/lib/client-env.sh"
HERMES_HOME="${HERMES_HOME:-${HOME}/.hermes}"
HERMES_CONFIG="${HERMES_CONFIG:-${HERMES_HOME}/hindsight/config.json}"
CONFIG_ONLY=0
[[ "${1:-}" == "--config-only" ]] && CONFIG_ONLY=1
if [[ "${CONFIG_ONLY}" -eq 0 ]] && command -v hermes >/dev/null 2>&1; then
  hermes plugins install hindsight --enable || echo "WARN: hermes plugins install failed; continuing with config write" >&2
fi
mkdir -p "$(dirname "${HERMES_CONFIG}")"
fm_backup "${HERMES_CONFIG}"
"${PY}" "${SCRIPT_DIR}/lib/merge_json.py" --in-place "${HERMES_CONFIG}" "${SCRIPT_DIR}/examples/hermes.fraymus.json"
"${PY}" - "${HERMES_CONFIG}" <<'PY'
import json, os, sys
from pathlib import Path
p = Path(sys.argv[1]).expanduser()
d = json.loads(p.read_text()) if p.exists() else {}
d["mode"] = "local_external"
d["api_url"] = os.environ["FRAYMUS_MEMORY_URL"]
d["bank_id"] = os.environ["FRAYMUS_MEMORY_BANK"]
d.pop("llm_provider", None)
for k in ("bank_id_template", "additional_banks", "recall_additional_banks", "mirror_to_own_bank", "chats"):
    d.pop(k, None)
key = os.environ.get("FRAYMUS_MEMORY_API_KEY", "")
if key:
    d["api_key"] = key
p.write_text(json.dumps(d, indent=2) + "\n")
try:
    os.chmod(p, 0o600)
except OSError:
    pass
print(f"Hermes -> {d['api_url']} bank={d['bank_id']} key={'set' if key else 'missing'}")
PY
if command -v hermes >/dev/null 2>&1; then
  fm_backup "${HERMES_HOME}/config.yaml"
  hermes config set memory.provider hindsight || { echo "ERROR: run: hermes config set memory.provider hindsight" >&2; exit 1; }
else
  echo "Then activate the provider: hermes config set memory.provider hindsight"
fi
if [[ -f "${HERMES_HOME}/.env" ]] && grep -Eq '^[[:space:]]*(export[[:space:]]+)?HINDSIGHT_BANK_ID=.+' "${HERMES_HOME}/.env"; then
  echo "WARN: ${HERMES_HOME}/.env sets HINDSIGHT_BANK_ID, which overrides bank_id; remove it to share the fraymus bank." >&2
fi
echo "Done. Restart Hermes."
