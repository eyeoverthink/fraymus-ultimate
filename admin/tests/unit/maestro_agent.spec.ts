import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  extractTextToolCalls,
  healToolArguments,
  healToolName,
  lenientJson,
} from '../../app/utils/agent_tools/tool_healing.js'
import {
  buildMaestroContext,
  canon,
  findSkillMentions,
  parseFrontmatter,
  readSkillTool,
} from '../../app/utils/agent_tools/maestro_skills.js'
import { runAgentLoop } from '../../app/utils/agent_tools/agent_loop.js'

const shellSchema = {
  function: {
    name: 'run_shell',
    parameters: { properties: { command: { type: 'string' }, timeout: { type: 'integer' } }, required: ['command'] },
  },
}

test('@mentions: latest-message contract (code, quotes, quotes blocks, emails, URLs ignored)', () => {
  assert.deepEqual(findSkillMentions('please @video-creation, then @web-builder.'), ['video-creation', 'web-builder'])
  assert.deepEqual(findSkillMentions('mail me@video-creation.com or https://x.io/@video-creation'), [])
  assert.deepEqual(findSkillMentions('`@video-creation` and "@web-builder" and “@github-ops”'), [])
  assert.deepEqual(findSkillMentions('```\n@video-creation\n```\n> @web-builder\n    @github-ops\n(@self-install)'), ['self-install'])
  assert.deepEqual(findSkillMentions('@Video-Creation @video_creation @video-creationx!'), ['video-creationx'])
  assert.deepEqual(findSkillMentions('@a @a'), ['a'])
})

test('Windows skill metadata keeps descriptions and invocation restrictions', () => {
  const meta = parseFrontmatter('---\r\ndescription: A camera move\r\nuser-invocable: false\r\n---\r\n')
  assert.equal(meta.description, 'A camera move')
  assert.equal(meta['user-invocable'], 'false')
})

test('tool_healing: arguments', () => {
  assert.deepEqual(healToolArguments('```json\n{"command": "ls",}\n```', shellSchema).args, { command: 'ls' })
  assert.deepEqual(healToolArguments(JSON.stringify(JSON.stringify({ command: 'ls' })), shellSchema).args, { command: 'ls' })
  assert.deepEqual(healToolArguments("{'command': 'echo hi', 'timeout': '30'}", shellSchema).args, { command: 'echo hi', timeout: 30 })
  assert.deepEqual(healToolArguments({ arguments: { Command: 'ls' } }, shellSchema).args, { command: 'ls' })
  assert.deepEqual(healToolArguments('ls -la /work', shellSchema).args, { command: 'ls -la /work' })
  assert.deepEqual(healToolArguments({ command: 5 }, shellSchema).args, { command: '5' })
  assert.deepEqual(lenientJson('{"a": True, "b": None,}'), { a: true, b: null })
})

test('tool_healing: names and text tool calls', () => {
  const known = ['run_shell', 'web_search']
  assert.equal(healToolName('functions.run_shell', known), 'run_shell')
  assert.equal(healToolName('Run-Shell', known), 'run_shell')
  assert.equal(healToolName('rm_everything', known), null)
  assert.deepEqual(extractTextToolCalls('<tool_call>{"name":"run_shell","arguments":{"command":"ls"}}</tool_call>', known), [
    { name: 'run_shell', arguments: { command: 'ls' } },
  ])
  assert.equal(extractTextToolCalls('```json\n{"name": "web_search", "arguments": {"query": "x"}}\n```', known)[0].name, 'web_search')
  assert.deepEqual(extractTextToolCalls('{"name":"delete_db","arguments":{}}', known), [])
  assert.deepEqual(extractTextToolCalls('Here is JSON: {"a":1}', known), [])
})

test('agent loop runs a healed text tool call and repairs arguments', async () => {
  const ran: unknown[] = []
  let call = 0
  const events: any[] = []
  for await (const ev of runAgentLoop({
    messages: [{ role: 'user', content: 'list files' }],
    toolSchemas: [shellSchema],
    tools: { run_shell: async (args) => (ran.push(args), { ok: true, content: 'a b', summary: 'ok' }) },
    callModel: async () =>
      (async function* () {
        call++
        yield call === 1
          ? { message: { content: '<tool_call>{"name": "functions.run_shell", "arguments": "{\'command\': \'ls\',}"}</tool_call>' }, done: true }
          : { message: { content: 'done' }, done: true }
      })(),
  }))
    events.push(ev)
  assert.deepEqual(ran, [{ command: 'ls' }])
  assert.ok(events.some((e) => e.toolEvent?.name === 'tool_healing'))
})

test('skills + AGENTS.md: loaded before generation, receipted in the shared chain format', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'mws-'))
  await mkdir(path.join(root, 'skills', 'video-creation'), { recursive: true })
  await mkdir(path.join(root, 'skills', 'agent-only'), { recursive: true })
  await mkdir(path.join(root, 'receipts'))
  await writeFile(path.join(root, 'receipts', 'chain.jsonl'), '')
  await writeFile(path.join(root, 'AGENTS.md'), '# Maestro house rules\nAlways receipt.\n')
  await writeFile(path.join(root, 'skills', 'video-creation', 'SKILL.md'), '---\nname: video-creation\ndescription: Make videos offline.\n---\n# Video\n1. run make_video\n')
  await writeFile(path.join(root, 'skills', 'agent-only', 'SKILL.md'), '---\nname: agent-only\ndescription: Hidden from @.\nuser-invocable: false\n---\nx\n')
  const ctx = await buildMaestroContext('make a clip with @video-creation and @agent-only and @nope', root)
  assert.match(ctx.system, /Maestro house rules/)
  assert.match(ctx.system, /- agent-only: Hidden/)
  assert.match(ctx.system, /### @video-creation/)
  assert.doesNotMatch(ctx.system, /### @agent-only/)
  assert.deepEqual(ctx.loaded.map((l) => l.name), ['video-creation'])
  const r = await readSkillTool(root)({ name: '@agent-only' }, {})
  assert.equal(r.ok, true)
  const lines = (await readFile(path.join(root, 'receipts', 'chain.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l))
  assert.deepEqual(lines.map((l) => l.action), ['fraymus_load_skill', 'fraymus_read_skill'])
  assert.equal(lines[1].prev_hash, lines[0].hash)
  assert.equal(canon({ b: [1, 'é'], a: null }), '{"a":null,"b":[1,"é"]}')
})
