import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createMirror } from '../../app/utils/fraymus_mirror/index.js'
import { ReceiptChain } from '../../app/utils/fraymus_mirror/receipts.js'
import { Store } from '../../app/utils/fraymus_mirror/store.js'
import { SKILL_NAMESPACES } from '../../app/utils/fraymus_mirror/skill_contract.js'
import { McpBridge, JSONRPC_ERRORS, MCP_GRANT_META_KEY, parseGrant, skillIdFor, toolNameFor } from '../../app/utils/fraymus_mirror/mcp_bridge.js'

async function setup() {
  const dir = await mkdtemp(path.join(tmpdir(), 'mcp-'))
  const chainFile = path.join(dir, 'chain.jsonl')
  await writeFile(chainFile, '')
  const execCalls: string[] = []
  const m = createMirror({
    store: new Store(dir),
    chain: new ReceiptChain(chainFile),
    fetchImpl: async () => { throw new Error('ECONNREFUSED') },
    exec: async (cmd: string) => (execCalls.push(cmd), { stdout: 'hi\n', stderr: '', exit: 0, timedOut: false }),
    research: { search: async () => [], fetchPage: async (url: string) => ({ ok: true, url, title: 't', text: 'x' }) },
    media: { tts: async () => ({ ok: true, wav: new Uint8Array([1]), engine: 'piper' }), diffusionModels: async () => null },
  })
  return { m, bridge: new McpBridge(m.dispatcher, { version: 'test' }), execCalls }
}

test('initialize: JSON-RPC 2.0 result with tools capability and negotiated protocol version', async () => {
  const { bridge } = await setup()
  const r: any = await bridge.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } } })
  assert.equal(r.jsonrpc, '2.0'); assert.equal(r.id, 1)
  assert.equal(r.result.protocolVersion, '2025-03-26')
  assert.deepEqual(r.result.capabilities, { tools: { listChanged: false } })
  assert.equal(r.result.serverInfo.name, 'fraymus-mirror')
  const unknown: any = await bridge.handle({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } })
  assert.equal(unknown.result.protocolVersion, '2025-06-18')
  assert.equal(await bridge.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null, 'notifications get no reply')
})

test('tools/list: every skill as an MCP tool, all 12 namespaces, valid names and schemas', async () => {
  const { bridge, m } = await setup()
  const r: any = await bridge.handle({ jsonrpc: '2.0', id: 'a', method: 'tools/list' })
  const tools = r.result.tools
  assert.equal(tools.length, m.dispatcher.list().length)
  for (const t of tools) {
    assert.match(t.name, /^[a-zA-Z0-9_-]{1,64}$/)
    assert.equal(t.inputSchema.type, 'object')
    assert.match(t.description, /requires grant scopes/)
  }
  const ns = new Set(tools.map((t: any) => skillIdFor(t.name).split('.')[0]))
  assert.deepEqual([...ns].sort(), [...SKILL_NAMESPACES].sort())
  assert.equal(toolNameFor('model_hub.catalog'), 'model_hub__catalog')
  assert.equal(tools.find((t: any) => t.name === 'model_hub__catalog').annotations.readOnlyHint, true)
})

test('tools/call allowed with a signed grant (OK + receipt)', async () => {
  const { bridge, m } = await setup()
  const { grant } = await m.issueGrant(['read'])
  const r: any = await bridge.handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'model_hub__catalog', arguments: {}, _meta: { [MCP_GRANT_META_KEY]: grant } } })
  assert.equal(r.result.isError, false)
  assert.equal(r.result.structuredContent.status, 'OK')
  assert.match(r.result.structuredContent.receipt, /^[0-9a-f]{64}$/)
  assert.equal(r.result.content[0].type, 'text')
  // grant from transport context (HTTP header / CLI grant file) works the same
  const viaCtx: any = await bridge.handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'model_hub__catalog', arguments: {} } }, { grant })
  assert.equal(viaCtx.result.structuredContent.status, 'OK')
  assert.deepEqual(parseGrant(Buffer.from(JSON.stringify({ grant, receipt: 'x' })).toString('base64')), grant)
})

test('tools/call blocked without a grant, with a forged grant, and with a missing scope; nothing executes', async () => {
  const { bridge, m, execCalls } = await setup()
  const none: any = await bridge.handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'model_hub__catalog', arguments: {} } })
  assert.equal(none.result.isError, true)
  assert.equal(none.result.structuredContent.status, 'BLOCKED')
  assert.match(none.result.content[0].text, /no permission grant/)
  assert.match(none.result.structuredContent.receipt, /^[0-9a-f]{64}$/, 'refusals are receipted')
  const { grant } = await m.issueGrant(['read'])
  const forged: any = await bridge.handle({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'model_hub__catalog', arguments: {}, _meta: { [MCP_GRANT_META_KEY]: { ...grant, scopes: ['read', 'exec'] } } } })
  assert.equal(forged.result.structuredContent.status, 'BLOCKED'); assert.match(forged.result.content[0].text, /bad grant signature/)
  const { handoff } = await m.sva.sign({ code: 'echo hi', approved: true, approver: 'v' })
  const scope: any = await bridge.handle({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'sandbox_exec__run', arguments: { handoff }, _meta: { [MCP_GRANT_META_KEY]: grant } } })
  assert.equal(scope.result.structuredContent.status, 'BLOCKED'); assert.match(scope.result.content[0].text, /missing scope: exec/)
  assert.equal(execCalls.length, 0, 'nothing ran')
  const { grant: execGrant } = await m.issueGrant(['exec'])
  const okRun: any = await bridge.handle({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'sandbox_exec__run', arguments: { handoff }, _meta: { [MCP_GRANT_META_KEY]: execGrant } } })
  assert.equal(okRun.result.structuredContent.status, 'OK'); assert.equal(execCalls.length, 1, 'runs only with grant + signed handoff')
})

test('JSON-RPC errors: parse, invalid request, unknown method, unknown tool, batch', async () => {
  const { bridge } = await setup()
  assert.equal(((await bridge.handleText('{nope')) as any).error.code, JSONRPC_ERRORS.PARSE)
  assert.equal(((await bridge.handle({ id: 1, method: 'x' })) as any).error.code, JSONRPC_ERRORS.INVALID_REQUEST)
  assert.equal(((await bridge.handle({ jsonrpc: '2.0', id: 1, method: 'resources/list' })) as any).error.code, JSONRPC_ERRORS.METHOD_NOT_FOUND)
  assert.equal(((await bridge.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'nope__x' } })) as any).error.code, JSONRPC_ERRORS.INVALID_PARAMS)
  const batch: any = await bridge.handle([{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }])
  assert.equal(batch.length, 2)
})
