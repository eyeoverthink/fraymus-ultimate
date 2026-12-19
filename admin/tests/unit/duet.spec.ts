/**
 * Fraymus Ultimate (stage 5): Duet — thread store, risk classes, the approval gate, watchers, background jobs.
 * Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { verifyReceipts } from '../../app/utils/agent_tools/run_shell.js'
import type { LoopChunk } from '../../app/utils/agent_tools/agent_loop.js'
import { DuetStore } from '../../app/utils/duet/store.js'
import { classifyToolCall } from '../../app/utils/duet/risk.js'
import { decideApproval, expireApprovals, gateTools } from '../../app/utils/duet/approvals.js'
import {
  diffSnapshots,
  inQuietHours,
  parseVerdict,
  takeSnapshot,
  underRateLimit,
} from '../../app/utils/duet/watchers.js'
import { DuetEngine, type DuetDeps } from '../../app/utils/duet/engine.js'
import { pushNotification } from '../../app/utils/duet/notify.js'
import { parsePolicy, permitsTool } from '../../app/utils/duet/profiles.js'
import { gatewayMessages, gatewayModel } from '../../app/utils/duet/gateway.js'

async function tmp() {
  const dir = await mkdtemp(join(tmpdir(), 'duet-'))
  return {
    dir,
    store: new DuetStore(join(dir, 'duet')),
    receipts: join(dir, 'receipts'),
    done: () => rm(dir, { recursive: true, force: true }),
  }
}

const waitFor = async (fn: () => Promise<boolean>, ms = 3000) => {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (await fn()) return true
    await new Promise((r) => setTimeout(r, 10))
  }
  return false
}

test('store: thread, unread count, read marker, jobs and state survive a new store object', async () => {
  const t = await tmp()
  const a = await t.store.post({ role: 'duet', kind: 'alert', text: 'one' })
  await t.store.post({ role: 'user', kind: 'text', text: 'mine' })
  await t.store.post({ role: 'duet', kind: 'text', text: 'two' })
  assert.equal(await t.store.unread(), 2)
  await t.store.markRead(a.id)
  assert.equal(await t.store.unread(), 1)
  await Promise.all(
    [1, 2, 3].map((i) => t.store.updateJobs((j) => (j[`j${i}`] = { id: `j${i}` } as any)))
  )
  const again = new DuetStore(t.store.dir)
  assert.deepEqual(Object.keys(await again.jobs()).sort(), ['j1', 'j2', 'j3'])
  const restored = await again.messages()
  assert.equal(restored.length, 3)
  await t.done()
})

test('risk: shell, MQTT publish, MCP writes and send/delete tools are high; reads are low', () => {
  assert.equal(classifyToolCall('run_shell', { command: 'ls' }).level, 'high')
  assert.equal(classifyToolCall('hardware_bridge', { action: 'mqtt_publish' }).level, 'high')
  assert.equal(classifyToolCall('hardware_bridge', { action: 'mqtt_subscribe' }).level, 'low')
  assert.equal(
    classifyToolCall('mcp__mender__status', {}, { mcpReadOnly: { mender: ['status'] } }).level,
    'low'
  )
  assert.equal(
    classifyToolCall('mcp__mender__repair', {}, { mcpReadOnly: { mender: ['status'] } }).level,
    'high'
  )
  assert.equal(classifyToolCall('mcp__x__status', {}).level, 'high')
  assert.equal(classifyToolCall('delete_file', {}).level, 'high')
  assert.equal(classifyToolCall('send_email', {}).level, 'high')
  assert.equal(classifyToolCall('something_new', {}).level, 'high')
  for (const n of ['web_search', 'browse_url', 'query_knowledge_base', 'execute_python']) {
    assert.equal(classifyToolCall(n, {}).level, 'low', n)
  }
})

function gated(t: Awaited<ReturnType<typeof tmp>>, timeoutMs = 5000) {
  const ran: string[] = []
  const tools = gateTools(
    {
      run_shell: async (a) => (
        ran.push(String(a.command)),
        { ok: true, content: 'ran', summary: 'ran' }
      ),
      execute_python: async () => (ran.push('py'), { ok: true, content: 'py', summary: 'py' }),
    },
    {
      store: t.store,
      timeoutMs: async () => timeoutMs,
      pollMs: 10,
      receiptsDir: t.receipts,
      jobId: 'job1',
    }
  )
  return { ran, tools }
}

test('approval polling sees ordered updates and refuses to overwrite a damaged store', async () => {
  const t = await tmp()
  try {
    await Promise.all(
      Array.from({ length: 20 }, async () => {
        await t.store.updateApprovals(() => {})
        assert.deepEqual(await t.store.approvals(), {})
      })
    )
    const file = join(t.store.dir, 'approvals.json')
    await writeFile(file, '{')
    await assert.rejects(
      t.store.updateApprovals(() => {}),
      SyntaxError
    )
    assert.equal(await readFile(file, 'utf8'), '{')
  } finally {
    await t.done()
  }
})

const pendingCard = async (store: DuetStore) =>
  waitFor(async () =>
    Object.values(await store.approvals()).some((a) => a.status === 'pending')
  ).then(async () => Object.values(await store.approvals()).find((a) => a.status === 'pending')!)

test('approval gate: low risk runs at once; approved runs; denied does not; receipts chain', async () => {
  const t = await tmp()
  const { ran, tools } = gated(t)
  const computed = await tools.execute_python({}, {})
  assert.equal(computed.ok, true)
  assert.equal(await t.store.approvals().then((a) => Object.keys(a).length), 0)

  const p1 = tools.run_shell({ command: 'echo yes' }, {} as any)
  const c1 = await pendingCard(t.store)
  const messages = await t.store.messages()
  const thread = messages.map((m) => m.text).join('\n')
  assert.ok(!thread.includes(c1.nonce), 'nonce never in thread text')
  const rejected = await decideApproval(t.store, c1.id, 'approve', 'wrong-nonce', t.receipts)
  assert.equal(rejected.ok, false)
  const accepted = await decideApproval(t.store, c1.id, 'approve', c1.nonce, t.receipts)
  assert.equal(accepted.status, 'approved')
  const r1 = await p1
  assert.equal(r1.ok, true)
  assert.deepEqual(ran, ['py', 'echo yes'])

  const p2 = tools.run_shell({ command: 'rm -rf /' }, {} as any)
  const c2 = await pendingCard(t.store)
  await decideApproval(t.store, c2.id, 'deny', c2.nonce, t.receipts)
  const r2 = await p2
  assert.equal(r2.ok, false)
  assert.match(r2.content, /denied/)
  assert.ok(!ran.includes('rm -rf /'))
  // a decided approval cannot be decided again
  const replay = await decideApproval(t.store, c2.id, 'approve', c2.nonce, t.receipts)
  assert.equal(replay.ok, false)

  const receipts = await readFile(join(t.receipts, 'receipts.jsonl'), 'utf8')
  const lines = receipts.trim().split('\n')
  assert.equal(lines.length, 2)
  assert.equal(verifyReceipts(lines), -1)
  assert.match(JSON.parse(lines[0]).command, /^duet-approval approved: run_shell/)
  assert.match(JSON.parse(lines[1]).command, /^duet-approval denied: run_shell/)
  await t.done()
})

test('approval gate: unanswered requests expire as denied, with a receipt', async () => {
  const t = await tmp()
  const { ran, tools } = gated(t, 60)
  const r = await tools.run_shell({ command: 'echo late' }, {} as any)
  assert.equal(r.ok, false)
  assert.match(r.content, /expired/)
  assert.deepEqual(ran, [])
  const a = Object.values(await t.store.approvals())[0]
  assert.equal(a.status, 'expired')
  assert.equal(a.decidedBy, 'timeout')
  const receipts = await readFile(join(t.receipts, 'receipts.jsonl'), 'utf8')
  const lines = receipts.trim().split('\n')
  assert.equal(verifyReceipts(lines), -1)
  assert.match(JSON.parse(lines[0]).command, /^duet-approval expired/)
  // restart expiry
  await t.store.updateApprovals((all) => {
    all.x = {
      ...a,
      id: 'x',
      status: 'pending',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }
  })
  assert.equal(await expireApprovals(t.store, t.receipts, 'restart'), 1)
  const approvals = await t.store.approvals()
  assert.equal(approvals.x.decidedBy, 'restart')
  await t.done()
})

test('watchers: diff, quiet hours, rate limit, verdict parsing, MQTT keeps last payload per topic', async () => {
  assert.deepEqual(diffSnapshots({ a: '1', b: '2' }, { a: '1', b: '2' }), [])
  assert.deepEqual(diffSnapshots({ a: '1', b: '2' }, { a: '9', c: '3' }), [
    '~ a: 1 → 9',
    '+ c: 3',
    '- b (was 2)',
  ])
  const at = (h: number, m = 0) => new Date(2026, 0, 1, h, m)
  assert.equal(inQuietHours('22:00-07:00', at(23)), true)
  assert.equal(inQuietHours('22:00-07:00', at(6, 59)), true)
  assert.equal(inQuietHours('22:00-07:00', at(7)), false)
  assert.equal(inQuietHours('09:00-17:00', at(12)), true)
  assert.equal(inQuietHours('', at(12)), false)
  const now = Date.now()
  const ago = (min: number) => new Date(now - min * 60_000).toISOString()
  assert.equal(underRateLimit([ago(1), ago(2)], 2, now), false)
  assert.equal(underRateLimit([ago(1), ago(90)], 2, now), true)
  assert.deepEqual(parseVerdict('<think>x</think>{"notify": true, "message": "Door opened"}'), {
    notify: true,
    message: 'Door opened',
  })
  assert.equal(parseVerdict('maybe'), null)
  const snap = await takeSnapshot(
    'mqtt',
    {
      mqttMessages: async () => ({
        available: true,
        messages: [{ topic: 'nomad/door', payload: 'open' }],
      }),
    },
    { 'broker': 'reachable', 'topic nomad/temp': '20' }
  )
  assert.deepEqual(snap, {
    'broker': 'reachable',
    'topic nomad/temp': '20',
    'topic nomad/door': 'open',
  })
})

type Script = Array<{ content?: string; tool?: { name: string; args: Record<string, unknown> } }>
function fakeDeps(
  t: Awaited<ReturnType<typeof tmp>>,
  settings: Record<string, unknown>,
  script: Script,
  extra: Partial<DuetDeps> = {}
) {
  const calls = { model: 0, ask: 0, holds: [] as string[], released: 0, notified: [] as string[] }
  let step = 0
  const deps: DuetDeps = {
    store: t.store,
    receiptsDir: t.receipts,
    setting: async (k) => settings[k],
    chatStream: async () => {
      calls.model++
      const s = script[Math.min(step++, script.length - 1)]
      const chunk: LoopChunk = s.tool
        ? {
            message: {
              content: '',
              tool_calls: [{ function: { name: s.tool.name, arguments: s.tool.args } }],
            },
            done: true,
          }
        : { message: { content: s.content ?? '' }, done: true }
      return (async function* () {
        yield chunk
      })()
    },
    ask: async () => (calls.ask++, '{"notify": true, "message": "The door sensor reports open."}'),
    holdGpu: async (h) => (calls.holds.push(h), { release: async () => void calls.released++ }),
    toolkit: async () => ({
      tools: {
        execute_python: async () => ({ ok: true, content: '42', summary: 'printed 42' }),
        run_shell: async () => ({ ok: true, content: 'ok', summary: 'exit 0' }),
      },
      schemas: [],
      systemPrompt: 'sys',
      mcpReadOnly: {},
    }),
    watchDeps: async () => ({}),
    notify: async (x) => void calls.notified.push(x),
    ...extra,
  }
  return { deps, calls }
}

test('profiles narrow tools, plan only reads and unsafe policy names are rejected', () => {
  assert.equal(parsePolicy('constructor'), null)
  assert.equal(parsePolicy('duet', 'unrestricted'), null)
  const can = (profile: string, name: string, mode = 'supervised') =>
    permitsTool(parsePolicy(profile, mode)!, name, { memory: ['recall'] })
  assert.ok(can('dot', 'generate_video'))
  assert.ok(!can('dot', 'run_shell'))
  assert.ok(can('grok', 'mcp__memory__recall'))
  assert.ok(!can('grok', 'mcp__memory__write'))
  assert.ok(can('claude', 'run_shell'))
  assert.ok(!can('claude', 'hardware_bridge'))
  for (const name of [
    'run_shell',
    'execute_python',
    'render_video',
    'mcp__memory__recall',
    'web_search',
  ]) {
    assert.ok(!can('duet', name, 'plan'))
  }
  assert.ok(can('duet', 'read_skill', 'plan'))
  assert.equal(classifyToolCall('generate_video', {}).level, 'high')
})

test('gateway is opt-in, maps ordered tool results to matching IDs and refuses orphan results', () => {
  const env = {
    DUET_GATEWAY_URL: 'http://gateway/v1',
    DUET_GATEWAY_KEY: 'test',
    DUET_CLAUDE_MODEL: 'dev',
  }
  assert.equal(gatewayModel('claude', env), 'dev')
  assert.equal(gatewayModel('grok', env), undefined)
  assert.equal(gatewayModel('claude', { ...env, DUET_GATEWAY_KEY: '' }), undefined)
  const call = { function: { name: 'read_skill', arguments: { name: 'abc' } } }
  const result = { role: 'tool', content: 'abc' }
  const history = gatewayMessages([
    { role: 'assistant', content: '', tool_calls: [call, call] },
    result,
    result,
  ])
  assert.equal((history[1] as any).tool_call_id, (history[0] as any).tool_calls[0].id)
  assert.equal((history[2] as any).tool_call_id, (history[0] as any).tool_calls[1].id)
  assert.notEqual((history[1] as any).tool_call_id, (history[2] as any).tool_call_id)
  assert.throws(() => gatewayMessages([result]))
})

test('disabled queue stays idle, forbidden calls never run, replies keep playable artifacts', async () => {
  const t = await tmp()
  const previousPath = process.env.FRAYMUS_CREATION_PATH
  process.env.FRAYMUS_CREATION_PATH = 'sandbox'
  try {
    const settings = { 'duet.enabled': false }
    let shells = 0
    const url = '/api/agent-media/20261212-0000000000000000.mp4'
    const { deps, calls } = fakeDeps(
      t,
      settings,
      [
        { tool: { name: 'run_shell', args: { command: 'echo nope' } } },
        { tool: { name: 'render_video', args: {} } },
        { content: 'ready' },
      ],
      {
        toolkit: async () => ({
          tools: {
            run_shell: async () => {
              shells++
              throw new Error('forbidden')
            },
            render_video: async () => ({
              ok: true,
              summary: 'verified',
              content: 'ok',
              artifact: { kind: 'video', url },
            }),
          },
          schemas: ['run_shell', 'render_video'].map((name) => ({ function: { name } })),
          systemPrompt: 'test',
          mcpReadOnly: {},
        }),
      }
    )
    const original = deps.chatStream
    deps.chatStream = async (req) => {
      assert.doesNotMatch(JSON.stringify(req.tools), /run_shell/)
      return original(req)
    }
    const engine = new DuetEngine(deps)
    const job = await engine.userMessage('make video', false, {
      profile: 'dot',
      mode: 'supervised',
    })
    await engine.drain()
    assert.equal(calls.model, 0)
    settings['duet.enabled'] = true
    await engine.drain()
    assert.equal(shells, 0)
    const jobs = await t.store.jobs()
    const messages = await t.store.messages()
    assert.equal(jobs[job.id].policy?.profile, 'dot')
    assert.equal(messages.find((m) => m.artifact)?.artifact?.url, url)
    assert.deepEqual(await t.store.approvals(), {})
  } finally {
    if (previousPath === undefined) delete process.env.FRAYMUS_CREATION_PATH
    else process.env.FRAYMUS_CREATION_PATH = previousPath
    await t.done()
  }
})

test('queued replies do not inherit later instructions or run excess calls in one round', async () => {
  const t = await tmp()
  try {
    let ran = 0
    const prompts: string[] = []
    const { deps } = fakeDeps(t, { 'duet.enabled': true }, [], {
      toolkit: async () => ({
        tools: { read_skill: async () => ({ ok: true, content: String(++ran), summary: 'read' }) },
        schemas: [],
        systemPrompt: 'test',
        mcpReadOnly: {},
      }),
      chatStream: async ({ messages }) => {
        prompts.push(messages.map((m) => m.content).join('\n'))
        return (async function* () {
          yield {
            done: true,
            message: {
              content: '',
              tool_calls: Array.from({ length: 25 }, () => ({ function: { name: 'read_skill' } })),
            },
          }
        })()
      },
    })
    const engine = new DuetEngine(deps)
    const first = await engine.userMessage('initial prompt', false)
    await engine.userMessage('later instructions', false)
    await engine.runJob(first.id)
    const jobs = await t.store.jobs()
    assert.doesNotMatch(prompts[0], /later instructions/)
    assert.equal(ran, 24)
    assert.match(jobs[first.id].error ?? '', /budget exhausted/)
  } finally {
    await t.done()
  }
})

test('gateway jobs omit local history, require approval even on reads, and stay cancelled', async () => {
  const t = await tmp()
  try {
    await t.store.post({ role: 'user', kind: 'text', text: 'earlier private message' })
    const { deps, calls } = fakeDeps(t, { 'duet.enabled': true }, [
      { tool: { name: 'execute_python', args: { code: 'print(42)' } } },
      { content: 'answer' },
    ])
    const original = deps.chatStream
    deps.chatStream = async (req) => {
      assert.equal(req.gateway, true)
      assert.equal(req.model, 'dev')
      assert.doesNotMatch(JSON.stringify(req.messages), /earlier private message/)
      return original(req)
    }
    const engine = new DuetEngine(deps)
    const job = await engine.userMessage('test', false, {
      profile: 'claude',
      mode: 'supervised',
      gatewayModel: 'dev',
    })
    const running = engine.drain()
    const card = await pendingCard(t.store)
    assert.match(card.risk, /gateway model dev/)
    await engine.cancel(job.id)
    await running
    const jobs = await t.store.jobs()
    const approvals = await t.store.approvals()
    assert.equal(jobs[job.id].status, 'cancelled')
    assert.equal(approvals[card.id].decidedBy, 'cancelled')
    assert.equal(calls.holds.length, 0)
    assert.equal(calls.model, 1)
  } finally {
    await t.done()
  }
})

test('engine watcher: baseline silent, unchanged silent with no model call, change posts first, quiet hours and rate limit hold', async () => {
  const t = await tmp()
  let payload = 'closed'
  const settings: Record<string, unknown> = { 'duet.enabled': true, 'duet.watch.mqtt': true }
  const { deps, calls } = fakeDeps(t, settings, [], {
    watchDeps: async () => ({
      mqttMessages: async () => ({ available: true, messages: [{ topic: 'nomad/door', payload }] }),
    }),
  })
  const e = new DuetEngine(deps)
  assert.equal(await e.runWatcher('mqtt'), 'baseline')
  assert.equal(await e.runWatcher('mqtt'), 'unchanged')
  assert.equal(calls.ask, 0)
  const initial = await t.store.messages()
  assert.equal(initial.length, 0)
  payload = 'open'
  settings['duet.quietHours'] = '00:00-23:59'
  assert.equal(await e.runWatcher('mqtt'), 'quiet-hours')
  settings['duet.quietHours'] = ''
  assert.equal(await e.runWatcher('mqtt'), 'posted')
  const [m] = await t.store.messages()
  assert.equal(m.role, 'duet')
  assert.equal(m.kind, 'alert')
  assert.match(m.text, /door sensor reports open/)
  assert.deepEqual(calls.holds, ['nomad-duet-watch'])
  assert.equal(calls.released, 1)
  assert.equal(calls.notified.length, 1)
  settings['duet.maxPostsPerHour'] = '1'
  payload = 'closed'
  assert.equal(await e.runWatcher('mqtt'), 'rate-limited')
  settings['duet.watch.mqtt'] = false
  assert.equal(await e.runWatcher('mqtt'), 'disabled')
  await t.done()
})

test('engine job: progress posts, GPU lock held per model call only, checkpoint saved, resume after restart', async () => {
  const t = await tmp()
  const script: Script = [
    { tool: { name: 'execute_python', args: { code: 'print(6*7)' } } },
    { tool: { name: 'execute_python', args: { code: 'print(42)' } } },
    { content: 'The answer is 42.' },
  ]
  const { deps, calls } = fakeDeps(t, { 'duet.enabled': true }, script)
  const e = new DuetEngine(deps)
  const job = await e.userMessage('compute 6*7 twice', true)
  await e.drain()
  const jobs = await t.store.jobs()
  const done = jobs[job.id]
  assert.equal(done.status, 'done')
  assert.equal(done.roundsDone, 2)
  const messages = await t.store.messages()
  const texts = messages.map((m) => `${m.kind}:${m.text}`)
  assert.equal(texts.filter((x) => x.startsWith('progress:Step')).length, 2)
  assert.match(texts[texts.length - 1], /Job finished[\s\S]*42/)
  assert.equal(calls.model, 3)
  assert.equal(calls.holds.length, 3)
  assert.equal(calls.released, 3)

  // a job interrupted mid-way (status running, checkpoint after step 1) resumes from step 1 after a restart
  const t2 = await tmp()
  const { deps: d2, calls: c2 } = fakeDeps(t2, { 'duet.enabled': true }, [
    { content: 'Resumed and done.' },
  ])
  await t2.store.updateJobs((j) => {
    j.jr = {
      id: 'jr',
      kind: 'task',
      prompt: 'p',
      status: 'running',
      createdAt: new Date().toISOString(),
      updatedAt: '',
      roundsDone: 1,
      checkpoint: [
        { role: 'system', content: 's' },
        { role: 'user', content: 'p' },
        { role: 'tool', content: '42', tool_name: 'execute_python' },
      ],
    }
  })
  const e2 = new DuetEngine(d2)
  assert.equal(await e2.recover(), 1)
  await e2.drain()
  const { jr } = await t2.store.jobs()
  assert.equal(jr.status, 'done')
  assert.equal(jr.resumes, 1)
  assert.equal(c2.model, 1)
  const recovered = await t2.store.messages()
  const t2msgs = recovered.map((m) => m.text)
  assert.match(t2msgs[0], /resuming this job from step 1/)
  assert.match(t2msgs[t2msgs.length - 1], /Resumed and done/)
  await t.done()
  await t2.done()
})

test('engine job: a high-risk call waits for approval without holding the GPU lock', async () => {
  const t = await tmp()
  const { deps, calls } = fakeDeps(t, { 'duet.enabled': true, 'duet.approvalTimeoutS': '30' }, [
    { tool: { name: 'run_shell', args: { command: 'uname' } } },
    { content: 'Done.' },
  ])
  const e = new DuetEngine(deps)
  const job = await e.userMessage('run uname', true)
  const running = e.drain()
  const card = await pendingCard(t.store)
  assert.equal(calls.holds.length, calls.released, 'no lock held while waiting')
  const waiting = await t.store.jobs()
  assert.equal(waiting[job.id].status, 'waiting_approval')
  await decideApproval(t.store, card.id, 'approve', card.nonce, t.receipts)
  await running
  const finished = await t.store.jobs()
  assert.equal(finished[job.id].status, 'done')
  await t.done()
})

test('notify: off without URL/topic, posts to ntfy when set', async () => {
  assert.equal(await pushNotification('x', { url: undefined, topic: 't' }), 'off')
  assert.equal(await pushNotification('x', { url: 'http://n', topic: 'bad topic' }), 'off')
  let hit = ''
  const fetchImpl = (async (u: string) => ((hit = u), { ok: true })) as any
  assert.equal(await pushNotification('x', { url: 'http://n/', topic: 'nomad', fetchImpl }), 'sent')
  assert.equal(hit, 'http://n/nomad')
})
