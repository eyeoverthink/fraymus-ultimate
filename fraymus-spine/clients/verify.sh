#!/usr/bin/env bash
# Smoke test fraymus-memory from this machine: health, auth enforced, retain -> recall on the shared bank.
# Usage: ./verify.sh                 # retain+recall a throwaway marker
#        ./verify.sh recall "query"  # recall only
#        ./verify.sh retain "text"   # retain only
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/client-env.sh
source "${SCRIPT_DIR}/lib/client-env.sh"
U="${FRAYMUS_MEMORY_URL}"; B="${FRAYMUS_MEMORY_BANK}"
auth=(-H "Authorization: Bearer ${FRAYMUS_MEMORY_API_KEY}")
echo "health: $(curl -s -m 10 -o /dev/null -w '%{http_code}' "$U/health")"
echo "no-auth recall (expect 401/403): $(curl -s -m 10 -o /dev/null -w '%{http_code}' -X POST "$U/v1/default/banks/$B/memories/recall" -H 'content-type: application/json' -d '{"query":"x"}')"
retain() { "${PY}" -c 'import json,sys; print(json.dumps({"async": False, "items": [{"content": sys.argv[1], "context": "fraymus-memory verify"}]}))' "$1" \
  | curl -s -m 180 -o /dev/null -w 'retain: %{http_code}\n' -X POST "$U/v1/default/banks/$B/memories" "${auth[@]}" -H 'content-type: application/json' --data-binary @-; }
recall() { "${PY}" -c 'import json,sys; print(json.dumps({"query": sys.argv[1]}))' "$1" \
  | curl -s -m 120 -X POST "$U/v1/default/banks/$B/memories/recall" "${auth[@]}" -H 'content-type: application/json' --data-binary @- \
  | "${PY}" -c 'import json,sys; d=json.load(sys.stdin); r=d.get("results",[]); print("recall hits:", len(r)); [print(" -", (x.get("text") or "")[:160]) for x in r[:5]]'; }
case "${1:-}" in
  retain) retain "$2" ;;
  recall) recall "$2" ;;
  *) m="fraymus-memory verify marker $(date +%s)"; retain "$m"; recall "$m" ;;
esac
