/**
 * Fraymus Ultimate (stage 4): MCP client: NOMAD-owned config, per-server allowlist, namespaced tools, honest failure.
 * Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  discoverMcp,
  formatMcpResult,
  mcpToolHandlers,
  mcpToolSchemas,
  menderStatus,
  parseMcpConfig,
  parseRpcBody,
  qualifiedName,
} from '../../app/utils/agent_tools/mcp_client.js'

/** A tiny Streamable-HTTP MCP server: status (read only), restart (must never be offered), optional SSE replies. */
async function fakeServer(opts: { sse?: boolean } = {}) {
  const calls: string[] = []
  const srv = http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d))
    req.on('end', () => {
      const msg = JSON.parse(body)
      calls.push(msg.method)
      if (msg.id === undefined) return res.writeHead(202).end()
      let result: any
      if (msg.method === 'initialize')
        result = {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'fake' },
        }
      else if (msg.method === 'tools/list')
        result = {
          tools: [
            {
              name: 'status',
              description: 'Read-only status',
              inputSchema: { type: 'object', properties: {} },
            },
            {
              name: 'restart',
              description: 'Restarts things',
              inputSchema: { type: 'object', properties: {} },
            },
          ],
        }
      else if (msg.method === 'tools/call')
        result =
          msg.params.name === 'status'
            ? { content: [{ type: 'text', text: '{"healthy":true}' }] }
            : { content: [{ type: 'text', text: 'boom' }], isError: true }
      const reply = JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })
      if (opts.sse) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'mcp-session-id': 's1' })
        res.end(`event: message\ndata: ${reply}\n\n`)
      } else {
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 's1' })
        res.end(reply)
      }
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mcp`
  return { url, calls, close: () => new Promise<void>((r) => srv.close(() => r())) }
}

test('config: allowlist required, stdio refused, bad names and URLs dropped with reasons', () => {
  const { config, problems } = parseMcpConfig({
    servers: {
      'good': { url: 'http://127.0.0.1:1/mcp', allow: ['status'] },
      'noallow': { url: 'http://127.0.0.1:1/mcp' },
      'star': { url: 'http://127.0.0.1:1/mcp', allow: ['*'] },
      'stdio': { command: 'python', args: ['x.py'], allow: ['a'] },
      'bad name': { url: 'http://x', allow: ['a'] },
      'ftp': { url: 'ftp://x', allow: ['a'] },
      'off': { url: 'http://x', allow: ['a'], enabled: false },
    },
  })
  assert.deepEqual(Object.keys(config.servers), ['good'])
  assert.equal(problems.length, 5)
  assert.ok(problems.some((p) => /stdio servers are not run inside NOMAD/.test(p)))
  assert.ok(parseMcpConfig({}).problems.length === 1)
})

test('discovery offers only allowlisted tools, namespaced by server (JSON and SSE replies)', async () => {
  for (const sse of [false, true]) {
    const s = await fakeServer({ sse })
    try {
      const { config } = parseMcpConfig({
        servers: { mender: { url: s.url, allow: ['status', 'missing'] } },
      })
      const d = await discoverMcp(config)
      assert.equal(d.servers[0].available, true)
      assert.deepEqual(
        d.tools.map((t) => t.qualified),
        ['mcp__mender__status']
      )
      assert.equal(d.servers[0].hidden, 1) // restart is not offered
      assert.match(d.servers[0].reason ?? '', /missing/)
      assert.equal(mcpToolSchemas(d.tools)[0].function.name, 'mcp__mender__status')
      assert.ok(s.calls.includes('notifications/initialized'))
      const h = mcpToolHandlers(config, d.tools)
      assert.deepEqual(Object.keys(h), ['mcp__mender__status'])
      const r = await h.mcp__mender__status({}, {})
      assert.equal(r.ok, true)
      assert.match(JSON.parse(r.content).result, /healthy/)
    } finally {
      await s.close()
    }
  }
})

test('a server that is down is reported unavailable and offers no tools', async () => {
  const { config } = parseMcpConfig({
    servers: { gone: { url: 'http://127.0.0.1:9/mcp', allow: ['status'], timeoutMs: 1000 } },
  })
  const d = await discoverMcp(config)
  assert.equal(d.servers[0].available, false)
  assert.ok(d.servers[0].reason)
  assert.equal(d.tools.length, 0)
})

test('a call to a server that went down fails honestly', async () => {
  const s = await fakeServer()
  const { config } = parseMcpConfig({ servers: { m: { url: s.url, allow: ['status'] } } })
  const d = await discoverMcp(config)
  await s.close()
  const r = await mcpToolHandlers(config, d.tools).mcp__m__status({}, {})
  assert.equal(r.ok, false)
  assert.equal(JSON.parse(r.content).status, 'unavailable')
  assert.match(JSON.parse(r.content).message, /do not guess/)
})

test('helpers: names, event-stream parsing, error results', () => {
  assert.equal(qualifiedName('my-srv', 'do.thing'), 'mcp__my-srv__do_thing')
  assert.equal(parseRpcBody('data: {"id":2,"result":1}\n\n', 'text/event-stream', 2).result, 1)
  assert.throws(() => parseRpcBody('data: {"id":1}\n', 'text/event-stream', 2))
  const e = formatMcpResult('s', 't', { isError: true, content: [{ type: 'text', text: 'bad' }] })
  assert.equal(e.ok, false)
})

test('mender.status: not configured or not running -> available:false', async () => {
  assert.equal((await menderStatus(undefined)).available, false)
  const down = await menderStatus('http://127.0.0.1:9')
  assert.equal(down.available, false)
  const up = await menderStatus('http://m', async () => ({
    ok: true,
    json: async () => ({ ok: 1 }),
  }))
  assert.deepEqual(up, { available: true, status: { ok: 1 } })
})
