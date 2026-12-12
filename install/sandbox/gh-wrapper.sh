#!/bin/sh
# gh, scoped: the ONLY credential it ever uses is /work/.secrets/gh_token (a fine-grained PAT Vaughn drops there,
# mode 600). Host credentials are never mounted into the sandbox. The token is never echoed.
TOKEN_FILE="${FRAYMUS_GH_TOKEN_FILE:-/work/.secrets/gh_token}"
unset GITHUB_TOKEN GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN
if [ -z "$GH_TOKEN" ] && [ -f "$TOKEN_FILE" ] && [ -r "$TOKEN_FILE" ]; then
  GH_TOKEN="$(tr -d ' \r\n' < "$TOKEN_FILE")"
  [ -n "$GH_TOKEN" ] && export GH_TOKEN
fi
exec /usr/bin/gh "$@"
