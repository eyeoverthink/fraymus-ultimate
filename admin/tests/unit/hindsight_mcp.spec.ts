/**
 * Fraymus Ultimate: the admin MCP client against a Hindsight-style server (Streamable HTTP, Bearer auth, SSE replies,
 * mcp-session-id required after initialize, 202 for notifications), as wired by fraymus-spine/wire-maestro-mcp.sh.
 * Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { discoverMcp, mcpToolHandlers, parseMcpConfig } from '../../app/utils/agent_tools/mcp_client.js'

const TOKEN = 'test-token-not-a-secret'
const TOOLS = ['retain', 'recall', 'reflect', 'delete_bank', 'clear_memories']

async function hindsightLike() {
  const seen: { auth?: string; session?: string; method?: string }[] = []
  const srv = http.createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const msg = JSON.parse(body || '{}')
      const auth = req.headers['authorization'] as string | undefined
      seen.push({ auth, session: req.headers['mcp-session-id'] as string | undefined, method: msg.method })
      if (auth !== `Bearer ${TOKEN}`) {
        res.writeHead(401, { 'content-type': 'application/json' })
        return res.end('{"error":"unauthorized"}')
      }
      if (msg.method !== 'initialize' && req.headers['mcp-session-id'] !== 'hs-1') {
        res.writeHead(400)
        return res.end('missing session')
      }
      if (msg.id === undefined) {
        res.writeHead(202)
        return res.end()
      }
      let result: unknown = {}
      if (msg.method === 'initialize')
        result = { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'hindsight-mcp-server', version: '1.3.2' } }
      else if (msg.method === 'tools/list')
        result = { tools: TOOLS.map((name) => ({ name, description: name, inputSchema: { type: 'object', properties: { query: { type: 'string' } } } })) }
      else if (msg.method === 'tools/call')
        result = { content: [{ type: 'text', text: JSON.stringify({ results: [{ text: `recalled for ${msg.params.arguments.query}` }] }) }] }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 'hs-1' })
      res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\n\n`)
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mcp/fraymus/`
  return { url, seen, close: () => new Promise<void>((r) => srv.close(() => r())) }
}

function cfg(url: string, headers?: Record<string, string>) {
  return parseMcpConfig({
    servers: {
      hindsight: {
        url,
        headers,
        allow: ['recall', 'reflect', 'retain'],
        readOnly: ['recall', 'delete_bank'],
        timeoutMs: 60000,
      },
    },
  })
}

test('hindsight config: trailing-slash bank URL kept, readOnly limited to the allowlist', () => {
  const { config, problems } = cfg('http://fraymus-memory:8888/mcp/fraymus/', { Authorization: 'Bearer x' })
  assert.deepEqual(problems, [])
  assert.equal(config.servers.hindsight.url, 'http://fraymus-memory:8888/mcp/fraymus/')
  assert.deepEqual(config.servers.hindsight.readOnly, ['recall'])
  assert.equal(config.servers.hindsight.timeoutMs, 60000)
})

test('hindsight: Bearer + session id + SSE -> allowed tools only, recall works', async () => {
  const s = await hindsightLike()
  try {
    const { config } = cfg(s.url, { Authorization: `Bearer ${TOKEN}` })
    const d = await discoverMcp(config)
    assert.equal(d.servers[0].available, true)
    assert.deepEqual(d.tools.map((t) => t.qualified).sort(), ['mcp__hindsight__recall', 'mcp__hindsight__reflect', 'mcp__hindsight__retain'])
    assert.equal(d.servers[0].hidden, 2) // delete_bank, clear_memories never offered
    const r = await mcpToolHandlers(config, d.tools)['mcp__hindsight__recall']({ query: 'pgvector' }, { signal: AbortSignal.timeout(5000) } as any)
    assert.equal(r.ok, true)
    assert.match(r.content, /recalled for pgvector/)
    assert.ok(s.seen.every((x) => x.auth === `Bearer ${TOKEN}`))
    assert.ok(s.seen.filter((x) => x.method !== 'initialize').every((x) => x.session === 'hs-1'))
  } finally {
    await s.close()
  }
})

test('hindsight: no or wrong token -> reported unavailable (HTTP 401), no tools offered', async () => {
  const s = await hindsightLike()
  try {
    for (const headers of [undefined, { Authorization: 'Bearer wrong' }]) {
      const d = await discoverMcp(cfg(s.url, headers).config)
      assert.equal(d.servers[0].available, false)
      assert.equal(d.servers[0].reason, 'HTTP 401')
      assert.equal(d.tools.length, 0)
    }
  } finally {
    await s.close()
  }
})
