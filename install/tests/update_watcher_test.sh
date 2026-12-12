#!/bin/bash
#
# update_watcher_test.sh
#
# Tests for install/sidecar-updater/update-watcher.sh: the stock update sequence must be unchanged when no compose
# overlay is configured, and an overlay (NOMAD_EXTRA_COMPOSE_FILES or the extra entries of COMPOSE_FILE in .env) must be
# kept on stop/rm/up, left out of pull, retagged to the overlay's local image name, and checked before anything changes.
# The watcher is sourced and "docker" is a stub that records its arguments: no root, Docker or network needed.
#
# Usage:  bash install/tests/update_watcher_test.sh   (needs jq)
# Exit codes: 0 all passed, 1 one or more failed (each printed as "not ok - ...")

# The sourced watcher runs its snapshot/prune helpers in subshells, so their docker calls are not recorded here.
# shellcheck disable=SC2329
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WATCHER="${SCRIPT_DIR}/../sidecar-updater/update-watcher.sh"
failures=0

pass() { printf 'ok - %s\n' "$1"; }
fail() { printf 'not ok - %s\n' "$1"; failures=$((failures + 1)); }
assert_eq() { # description expected actual
  if [[ "$2" == "$3" ]]; then pass "$1"; else fail "$1"; printf '  expected:\n%s\n  actual:\n%s\n' "$2" "$3"; fi
}

if ! command -v jq >/dev/null; then echo "jq is required"; exit 1; fi
# shellcheck source=install/sidecar-updater/update-watcher.sh
source "$WATCHER"

sleep() { :; }
CALLS=""
OVERLAY_IMAGE="fraymus-ultimate:agent-tools-skills"
docker() {
  CALLS+="docker $*"$'\n'
  if [[ " $* " == *" config --format json "* ]]; then
    if [[ "$*" == *"agent-tools.yml"* ]]; then echo "{\"services\":{\"admin\":{\"image\":\"$OVERLAY_IMAGE\"}}}"
    else echo '{"services":{"admin":{"image":"ghcr.io/eyeoverthink/fraymus-ultimate:1.7.1"}}}'; fi
  fi
  return 0
}

new_env() { # a fake /opt/project-nomad with a compose.yml and an overlay file
  DIR=$(mktemp -d)
  mkdir -p "$DIR/ovl"
  printf 'services:\n  admin:\n    image: ghcr.io/eyeoverthink/fraymus-ultimate:latest\n' > "$DIR/compose.yml"
  : > "$DIR/ovl/compose.agent-tools.yml"
  COMPOSE_FILE="$DIR/compose.yml"; SHARED_DIR="$DIR"; LOG_FILE="$DIR/log"; STATUS_FILE="$DIR/status"
  unset NOMAD_EXTRA_COMPOSE_FILES
  CALLS=""
}

# 1. no overlay: the stock command sequence, unchanged
new_env
perform_update "1.7.1" >/dev/null 2>&1; rc=$?
base="docker compose -p project-nomad -f $COMPOSE_FILE"
expected="${base} pull
$(for s in admin mysql redis dozzle; do printf '%s\n%s\n%s\n' "${base} stop $s" "${base} rm -f $s" "${base} up -d --no-deps $s"; done)"
assert_eq "no overlay: update succeeds" "0" "$rc"
assert_eq "no overlay: compose commands are exactly the stock sequence" "$expected" "$(grep '^docker compose' <<<"$CALLS")"
assert_eq "no overlay: nothing tagged" "0" "$(grep -c '^docker tag' <<<"$CALLS")"
assert_eq "no overlay: tag rewritten in compose.yml" "image: ghcr.io/eyeoverthink/fraymus-ultimate:1.7.1" "$(grep image: "$COMPOSE_FILE" | sed 's/^ *//')"

