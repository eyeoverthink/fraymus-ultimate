import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compactSchema, parseMcpTrim, trimMcpSetup } from '../../app/utils/agent_tools/mcp_trim.js'
import { parseContextOverrides } from '../../app/utils/context_window.js'

const mk = (server: string, name: string) => ({ server, name, qualified: 'mcp__' + server + '__' + name })
const schema = (qualified: string) => ({
  type: 'function',
  function: {
    name: qualified,
    description: '[MCP server] Store information in memory. This second sentence is long and should be dropped. ' + 'x'.repeat(300),
    parameters: {
      type: 'object',
      title: 'Args',
      additionalProperties: false,
      properties: { content: { type: 'string', description: 'The thing to remember. '.repeat(20), default: '' } },
      required: ['content'],
    },
  },
})
const setup = () => {
  const tools = [mk('hindsight', 'recall'), mk('hindsight', 'retain'), mk('hindsight', 'reflect'), mk('http-lab', 'run_curl')]
  return {
    tools,
    schemas: tools.map((t) => schema(t.qualified)),
    handlers: Object.fromEntries(tools.map((t) => [t.qualified, async () => ({})])),
    down: [],
  }
}

test('mcp trim: parses the setting', () => {
  assert.deepEqual(parseMcpTrim(undefined), [])
  assert.deepEqual(parseMcpTrim('off'), [])
  assert.deepEqual(parseMcpTrim(''), [])
  const r = parseMcpTrim('hindsight=recall+retain; http-lab=none')
  assert.equal(r.length, 2)
  assert.deepEqual([...(r[0].keep as Set<string>)], ['recall', 'retain'])
  assert.equal(r[1].keep, 'none')
})

test('mcp trim: keeps only the listed tools of a listed server, leaves other servers, schemas and handlers together', () => {
  const m = setup()
  const out = trimMcpSetup(m, { AGENT_MCP_TRIM: 'hindsight=recall+retain' } as any)
  assert.deepEqual(out.tools.map((t) => t.qualified), ['mcp__hindsight__recall', 'mcp__hindsight__retain', 'mcp__http-lab__run_curl'])
  assert.deepEqual(out.schemas.map((s) => s.function.name), out.tools.map((t) => t.qualified))
  assert.deepEqual(Object.keys(out.handlers), out.tools.map((t) => t.qualified))
  assert.equal(m.tools.length, 4, 'input is not mutated')
  assert.equal(trimMcpSetup(m, { AGENT_MCP_TRIM: 'http-lab=none' } as any).tools.some((t) => t.server === 'http-lab'), false)
})

test('mcp trim: unset or off changes nothing (it can be turned back on)', () => {
  const m = setup()
  assert.equal(trimMcpSetup(m, {} as any), m)
  assert.equal(trimMcpSetup(m, { AGENT_MCP_TRIM: 'off', AGENT_MCP_COMPACT: '0' } as any), m)
})

test('mcp compact: shorter descriptions, same names, types and required', () => {
  const s = schema('mcp__hindsight__retain')
  const c = compactSchema(s)
  assert.equal(c.function.name, s.function.name)
  assert.ok(JSON.stringify(c).length < JSON.stringify(s).length / 2)
  assert.match(c.function.description, /^\[MCP server\] Store information in memory\.$/)
  assert.equal(c.function.parameters.properties.content.type, 'string')
  assert.deepEqual(c.function.parameters.required, ['content'])
  assert.ok(!('additionalProperties' in c.function.parameters) && !('title' in c.function.parameters))
  const out = trimMcpSetup(setup(), { AGENT_MCP_COMPACT: '1' } as any)
  assert.equal(out.tools.length, 4)
  assert.ok(JSON.stringify(out.schemas).length < JSON.stringify(setup().schemas).length / 2)
})

test('context overrides: the shipped compose value parses to 16384 / 8192 / 16384', () => {
  const o = parseContextOverrides('qwen3:14b=16384,huihui_ai/qwen3-abliterated:14b=8192,hermes3:8b=16384')
  assert.equal(o['qwen3:14b'], 16384)
  assert.equal(o['huihui_ai/qwen3-abliterated:14b'], 8192)
  assert.equal(o['hermes3:8b'], 16384)
})
