#!/bin/sh
# vercel, scoped: uses VERCEL_TOKEN from the env or /work/.secrets/vercel_token (mode 600). Never echoes it.
TOKEN_FILE="${FRAYMUS_VERCEL_TOKEN_FILE:-/work/.secrets/vercel_token}"
if [ -z "$VERCEL_TOKEN" ] && [ -r "$TOKEN_FILE" ]; then VERCEL_TOKEN="$(tr -d ' \r\n' < "$TOKEN_FILE")"; fi
if [ -n "$VERCEL_TOKEN" ]; then export VERCEL_TOKEN; exec vercel --token "$VERCEL_TOKEN" "$@"; fi
exec vercel "$@"
