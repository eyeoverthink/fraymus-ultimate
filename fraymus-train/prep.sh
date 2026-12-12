#!/usr/bin/env bash
# fraymus-train: data folders + mode-600 .env with a generated UNSLOTH_JUPYTER_PASSWORD (never printed).
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p data/work data/models
umask 077
[ -f .env ] || cp .env.example .env
chmod 600 .env
if ! grep -q '^UNSLOTH_JUPYTER_PASSWORD=..*' .env; then
  K=$(LC_ALL=C tr -dc 'a-f0-9' </dev/urandom | head -c 32 || true)
  sed -i.bak "s|^UNSLOTH_JUPYTER_PASSWORD=.*|UNSLOTH_JUPYTER_PASSWORD=$K|" .env && rm -f .env.bak; unset K
  echo "generated UNSLOTH_JUPYTER_PASSWORD (in .env, not printed)"
fi
echo "prep OK"
