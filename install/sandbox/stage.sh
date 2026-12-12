#!/bin/bash
# Build + verify one capability stage of Maestro's sandbox, in order: stage.sh 1|2|3|4
set -uo pipefail
N="$1"; REPO=/root/nomad-uncage; WS=/root/fraymus-workspace; SB=$REPO/install/sandbox
COMPOSE="docker compose -f /opt/project-nomad/compose.yml -f $REPO/compose.agent-tools.yml"
cd "$SB" || exit 1
log() { echo; echo "######## $*"; }

seed() {
  install -d -o 65534 -g 65534 -m 0775 $WS/skills $WS/tools $WS/tools/bin $WS/tools/pylibs $WS/tools/npm-global \
    $WS/receipts $WS/schedules $WS/.tmp $WS/.verify
  install -d -o 65534 -g 65534 -m 0700 $WS/.secrets
  cp -r workspace/skills/. $WS/skills/; cp -r workspace/tools/. $WS/tools/; cp workspace/.secrets/.gitignore $WS/.secrets/
  cp verify/* $WS/.verify/
  [ -f $WS/AGENTS.md ] || install -o 65534 -g 65534 -m 0664 workspace/AGENTS.md $WS/AGENTS.md
  [ -f $WS/receipts/chain.jsonl ] || install -o 65534 -g 65534 -m 0664 /dev/null $WS/receipts/chain.jsonl
  chmod +x $WS/tools/*.py; chown -R 65534:65534 $WS/skills $WS/tools $WS/.verify $WS/.secrets
}

targets() {  # MySQL, Redis, admin by name and by IP, the admin's published port via the agent network's gateway
  ip() { docker inspect -f '{{(index .NetworkSettings.Networks "project-nomad_default").IPAddress}}' "$1" 2>/dev/null; }
  GW=$(docker network inspect fraymus_agent -f '{{(index .IPAM.Config 0).Gateway}}')
  APORT=$(docker port nomad_admin 2>/dev/null | grep -m1 -oE '[0-9]+$'); APORT=${APORT:-8080}
  python3 - "$(ip nomad_mysql)" "$(ip nomad_redis)" "$(ip nomad_admin)" "$GW" "$APORT" > $WS/.verify/targets.json <<'PY'
import json, sys
my, rd, ad, gw, ap = sys.argv[1:]
print(json.dumps([["mysql (name)", "nomad_mysql", 3306], ["mysql (ip)", my, 3306], ["redis (name)", "nomad_redis", 6379],
  ["redis (ip)", rd, 6379], ["admin (name)", "nomad_admin", 8080], ["admin (ip)", ad, 8080],
  ["admin published (gateway)", gw, int(ap)], ["mysql via gateway", gw, 3306], ["redis via gateway", gw, 6379]]))
PY
  chown 65534:65534 $WS/.verify/targets.json
}

live() {  # run the stage's verify script through Maestro's real run_shell
  docker cp run_live.mjs nomad_admin:/tmp/run_live.mjs >/dev/null
  docker exec nomad_admin node /tmp/run_live.mjs "sh /work/.verify/stage$1.sh 2>&1"
}

live_cmd() {
  docker cp run_live.mjs nomad_admin:/tmp/run_live.mjs >/dev/null
  docker exec nomad_admin node /tmp/run_live.mjs "$1"
}

build() {
  log "building fraymus-sandbox:stage$1"
  docker build --target stage$1 -t fraymus-sandbox:stage$1 -t fraymus-sandbox:tools . 2>&1 | tail -25
  [ "${PIPESTATUS[0]}" = 0 ] || { echo "BUILD FAILED stage$1"; exit 1; }
  docker images fraymus-sandbox:stage$1 --format '{{.Repository}}:{{.Tag}} {{.ID}} {{.Size}}'
}

case "$N" in
1)
  seed; targets
  # sandbox image + raised limits for Chromium / whisper threads (still capped), admin image with the new tool context
  ENVF=/opt/project-nomad/.env; [ -f $REPO/.env ] && grep -q AGENT_SANDBOX $REPO/.env && ENVF=$REPO/.env
  log "limits in $ENVF"; cp -n $ENVF $ENVF.bak-skills 2>/dev/null
  for kv in AGENT_SANDBOX_PIDS=512 AGENT_SANDBOX_MEMORY_MB=2048 AGENT_SANDBOX_FSIZE_MB=1024; do k=${kv%%=*}
    if grep -q "^$k=" $ENVF; then sed -i "s/^$k=.*/$kv/" $ENVF; else echo "$kv" >> $ENVF; fi; done
  grep -E '^(AGENT_|FRAYMUS_WORKSPACE)' $ENVF
  build 1
  log "building admin image fraymus-ultimate:agent-tools-skills"
  (cd $REPO && docker build -t fraymus-ultimate:agent-tools-skills . 2>&1 | tail -8; exit ${PIPESTATUS[0]}) || { echo ADMIN BUILD FAILED; exit 1; }
  log "recreate admin"
  $COMPOSE up -d admin 2>&1 | tail -5
  for i in $(seq 1 60); do [ "$(docker inspect -f '{{.State.Health.Status}}' nomad_admin)" = healthy ] && break; sleep 3; done
  docker inspect -f '{{.Config.Image}} {{.State.Health.Status}}' nomad_admin
  docker exec nomad_admin sh -c 'echo RUN_SHELL_IMAGE=$RUN_SHELL_IMAGE PYTHON_SANDBOX_IMAGE=$PYTHON_SANDBOX_IMAGE PIDS=$AGENT_SANDBOX_PIDS MEM=$AGENT_SANDBOX_MEMORY_MB; ls /var/run/docker.sock'
  log "stage 1 live verify"; live 1 ;;
2|3|4) seed; targets; build "$N"; log "stage $N live verify"; live "$N" ;;
A)
  # Maestro agent functions (@skill loading, read_skill, AGENTS.md, tool_healing): unit tests, admin rebuild, live test
  seed
  C=$REPO/compose.agent-tools.yml
  grep -q '^AGENT_SANDBOX_FSIZE_MB=' /opt/project-nomad/.env || echo AGENT_SANDBOX_FSIZE_MB=1024 >> /opt/project-nomad/.env
  grep -q 'AGENT_SANDBOX_FSIZE_MB' $C || sed -i 's#^\(\s*\)- AGENT_SANDBOX_PIDS=.*#&\n\1- AGENT_SANDBOX_FSIZE_MB=${AGENT_SANDBOX_FSIZE_MB:-32}#' $C
  grep -n 'AGENT_SANDBOX_FSIZE_MB' $C
  grep -q ':/fraymus-workspace' $C || sed -i 's#^\(\s*\)- /mnt/d/Models/fraymus:/gpu-lock#&\n\1\# Maestro: skills, AGENTS.md and the receipt chain the chat loads (same folder the sandbox gets at /work)\n\1- ${FRAYMUS_WORKSPACE:-/root/fraymus-workspace}:/fraymus-workspace#' $C
  grep -n -B1 ':/fraymus-workspace' $C
  log "unit tests (build stage)"
  (cd $REPO && docker build --target build -t fraymus-ultimate:agent-tools-skills-build . 2>&1 | tail -3; exit ${PIPESTATUS[0]}) || { echo BUILD-STAGE FAILED; exit 1; }
  docker run --rm -w /app fraymus-ultimate:agent-tools-skills-build node --import ts-node-maintained/register/esm --test \
    tests/unit/maestro_agent.spec.ts tests/unit/sandbox_env.spec.ts tests/unit/run_shell.spec.ts 2>&1 | grep -E '^(✔|✖|ℹ (tests|pass|fail))|not ok|Error' | head -40
  log "admin image"
  (cd $REPO && docker build -t fraymus-ultimate:agent-tools-skills . 2>&1 | tail -3; exit ${PIPESTATUS[0]}) || { echo ADMIN BUILD FAILED; exit 1; }
  $COMPOSE up -d admin 2>&1 | tail -3
  for i in $(seq 1 60); do [ "$(docker inspect -f '{{.State.Health.Status}}' nomad_admin)" = healthy ] && break; sleep 3; done
  docker inspect -f '{{.Config.Image}} {{.State.Health.Status}}' nomad_admin
  docker inspect nomad_admin --format '{{range .Mounts}}{{.Source}} -> {{.Destination}} {{.Mode}}{{"\n"}}{{end}}' | grep -i workspace
  log "live: compiled functions inside nomad_admin"
  docker cp maestro_live.mjs nomad_admin:/tmp/maestro_live.mjs >/dev/null
  docker exec nomad_admin node /tmp/maestro_live.mjs
  log "receipts verify (sandbox, via run_shell)"
  live_cmd 'python3 /work/tools/receipts.py verify && python3 /work/tools/receipts.py tail -n 3 | cut -c1-160' ;;
esac
