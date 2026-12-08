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

test('schemas, handlers and names agree, and only the two stage-1 tools exist', () => {
  assert.deepEqual([...AGENT_TOOL_NAMES], ['web_search', 'execute_python'])
  assert.deepEqual(
    AGENT_TOOL_SCHEMAS.map((s) => s.function.name),
    [...AGENT_TOOL_NAMES]
  )
  assert.deepEqual(Object.keys(buildAgentTools({ docker: null })), [...AGENT_TOOL_NAMES])
})

test('the prompt lists working tools as available and the rest as not built yet', () => {
  const p = agentSystemPrompt(new Date('2026-12-08T12:00:00Z'))
  assert.match(p, /2026-12-08/)
  const [have, rest] = p.split('## NOT AVAILABLE YET')
  assert.match(have, /web_search\(query\)/)
  assert.match(have, /execute_python\(code\)/)
  for (const notYet of [
    'browse_url',
    'generate_image',
    'run_shell',
    'mcp_call',
    'hardware_bridge',
    'synthesize_audio',
  ]) {
    assert.doesNotMatch(p, new RegExp(notYet), `${notYet} must not be offered`)
  }
  assert.match(rest, /generating images/)
  assert.match(p, /Act, don't apologize/)
  assert.match(p, /Verify before reporting/)
  assert.match(p, /Zero fluff/)
  assert.match(p, /Never say you searched, ran code or used any tool unless a tool result/)
})
