# shellcheck shell=bash
# Shared settings for the fraymus-memory client installers.
# Loads a LOCAL env file (never committed) and maps it onto the names each client expects.
#
#   FRAYMUS_MEMORY_ENV      path of the local env file  (default ~/.config/fraymus-memory/env)
#   FRAYMUS_MEMORY_URL      Hindsight API base URL      (default http://127.0.0.1:8890)
#   FRAYMUS_MEMORY_API_KEY  Hindsight API key (= HINDSIGHT_API_KEY in fraymus-spine/.env); never echoed
#   FRAYMUS_MEMORY_BANK     shared bank                 (default fraymus)
#
# Repointing every client later (e.g. when NOMAD moves to the i9): change FRAYMUS_MEMORY_URL, re-run the installers.

FRAYMUS_MEMORY_ENV="${FRAYMUS_MEMORY_ENV:-${HOME}/.config/fraymus-memory/env}"
if [[ -f "${FRAYMUS_MEMORY_ENV}" ]]; then
  set -a
  # shellcheck disable=SC1090
  source "${FRAYMUS_MEMORY_ENV}"
  set +a
fi
FRAYMUS_MEMORY_URL="${FRAYMUS_MEMORY_URL:-http://127.0.0.1:8890}"
FRAYMUS_MEMORY_URL="${FRAYMUS_MEMORY_URL%/}"
FRAYMUS_MEMORY_BANK="${FRAYMUS_MEMORY_BANK:-fraymus}"
FRAYMUS_MEMORY_API_KEY="${FRAYMUS_MEMORY_API_KEY:-}"
export FRAYMUS_MEMORY_URL FRAYMUS_MEMORY_BANK FRAYMUS_MEMORY_API_KEY
if [[ -z "${FRAYMUS_MEMORY_API_KEY}" ]]; then
  echo "WARN: FRAYMUS_MEMORY_API_KEY is not set; fraymus-memory has auth on, so requests will get 401." >&2
  echo "      Put it in ${FRAYMUS_MEMORY_ENV} (chmod 600), never in git." >&2
fi

# Pick a Python that actually runs (on Windows, python3 can be a Microsoft Store stub).
PY=""
for c in python3 python py; do
  if command -v "$c" >/dev/null 2>&1 && "$c" -c "import sys" >/dev/null 2>&1; then PY="$(command -v "$c")"; break; fi
done
if [[ -z "${PY}" ]]; then echo "python3 is required" >&2; exit 1; fi

# Back up a config file next to itself as <file>.bak-YYYYMMDD-HHMMSS before editing it.
fm_backup() {
  local f="$1"
  if [[ -f "$f" ]]; then
    local b
    b="$f.bak-$(date +%Y%m%d-%H%M%S)"
    cp -p "$f" "$b"
    echo "Backed up $f -> $b"
  fi
}
