#!/usr/bin/env bash
# Keep the Maestro sandbox network (fraymus_agent) from reaching fraymus-supply, including via published host
# ports (DNAT'd traffic is filtered in DOCKER-USER). Idempotent; Linux hosts with iptables only. Needs root.
set -u
docker network inspect fraymus_agent >/dev/null 2>&1 || { echo "fraymus_agent not present; nothing to fence"; exit 0; }
docker network inspect fraymus-supply >/dev/null 2>&1 || { echo "fraymus-supply not created yet (run docker compose up -d)"; exit 0; }
AG=$(docker network inspect fraymus_agent --format '{{(index .IPAM.Config 0).Subnet}}')
SN=$(docker network inspect fraymus-supply --format '{{(index .IPAM.Config 0).Subnet}}')
iptables -S DOCKER-USER | grep -- '--comment fraymus-supply' | sed 's/^-A /-D /' | while read -r r; do iptables $r; done
iptables -I DOCKER-USER -s "$AG" -d "$SN" -m conntrack --ctstate NEW -m comment --comment fraymus-supply -j DROP
echo "DOCKER-USER: drop $AG -> $SN (fraymus_agent -> fraymus-supply)"
# Never let a supply container join the sandbox network
for c in fraymus-gitea fraymus-code-server fraymus-uptime-kuma fraymus-filebrowser fraymus-excalidraw; do
  if docker inspect "$c" --format '{{json .NetworkSettings.Networks}}' 2>/dev/null | grep -q '"fraymus_agent"'; then
    docker network disconnect fraymus_agent "$c" && echo "detached $c from fraymus_agent"
  fi
done
