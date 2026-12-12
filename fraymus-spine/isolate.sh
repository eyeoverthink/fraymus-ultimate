#!/usr/bin/env bash
# Keep the Maestro sandbox network (fraymus_agent) from reaching fraymus-spine, including via published host ports
# (DNAT'd traffic is filtered in DOCKER-USER). Idempotent; Linux hosts with iptables only. Needs root.
set -u
docker network inspect fraymus_agent >/dev/null 2>&1 || { echo "fraymus_agent not present; nothing to fence"; exit 0; }
docker network inspect fraymus-spine >/dev/null 2>&1 || { echo "fraymus-spine not created yet (run docker compose up -d)"; exit 0; }
AG=$(docker network inspect fraymus_agent --format '{{(index .IPAM.Config 0).Subnet}}')
SN=$(docker network inspect fraymus-spine --format '{{(index .IPAM.Config 0).Subnet}}')
iptables -S DOCKER-USER | grep -- '--comment fraymus-spine' | sed 's/^-A /-D /' | while read -r r; do iptables $r; done
iptables -I DOCKER-USER -s "$AG" -d "$SN" -m conntrack --ctstate NEW -m comment --comment fraymus-spine -j DROP
echo "DOCKER-USER: drop $AG -> $SN (fraymus_agent -> fraymus-spine)"
# Never let a spine container join the sandbox network
for c in fraymus-litellm fraymus-pgvector fraymus-crawl4ai fraymus-browserless fraymus-memory; do
  if docker inspect "$c" --format '{{json .NetworkSettings.Networks}}' 2>/dev/null | grep -q '"fraymus_agent"'; then
    docker network disconnect fraymus_agent "$c" && echo "detached $c from fraymus_agent"
  fi
done
# Keep the admin's bridge to fraymus-memory (wire-maestro-mcp.sh) after an admin redeploy. The admin is not on
# fraymus_agent, and the DROP above still covers its fraymus-spine address.
if [ -n "${FRAYMUS_ADMIN_MEMORY_BRIDGE:-}" ] || grep -qs '"hindsight"' /opt/project-nomad/storage/mcp/servers.json; then
  if docker inspect nomad_admin >/dev/null 2>&1 && ! docker inspect nomad_admin --format '{{json .NetworkSettings.Networks}}' | grep -q '"fraymus-spine"'; then
    docker network connect fraymus-spine nomad_admin && echo "attached nomad_admin to fraymus-spine (Hindsight MCP bridge)"
  fi
fi