# 2. overlay from NOMAD_EXTRA_COMPOSE_FILES
new_env
OVL="$DIR/ovl/compose.agent-tools.yml"
base="docker compose -p project-nomad -f $COMPOSE_FILE"
export NOMAD_EXTRA_COMPOSE_FILES="$OVL"
perform_update "1.7.1" >/dev/null 2>&1; rc=$?
assert_eq "overlay: update succeeds" "0" "$rc"
assert_eq "overlay: pull uses compose.yml only" "1" "$(grep -cxF "${base} pull" <<<"$CALLS")"
assert_eq "overlay: image tagged with the overlay's local name" "1" "$(grep -cxF "docker tag ghcr.io/eyeoverthink/fraymus-ultimate:1.7.1 $OVERLAY_IMAGE" <<<"$CALLS")"
assert_eq "overlay: stop/rm/up keep the overlay for all four services" "12" "$(grep -cE "^docker compose -p project-nomad -f $COMPOSE_FILE -f $OVL (stop|rm -f|up -d --no-deps) " <<<"$CALLS")"
assert_eq "overlay: no stop/rm/up without it" "0" "$(grep -E ' (stop|rm -f|up -d --no-deps) ' <<<"$CALLS" | grep -cvF -- "-f $OVL")"
tag_line=$(grep -nF "docker tag " <<<"$CALLS" | head -1 | cut -d: -f1); first_stop=$(grep -nE " stop admin$" <<<"$CALLS" | head -1 | cut -d: -f1)
if [[ -n "$tag_line" && -n "$first_stop" && "$tag_line" -lt "$first_stop" ]]; then pass "overlay: retag happens before admin is recreated"; else fail "overlay: retag happens before admin is recreated"; fi

# 3. overlay not readable in the container: fail before changing anything
new_env
export NOMAD_EXTRA_COMPOSE_FILES="$DIR/not-mounted/compose.agent-tools.yml"
before=$(cat "$COMPOSE_FILE")
perform_update "1.7.1" >/dev/null 2>&1; rc=$?
assert_eq "missing overlay: update fails" "1" "$rc"
assert_eq "missing overlay: compose.yml untouched" "$before" "$(cat "$COMPOSE_FILE")"
assert_eq "missing overlay: no docker call at all" "0" "$(grep -c '^docker' <<<"$CALLS")"
assert_eq "missing overlay: status is error" "error" "$(jq -r .stage "$STATUS_FILE")"

# 4. configuration sources
new_env
printf 'FOO=1\nCOMPOSE_PROJECT_NAME=project-nomad\nCOMPOSE_FILE=compose.yml:%s\n' "$DIR/ovl/compose.agent-tools.yml" > "$DIR/.env"
resolve_extra_compose_files
assert_eq "COMPOSE_FILE in .env: only the overlay is extra" "$DIR/ovl/compose.agent-tools.yml" "${EXTRA_COMPOSE_FILES[*]}"
printf 'NOMAD_EXTRA_COMPOSE_FILES="%s"\n' "$DIR/a.yml:$DIR/b.yml" >> "$DIR/.env"
resolve_extra_compose_files
assert_eq "NOMAD_EXTRA_COMPOSE_FILES in .env wins, quotes stripped, order kept" "$DIR/a.yml $DIR/b.yml" "${EXTRA_COMPOSE_FILES[*]}"
export NOMAD_EXTRA_COMPOSE_FILES="$DIR/c.yml"
resolve_extra_compose_files
assert_eq "container env wins over .env" "$DIR/c.yml" "${EXTRA_COMPOSE_FILES[*]}"
unset NOMAD_EXTRA_COMPOSE_FILES
: > "$DIR/.env"
resolve_extra_compose_files
assert_eq "empty .env: no overlay" "0" "${#EXTRA_COMPOSE_FILES[@]}"
assert_eq "empty .env: stock compose args" "-p project-nomad -f $COMPOSE_FILE" "${COMPOSE_ARGS[*]}"

if (( failures > 0 )); then printf '\n%d test(s) failed\n' "$failures"; exit 1; fi
printf '\nall tests passed\n'
