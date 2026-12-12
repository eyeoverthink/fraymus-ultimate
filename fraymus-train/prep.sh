#!/usr/bin/env bash
# fraymus-train: data folders + mode-600 .env with generated UNSLOTH_JUPYTER_PASSWORD / UNSLOTH_STUDIO_PASSWORD (never printed).
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p data/work data/models
umask 077
[ -f .env ] || cp .env.example .env
chmod 600 .env
gen() { LC_ALL=C tr -dc 'a-f0-9' </dev/urandom | head -c 32 || true; }
for v in UNSLOTH_JUPYTER_PASSWORD UNSLOTH_STUDIO_PASSWORD; do
  grep -q "^$v=" .env || echo "$v=" >> .env
  if ! grep -q "^$v=..*" .env; then
    K=$(gen); sed -i.bak "s|^$v=.*|$v=$K|" .env && rm -f .env.bak; unset K
    echo "generated $v (in .env, not printed)"
  fi
done
mkdir -p data/cache
echo "prep OK"
