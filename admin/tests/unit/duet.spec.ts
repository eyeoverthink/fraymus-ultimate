/**
 * Fraymus Ultimate (stage 5): Duet — thread store, risk classes, the approval gate, watchers, background jobs.
 * Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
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
  assert.equal((await again.messages()).length, 3)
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

const pendingCard = async (store: DuetStore) =>
  waitFor(async () =>
    Object.values(await store.approvals()).some((a) => a.status === 'pending')
  ).then(async () => Object.values(await store.approvals()).find((a) => a.status === 'pending')!)

test('approval gate: low risk runs at once; approved runs; denied does not; receipts chain', async () => {
  const t = await tmp()
  const { ran, tools } = gated(t)
  assert.equal((await tools.execute_python({}, {} as any)).ok, true)
  assert.equal(await t.store.approvals().then((a) => Object.keys(a).length), 0)

  const p1 = tools.run_shell({ command: 'echo yes' }, {} as any)
  const c1 = await pendingCard(t.store)
  const thread = (await t.store.messages()).map((m) => m.text).join('\n')
  assert.ok(!thread.includes(c1.nonce), 'nonce never in thread text')
  assert.equal(
    (await decideApproval(t.store, c1.id, 'approve', 'wrong-nonce', t.receipts)).ok,
    false
  )
  assert.equal(
    (await decideApproval(t.store, c1.id, 'approve', c1.nonce, t.receipts)).status,
    'approved'
  )
  assert.equal((await p1).ok, true)
  assert.deepEqual(ran, ['py', 'echo yes'])

  const p2 = tools.run_shell({ command: 'rm -rf /' }, {} as any)
  const c2 = await pendingCard(t.store)
  await decideApproval(t.store, c2.id, 'deny', c2.nonce, t.receipts)
  const r2 = await p2
  assert.equal(r2.ok, false)
  assert.match(r2.content, /denied/)
  assert.ok(!ran.includes('rm -rf /'))
  // a decided approval cannot be decided again
  assert.equal((await decideApproval(t.store, c2.id, 'approve', c2.nonce, t.receipts)).ok, false)

  const lines = (await readFile(join(t.receipts, 'receipts.jsonl'), 'utf8')).trim().split('\n')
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
  const lines = (await readFile(join(t.receipts, 'receipts.jsonl'), 'utf8')).trim().split('\n')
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
  assert.equal((await t.store.approvals()).x.decidedBy, 'restart')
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
  assert.equal((await t.store.messages()).length, 0)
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
  const done = (await t.store.jobs())[job.id]
  assert.equal(done.status, 'done')
  assert.equal(done.roundsDone, 2)
  const texts = (await t.store.messages()).map((m) => `${m.kind}:${m.text}`)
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
  const jr = (await t2.store.jobs()).jr
  assert.equal(jr.status, 'done')
  assert.equal(jr.resumes, 1)
  assert.equal(c2.model, 1)
  const t2msgs = (await t2.store.messages()).map((m) => m.text)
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
  assert.equal((await t.store.jobs())[job.id].status, 'waiting_approval')
  await decideApproval(t.store, card.id, 'approve', card.nonce, t.receipts)
  await running
  assert.equal((await t.store.jobs())[job.id].status, 'done')
  await t.done()
})

test('engine tick: with Duet off, watchers stay quiet but queued background jobs still run', async () => {
  const t = await tmp()
  const { deps, calls } = fakeDeps(t, { 'duet.watch.mqtt': true }, [{ content: 'Ran with Duet off.' }])
  const e = new DuetEngine(deps)
  const job = await e.userMessage('run while off', true)
  const out = await e.tick()
  assert.deepEqual(out, {}, 'no watcher ran')
  for (let i = 0; i < 100 && (await t.store.jobs())[job.id].status !== 'done'; i++) {
    await new Promise((r) => setTimeout(r, 20))
  }
  assert.equal((await t.store.jobs())[job.id].status, 'done')
  assert.equal(calls.model, 1, 'only the job called the model')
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
