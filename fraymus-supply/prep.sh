#!/usr/bin/env bash
# Prepare fraymus-supply: data folders, FileBrowser's db/settings FILES (Docker would otherwise create directories),
# and a mode-600 .env with a generated CODE_SERVER_PASSWORD if none exists (the value is never printed).
set -euo pipefail
cd "$(dirname "$0")"
UID_=${SUPPLY_UID:-1000}; GID_=${SUPPLY_GID:-1000}
mkdir -p data/gitea data/code-server data/uptime-kuma data/filebrowser workspace
[ -f data/filebrowser/filebrowser.db ] || touch data/filebrowser/filebrowser.db
[ -s data/filebrowser/settings.json ] || \
  echo '{"port":80,"baseURL":"","address":"","log":"stdout","database":"/database/filebrowser.db","root":"/srv"}' > data/filebrowser/settings.json
if [ ! -f .env ]; then
  cp .env.example .env
  PW=$(LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom | head -c 32 || true)
  sed -i.bak "s/^CODE_SERVER_PASSWORD=.*/CODE_SERVER_PASSWORD=$PW/" .env && rm -f .env.bak
  unset PW
  echo "created .env with a generated CODE_SERVER_PASSWORD (read it from .env; it is not printed)"
fi
chmod 600 .env
grep -q '^CODE_SERVER_PASSWORD=.\+' .env || { echo "Set CODE_SERVER_PASSWORD in .env"; exit 1; }
# FileBrowser runs as uid 1000 in current images; give it the db/settings files
if [ "$(id -u)" = 0 ]; then chown -R "$UID_:$GID_" data/filebrowser workspace 2>/dev/null || true; fi
echo "prep OK: data/ and workspace/ ready, .env mode $(stat -c %a .env 2>/dev/null || stat -f %Lp .env)"
