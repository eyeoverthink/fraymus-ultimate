#!/usr/bin/env node
// fraymus mcp: zero-dependency stdio MCP server (JSON-RPC 2.0, newline-delimited) that relays to the FRAYMUS Mirror
// bridge at $FRAYMUS_URL/api/mirror/mcp (default http://localhost:8085). The grant is read from
// $FRAYMUS_MCP_GRANT_FILE (the JSON POST /api/mirror/grant returned) and sent as the x-fraymus-grant header; the CLI
// never mints or widens a grant, and calls without one come back BLOCKED.
//
//   Claude Code:  claude mcp add fraymus -e FRAYMUS_MCP_GRANT_FILE=$HOME/.fraymus/grant.json -- node tools/fraymus-mcp.mjs
//   Codex:        [mcp_servers.fraymus] command = "node", args = ["tools/fraymus-mcp.mjs"]
//   Hermes/OpenClaw: any stdio MCP client config with the same command.
//   Get a grant:  curl -s -X POST http://localhost:8085/api/mirror/grant -H 'content-type: application/json' \
//                   -H "authorization: Bearer $FRAYMUS_MIRROR_OPERATOR_TOKEN" \
//                   -d '{"scopes":["read"]}' > ~/.fraymus/grant.json && chmod 600 ~/.fraymus/grant.json
//   (Token falls back to APP_KEY when FRAYMUS_MIRROR_OPERATOR_TOKEN is unset.)
import { readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const BASE = (process.env.FRAYMUS_URL || 'http://localhost:8085').replace(/\/+$/, '')
const ENDPOINT = `${BASE}/api/mirror/mcp`

function grantHeader() {
  const f = process.env.FRAYMUS_MCP_GRANT_FILE
  if (!f) return null
  try {
    const j = JSON.parse(readFileSync(f, 'utf8'))
    return Buffer.from(JSON.stringify(j.grant ?? j)).toString('base64')
  } catch (e) {
    process.stderr.write(`fraymus-mcp: cannot read grant file (${e.message}); calls will be BLOCKED\n`)
    return null
  }
}

async function relay(line) {
  let id = null
  try { id = JSON.parse(line)?.id ?? null } catch { /* the server answers the parse error */ }
  try {
    const headers = { 'content-type': 'application/json', accept: 'application/json' }
    const g = grantHeader()
    if (g) headers['x-fraymus-grant'] = g
    const r = await fetch(ENDPOINT, { method: 'POST', headers, body: line })
    if (r.status === 202 || r.status === 204) return
    const text = await r.text()
    if (text.trim()) process.stdout.write(text.trim() + '\n')
  } catch (e) {
    if (id !== null) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32603, message: `FRAYMUS NOT CONNECTED: ${ENDPOINT} (${e.message})` } }) + '\n')
  }
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  process.stdout.write('fraymus mcp: stdio MCP relay to ' + ENDPOINT + ' (env FRAYMUS_URL, FRAYMUS_MCP_GRANT_FILE)\n')
  process.exit(0)
}
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
let chain = Promise.resolve()
rl.on('line', (line) => { if (line.trim()) chain = chain.then(() => relay(line)) })
rl.on('close', () => { chain.then(() => process.exit(0)) })
