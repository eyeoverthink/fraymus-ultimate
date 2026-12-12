#!/usr/bin/env bash
# fraymus-media: data folders + mode-600 .env with a generated SPEACHES_API_KEY (never printed).
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p data/comfyui/models data/comfyui/output data/comfyui/custom_nodes data/speaches data/jobs
umask 077
[ -f .env ] || cp .env.example .env
chmod 600 .env
if ! grep -q '^SPEACHES_API_KEY=..*' .env; then
  K=$(LC_ALL=C tr -dc 'a-f0-9' </dev/urandom | head -c 40 || true)
  sed -i.bak "s|^SPEACHES_API_KEY=.*|SPEACHES_API_KEY=$K|" .env && rm -f .env.bak; unset K
  echo "generated SPEACHES_API_KEY (in .env, not printed)"
fi
# Speaches runs as uid 1000 and must write its model cache
if [ "$(id -u)" = 0 ]; then chown -R "${MEDIA_UID:-1000}:${MEDIA_GID:-1000}" data/speaches data/jobs 2>/dev/null || true; fi
echo "prep OK"
