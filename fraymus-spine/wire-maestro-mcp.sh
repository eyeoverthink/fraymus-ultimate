#!/usr/bin/env bash
# Wire Hindsight's MCP endpoint (fraymus-memory, bank "fraymus" by default) into Fraymus Ultimate's admin-side MCP
# config, so Maestro gets mcp__hindsight__recall / retain / reflect as admin tools.
#
# The MCP token is read from ./.env (HINDSIGHT_API_MCP_AUTH_TOKEN) and written ONLY to NOMAD's own MCP config
# (${NOMAD_STORAGE}/mcp/servers.json, mode 600, root). It is never printed, never passed on a command line and never
# put in the Maestro workspace (/root/fraymus-workspace is mounted into the sandbox).
#
# Network: the admin container (nomad_admin) is attached to the fraymus-spine network so it can reach
# fraymus-memory:8888. The admin is NOT on fraymus_agent, and fraymus_agent -> fraymus-spine stays dropped by
# isolate.sh, so the sandbox still cannot reach Hindsight. Idempotent; run as root on the Docker host.
set -euo pipefail
cd "$(dirname "$0")"
NOMAD_STORAGE=${NOMAD_STORAGE:-/opt/project-nomad/storage}
ADMIN_CONTAINER=${ADMIN_CONTAINER:-nomad_admin}
BANK=${HINDSIGHT_MCP_BANK:-fraymus}
CFG="$NOMAD_STORAGE/mcp/servers.json"
[ -f .env ] || { echo "no .env here; run ./prep.sh first" >&2; exit 1; }
HINDSIGHT_MCP_TOKEN=$(grep -E '^HINDSIGHT_API_MCP_AUTH_TOKEN=' .env | tail -1 | cut -d= -f2- | tr -d '"\r' || true)
[ -n "$HINDSIGHT_MCP_TOKEN" ] || { echo "HINDSIGHT_API_MCP_AUTH_TOKEN is empty in .env; run ./prep.sh" >&2; exit 1; }
export HINDSIGHT_MCP_TOKEN BANK CFG

# 1. network bridge admin -> fraymus-memory (never fraymus_agent)
if docker inspect "$ADMIN_CONTAINER" >/dev/null 2>&1 && docker network inspect fraymus-spine >/dev/null 2>&1; then
  if ! docker inspect "$ADMIN_CONTAINER" --format '{{json .NetworkSettings.Networks}}' | grep -q '"fraymus-spine"'; then
    docker network connect fraymus-spine "$ADMIN_CONTAINER" && echo "attached $ADMIN_CONTAINER to fraymus-spine"
  else
    echo "$ADMIN_CONTAINER already on fraymus-spine"
  fi
else
  echo "warning: $ADMIN_CONTAINER or the fraymus-spine network is missing; config written anyway" >&2
fi

# 2. merge the "hindsight" entry into NOMAD's MCP config (atomic, mode 600)
mkdir -p "$(dirname "$CFG")"
umask 077
python3 - <<'PY'
import json, os, tempfile
cfg = os.environ["CFG"]
try:
    with open(cfg) as f:
        data = json.load(f)
except FileNotFoundError:
    data = {}
if not isinstance(data, dict):
    raise SystemExit("servers.json is not a JSON object; not touching it")
servers = data.setdefault("servers", {})
servers["hindsight"] = {
    "url": "http://fraymus-memory:8888/mcp/%s/" % os.environ["BANK"],
    "description": "Hindsight shared long-term memory (bank %s): retain, recall, reflect" % os.environ["BANK"],
    "headers": {"Authorization": "Bearer " + os.environ["HINDSIGHT_MCP_TOKEN"]},
    "allow": ["recall", "reflect", "retain", "sync_retain", "list_memories", "get_memory",
              "list_mental_models", "search_mental_models", "get_mental_model", "list_tags", "get_bank"],
    "readOnly": ["recall", "list_memories", "get_memory", "list_mental_models", "search_mental_models",
                 "get_mental_model", "list_tags", "get_bank"],
    "timeoutMs": 60000,
}
d = os.path.dirname(cfg)
fd, tmp = tempfile.mkstemp(dir=d, prefix=".servers.", suffix=".json")
with os.fdopen(fd, "w") as f:
    json.dump(data, f, indent=2)
    f.write("\n")
os.chmod(tmp, 0o600)
os.replace(tmp, cfg)
print("hindsight MCP entry written to %s (mode 600; token not shown); servers: %s" % (cfg, ", ".join(sorted(servers))))
PY
chmod 600 "$CFG"
echo "the admin picks it up within 60 s (or GET /api/agent/status?force=1)"
