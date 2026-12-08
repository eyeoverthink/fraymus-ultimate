/**
 * Fraymus Ultimate (agent tools): the system prompt and tool schemas claim only tools that exist. Plain-node suite.
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  AGENT_TOOL_NAMES,
  AGENT_TOOL_SCHEMAS,
  agentSystemPrompt,
  buildAgentTools,
} from '../../app/utils/agent_tools/registry.js'

test('schemas, handlers and names agree: the four stage-2 tools and nothing else', () => {
  assert.deepEqual(
    [...AGENT_TOOL_NAMES],
    ['web_search', 'browse_url', 'query_knowledge_base', 'execute_python']
  )
  assert.deepEqual(
    AGENT_TOOL_SCHEMAS.map((s) => s.function.name),
    [...AGENT_TOOL_NAMES]
  )
  assert.deepEqual(Object.keys(buildAgentTools({ docker: null })), [...AGENT_TOOL_NAMES])
})

test('the prompt lists the four working tools as available and the rest as not built yet', () => {
  const p = agentSystemPrompt(new Date('2026-12-08T12:00:00Z'))
  assert.match(p, /2026-12-08/)
  const [have, rest] = p.split('## NOT AVAILABLE YET')
  for (const t of [
    'web_search(',
    'browse_url(url)',
    'query_knowledge_base(query)',
    'execute_python(code)',
  ]) {
    assert.ok(have.includes(t), t)
  }
  for (const notYet of [
    'generate_image',
    'run_shell',
    'mcp_call',
    'hardware_bridge',
    'synthesize_audio',
    'analyze_image',
  ]) {
    assert.doesNotMatch(p, new RegExp(notYet), `${notYet} must not be offered`)
  }
  assert.match(rest, /generating images/)
  assert.match(p, /Act, don't apologize/)
  assert.match(p, /Verify before reporting/)
  assert.match(p, /Zero fluff/)
  assert.match(
    p,
    /Never say you searched, opened a page, ran code or used any tool unless a tool result/
  )
  assert.match(p, /offline or an error, say so plainly and do not invent/)
})

test('the knowledge-base tool with no sources configured answers "no_results", never throws', async () => {
  const r = await buildAgentTools({ docker: null }).query_knowledge_base({ query: 'x' }, {})
  assert.equal(JSON.parse(r.content).status, 'no_results')
})
