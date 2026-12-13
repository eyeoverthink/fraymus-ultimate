#!/usr/bin/env bash
# Run whichever client installers apply on this machine. Args are passed to each (e.g. --config-only).
set -uo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
rc=0
if command -v openclaw >/dev/null 2>&1; then "${SCRIPT_DIR}/install-openclaw.sh" "$@" || rc=1; else echo "skip OpenClaw (not installed)"; fi
if command -v claude >/dev/null 2>&1 || command -v codex >/dev/null 2>&1 || [[ -f "${HOME}/.hindsight/coding-agent.json" ]]; then
  "${SCRIPT_DIR}/install-coding-agents.sh" "$@" || rc=1; else echo "skip coding agents (none found)"; fi
if command -v hermes >/dev/null 2>&1; then "${SCRIPT_DIR}/install-hermes.sh" "$@" || rc=1; else echo "skip Hermes (not installed)"; fi
exit "$rc"
