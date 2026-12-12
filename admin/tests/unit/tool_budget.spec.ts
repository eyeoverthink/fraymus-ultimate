/**
 * Fraymus Ultimate: tool budgets for small local models and the progressive tool catalog. Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  BUDGET_PROFILES,
  DISCOVER_TOOLS_NAME,
  ProgressiveToolCatalog,
  applyToolBudget,
  profileForModel,
  schemaChars,
  toolName,
  type ToolSchema,
} from '../../app/utils/agent_tools/tool_budget.js'

const mk = (name: string, description = name + ' tool', pad = 0): ToolSchema => ({
  type: 'function',
  function: { name, description: description + ' '.repeat(pad), parameters: { type: 'object', properties: {} } },
})
const catalog = Array.from({ length: 30 }, (_, i) => mk('tool_' + i))

test('profileForModel: reflex, local and frontier', () => {
  assert.equal(profileForModel('llama3.2:3b').id, 'reflex')
  assert.equal(profileForModel('ollama_chat/llama3.2:3b').id, 'reflex')
  assert.equal(profileForModel('fraymus-reflex').id, 'reflex')
  assert.equal(profileForModel('fraymus-reflex-fallback').id, 'reflex')
  assert.equal(profileForModel('llama3.1:8b').id, 'local')
  assert.equal(profileForModel('ollama_chat/llama3.1:8b').id, 'local')
  assert.equal(profileForModel('qwen3:14b').id, 'local')
  assert.equal(profileForModel('fraymus-local').id, 'local')
  assert.equal(profileForModel('gpt-oss:120b').id, 'frontier')
  assert.equal(profileForModel('grok-4').id, 'frontier')
  assert.equal(profileForModel('claude-sonnet-4').id, 'frontier')
})

test('applyToolBudget caps the tool count for reflex and local models', () => {
  const r = applyToolBudget(catalog, 'llama3.2:3b')
  assert.equal(r.tools.length, BUDGET_PROFILES.reflex.maxTools)
  assert.equal(r.dropped.length, 30 - BUDGET_PROFILES.reflex.maxTools)
  assert.equal(applyToolBudget(catalog, 'fraymus-reflex').tools.length, BUDGET_PROFILES.reflex.maxTools)
  assert.equal(applyToolBudget(catalog, 'llama3.1:8b').tools.length, BUDGET_PROFILES.local.maxTools)
})

test('applyToolBudget caps total schema size and lets a smaller later tool fit', () => {
  const big = mk('big', 'huge', 5000)
  const tools = [mk('a'), big, mk('b'), mk('c')]
  const profile = { id: 'tiny', maxTools: 10, maxSchemaChars: schemaChars(mk('a')) * 3 + 10 }
  const r = applyToolBudget(tools, profile)
  assert.deepEqual(r.tools.map(toolName), ['a', 'b', 'c'])
  assert.deepEqual(r.dropped, ['big'])
  assert.ok(r.schemaChars <= profile.maxSchemaChars)
})

test('applyToolBudget keeps core tools first and frontier models get the full catalog', () => {
  const r = applyToolBudget(catalog, BUDGET_PROFILES.reflex, ['tool_29', 'tool_28', 'missing'])
  assert.deepEqual(r.tools.slice(0, 2).map(toolName), ['tool_29', 'tool_28'])
  const f = applyToolBudget(catalog, 'gpt-oss:120b')
  assert.equal(f.tools.length, 30)
  assert.equal(f.dropped.length, 0)
  // duplicate names are collapsed, flat schemas work too
  const d = applyToolBudget([{ name: 'x', description: 'flat' }, { name: 'x' }, mk('y')], 'grok-4')
  assert.deepEqual(d.tools.map(toolName), ['x', 'y'])
})

test('ProgressiveToolCatalog keeps core hot and adds discover_tools when tools are cold', () => {
  const cat = new ProgressiveToolCatalog(catalog, { core: ['tool_0', 'tool_1', 'tool_2'], profile: 'llama3.2:3b' })
  const hot = cat.hotNames()
  assert.deepEqual(hot, ['tool_0', 'tool_1', 'tool_2', DISCOVER_TOOLS_NAME])
  assert.equal(cat.coldNames().length, 27)
  assert.ok(hot.length <= BUDGET_PROFILES.reflex.maxTools)
})

test('discoverTools pages with default size 3 and clamps to 1..20', () => {
  const cat = new ProgressiveToolCatalog(catalog, { core: ['tool_0'], profile: 'llama3.1:8b' })
  const p1 = cat.discoverTools()
  assert.deepEqual([p1.page, p1.pageSize, p1.total, p1.totalPages, p1.hasMore], [1, 3, 29, 10, true])
  assert.equal(p1.results.length, 3)
  assert.ok(p1.results[0].schema.function)
  const last = cat.discoverTools('', 10)
  assert.deepEqual([last.results.length, last.hasMore], [2, false])
  assert.equal(cat.discoverTools('', 1, 500).pageSize, 20)
  assert.equal(cat.discoverTools('', 1, 0).pageSize, 3)
  assert.equal(cat.discoverTools('', -4).page, 1)
  assert.equal(cat.discoverTools('', 99).results.length, 0)
})

test('discoverTools ranks by query and only returns cold tools', () => {
  const tools = [mk('web_search', 'search the web'), mk('delete_model', 'remove an ollama model'), mk('pull_model', 'download an ollama model'), mk('read_skill', 'load a skill')]
  const cat = new ProgressiveToolCatalog(tools, { core: ['web_search'], profile: 'fraymus-reflex' })
  const r = cat.discoverTools('ollama model', 1, 5)
  assert.deepEqual(r.results.map((x) => x.name).sort(), ['delete_model', 'pull_model'])
  assert.equal(cat.discoverTools('search').total, 0) // web_search is already hot
  assert.equal(cat.discoverTools('zzz').total, 0)
})

test('load pulls cold tools hot and evicts the oldest loaded to stay in budget', () => {
  const cat = new ProgressiveToolCatalog(catalog, { core: ['tool_0', 'tool_1'], profile: BUDGET_PROFILES.reflex })
  const r1 = cat.load(['tool_10', 'tool_11', 'tool_12', 'nope'])
  assert.deepEqual(r1.unknown, ['nope'])
  assert.deepEqual(r1.loaded, ['tool_10', 'tool_11', 'tool_12'])
  const r2 = cat.load(['tool_20'])
  assert.deepEqual(r2.loaded, ['tool_20'])
  assert.deepEqual(r2.evicted, ['tool_10'])
  const hot = cat.hotNames()
  assert.ok(hot.includes('tool_0') && hot.includes('tool_1') && hot.includes('tool_20') && !hot.includes('tool_10'))
  assert.ok(hot.length <= BUDGET_PROFILES.reflex.maxTools)
  assert.equal(hot.at(-1), DISCOVER_TOOLS_NAME)
})
