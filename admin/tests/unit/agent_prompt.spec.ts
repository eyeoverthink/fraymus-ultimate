/**
 * Fraymus Ultimate (agent tools): the system prompt and tool schemas claim only tools that exist. Plain-node suite.
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  AGENT_TOOL_NAMES,
  AGENT_TOOL_SCHEMAS,
  MEDIA_TOOL_NAMES,
  agentSystemPrompt,
  agentToolSchemas,
  availableToolNames,
  buildAgentTools,
} from '../../app/utils/agent_tools/registry.js'
import { chatHostToolNames } from '../../app/utils/open_creation/index.js'

test('schemas, handlers and names agree; media tools are added only when their service is configured', () => {
  const previousContainer = process.env.FRAYMUS_IN_CONTAINER
  process.env.FRAYMUS_IN_CONTAINER = '0'
  try {
  assert.deepEqual(
    [...AGENT_TOOL_NAMES],
    ['web_search', 'browse_url', 'query_knowledge_base', 'execute_python']
  )
  assert.deepEqual(
    [...MEDIA_TOOL_NAMES],
    ['generate_image', 'synthesize_audio', 'analyze_image', 'render_video', 'generate_video']
  )
  assert.deepEqual(
    AGENT_TOOL_SCHEMAS.map((s) => s.function.name),
    [...AGENT_TOOL_NAMES, ...MEDIA_TOOL_NAMES, 'run_shell', 'hardware_bridge']
  )
  assert.deepEqual(
    Object.keys(buildAgentTools({ docker: null })).sort(),
    [...AGENT_TOOL_NAMES, ...chatHostToolNames()].sort()
  )
  assert.deepEqual(availableToolNames({}), [...AGENT_TOOL_NAMES, ...chatHostToolNames()])
  assert.equal(chatHostToolNames().includes('execute_shell'), false)
  assert.equal(chatHostToolNames().includes('computer_click'), false)
  assert.equal(chatHostToolNames().includes('avatar_generate'), false)
  assert.equal(chatHostToolNames().includes('generate_image'), false)
  assert.equal(chatHostToolNames().includes('orca_browser_snapshot'), false)
  assert.equal(chatHostToolNames({}, true).includes('avatar_generate'), true)
  const all = {
    docker: null,
    image: { save: async () => ({ url: 'x' }) },
    speech: { save: async () => ({ url: 'x' }) },
    vision: { visionModel: 'qwen3-vl:8b', uploads: [], ask: async () => '' },
    video: true,
    motion: { baseUrl: 'http://comfy', workflowFile: 'graph.json' },
  } as any
  assert.deepEqual(availableToolNames(all), [
    ...AGENT_TOOL_NAMES,
    ...chatHostToolNames(),
    'synthesize_audio',
    'analyze_image',
  ])
  assert.deepEqual(
    Object.keys(buildAgentTools(all)).sort(),
    [...AGENT_TOOL_NAMES, ...chatHostToolNames(), 'synthesize_audio', 'analyze_image'].sort()
  )
  assert.equal(availableToolNames({ ...all, approvals: true }).includes('render_video'), true)
  assert.equal(availableToolNames({ ...all, approvals: true }).includes('generate_image'), true)
  assert.deepEqual(
    agentToolSchemas(['web_search', 'generate_image']).map((s) => s.function.name),
    ['web_search', 'generate_image']
  )
  } finally {
    if (previousContainer === undefined) delete process.env.FRAYMUS_IN_CONTAINER
    else process.env.FRAYMUS_IN_CONTAINER = previousContainer
  }
})

test('without media services the prompt offers the four tools and lists images, speech, vision as not available', () => {
  const p = agentSystemPrompt(new Date('2026-12-08T12:00:00Z'))
  assert.match(p, /2026-12-08/)
  const [have, rest] = p.split('## NOT AVAILABLE')
  for (const t of [
    'web_search(',
    'browse_url(url)',
    'query_knowledge_base(query)',
    'execute_python(code)',
  ]) {
    assert.ok(have.includes(t), t)
  }
  for (const notOffered of [
    'generate_image',
    'run_shell',
    'mcp_call',
    'hardware_bridge',
    'synthesize_audio',
    'analyze_image',
    'render_video',
    'generate_video',
  ]) {
    assert.doesNotMatch(p, new RegExp(notOffered), `${notOffered} must not be offered`)
  }
  assert.match(rest, /generating images/)
  assert.match(rest, /speaking aloud/)
  assert.match(rest, /looking at images/)
  assert.match(p, /cannot see or analyse images/)
  assert.match(p, /Act, don't apologize/)
  assert.match(p, /Verify before reporting/)
  assert.match(p, /Zero fluff/)
  assert.match(p, /Never say you searched, opened a page, ran code, made an image or a sound/)
  assert.match(p, /offline, busy or an error, say so plainly and do not invent/)
})

test('with media services the prompt offers exactly those tools', () => {
  const p = agentSystemPrompt(new Date('2026-12-08T12:00:00Z'), {
    tools: [...AGENT_TOOL_NAMES, ...MEDIA_TOOL_NAMES],
    vision: 'helper',
    visionModel: 'qwen3-vl:8b',
    uploads: 2,
  })
  const [have, rest] = p.split('## NOT AVAILABLE')
  for (const t of [
    'generate_image(',
    'synthesize_audio(text)',
    'analyze_image(image',
    'render_video(',
    'generate_video(',
  ])
    assert.ok(have.includes(t), t)
  assert.match(have, /qwen3-vl:8b/)
  assert.match(have, /upload:1 to upload:2/)
  assert.doesNotMatch(rest, /generating images|speaking aloud|looking at images/)
  const direct = agentSystemPrompt(new Date(), { vision: 'direct' })
  assert.match(direct, /can see images the user attaches/)
  assert.doesNotMatch(direct, /analyze_image/)
})

test('the knowledge-base tool with no sources configured answers "no_results", never throws', async () => {
  const r = await buildAgentTools({ docker: null }).query_knowledge_base({ query: 'x' }, {})
  assert.equal(JSON.parse(r.content).status, 'no_results')
})

test('stage 4: shell, hardware and MCP tools are listed only when offered; down MCP servers are named', async () => {
  const { SYSTEM_TOOL_NAMES } = await import('../../app/utils/agent_tools/registry.js')
  assert.deepEqual([...SYSTEM_TOOL_NAMES], ['run_shell', 'hardware_bridge'])
  const off = agentSystemPrompt(new Date())
  const [, offRest] = off.split('## NOT AVAILABLE')
  assert.match(offRest, /a shell/)
  assert.match(offRest, /MCP tools/)
  assert.match(offRest, /controlling hardware/)
  const on = agentSystemPrompt(new Date(), {
    tools: [...AGENT_TOOL_NAMES, 'run_shell', 'hardware_bridge'],
    mcpTools: [
      { server: 'mender', name: 'status', qualified: 'mcp__mender__status', description: 'status' },
    ],
    mcpDown: [{ name: 'other', reason: 'ECONNREFUSED' }],
  })
  const [have, rest] = on.split('## NOT AVAILABLE')
  assert.match(have, /run_shell\(command\)/)
  assert.match(have, /hardware_bridge\(action/)
  assert.match(have, /mcp__mender__status/)
  assert.match(have, /other \(ECONNREFUSED\)/)
  assert.doesNotMatch(rest, /a shell|MCP tools|controlling hardware/)
  assert.deepEqual(availableToolNames({ shell: {}, hardware: {} } as any).slice(-2), [
    'run_shell',
    'hardware_bridge',
  ])
  assert.deepEqual(
    Object.keys(buildAgentTools({ docker: null, shell: {}, hardware: {} } as any)).slice(-2),
    ['run_shell', 'hardware_bridge']
  )
})
