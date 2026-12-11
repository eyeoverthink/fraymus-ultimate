import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createMirror, MIRROR_LABEL } from '../../app/utils/fraymus_mirror/index.js'
import { ReceiptChain, verifyChain } from '../../app/utils/fraymus_mirror/receipts.js'
import { Store } from '../../app/utils/fraymus_mirror/store.js'
import { staticGuard, DEFAULT_PERMISSIONS, normalizePermissions, repair } from '../../app/utils/fraymus_mirror/sva_gate.js'
import { remoteGuard } from '../../app/utils/fraymus_mirror/synapse.js'
import { SKILL_NAMESPACES } from '../../app/utils/fraymus_mirror/skill_contract.js'
import { permissionConfig } from '../../app/utils/fraymus_mirror/executor.js'

const evidence = {
  items: [{ kind: 'eval', ref: 'evals/run-1.json', sha256: 'a'.repeat(64) }],
  council: { approved: true, approvers: ['vaughn'] },
  tests: { passed: true },
  failurePreservation: true,
}
const trainReq = { model: 'qwen4', dataset: { name: 'notes.csv', format: 'CSV' }, type: 'LoRA', rank: 16 }
const longPage = 'FRAYMUS receipts chain every artifact with SHA-256 hashes so tampering is detected. '.repeat(10)

async function setup(over: Record<string, any> = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'mirror-'))
  const chainFile = path.join(dir, 'chain.jsonl')
  await writeFile(chainFile, '')
  const execCalls: string[] = []
  const m = createMirror({
    store: new Store(dir),
    chain: new ReceiptChain(chainFile),
    fetchImpl: over.fetchImpl ?? (async () => { throw new Error('ECONNREFUSED') }),
    exec: over.exec ?? (async (cmd: string) => (execCalls.push(cmd), { stdout: 'hi\n', stderr: '', exit: 0, timedOut: false })),
    research: over.research ?? {
      search: async () => [{ title: 'Receipts', url: 'https://example.org/r' }],
      fetchPage: async (url: string) => ({ ok: true, url, title: 'Receipts', text: longPage }),
    },
    media: over.media ?? { tts: async () => ({ ok: true, wav: new Uint8Array([82, 73, 70, 70]), engine: 'piper' }), diffusionModels: async () => null },
  })
  const all = await m.issueGrant(['read', 'write', 'network', 'exec', 'browser', 'gpu', 'remote'])
  return { m, chainFile, execCalls, grant: all.grant }
}

// ---------------- the 5 mandatory gate tests ----------------
test('GATE 1: unsigned handoff rejected', async () => {
  const { m, execCalls, grant } = await setup()
  const unsigned = { id: 'x', lang: 'bash', code: 'echo hi', permissions: DEFAULT_PERMISSIONS, approved: true, approver: 'v', issuedAt: new Date().toISOString(), nonce: 'n' }
  const r: any = await m.sva.run(unsigned)
  assert.equal(r.status, 'REJECTED'); assert.match(r.reason, /unsigned/); assert.match(r.receipt, /^[0-9a-f]{64}$/)
  const { handoff } = await m.sva.sign({ code: 'echo hi', approved: true, approver: 'v' })
  const forged: any = await m.sva.run({ ...handoff, code: 'echo pwned' })
  assert.equal(forged.status, 'REJECTED'); assert.match(forged.reason, /bad signature/)
  const unapproved = await m.sva.sign({ code: 'echo hi', approved: false })
  assert.equal(((await m.sva.run(unapproved.handoff)) as any).status, 'REJECTED')
  const viaDispatcher = await m.dispatcher.dispatch('sandbox_exec.run', { handoff: unsigned }, grant)
  assert.equal(viaDispatcher.status, 'BLOCKED')
  const unsignedGrant = await m.dispatcher.dispatch('model_hub.catalog', {}, { ...grant, signature: undefined })
  assert.equal(unsignedGrant.status, 'BLOCKED'); assert.match(String(unsignedGrant.error), /unsigned permission grant/)
  assert.equal(execCalls.length, 0, 'nothing executed')
  const ok: any = await m.sva.run(handoff)
  assert.equal(ok.status, 'OK'); assert.equal(execCalls.length, 1)
  assert.equal(((await m.sva.run(handoff)) as any).reason, 'handoff already used (replay)')
})

test('GATE 2: train without evidence blocked', async () => {
  const { m, grant } = await setup()
  const r: any = await m.council.train(trainReq)
  assert.equal(r.status, 'BLOCKED'); assert.equal(r.gate, '008-G'); assert.equal(r.missing.length, 4)
  const partial: any = await m.council.train({ ...trainReq, evidence: { ...evidence, tests: { passed: false } } })
  assert.equal(partial.status, 'BLOCKED'); assert.deepEqual(partial.missing, ['passing tests (tests.passed: true)'])
  const d = await m.dispatcher.dispatch('train_engine.queue', trainReq, grant)
  assert.equal(d.status, 'BLOCKED')
  const q: any = await m.council.train({ ...trainReq, evidence })
  assert.equal(q.status, 'QUEUED'); assert.equal(q.job.trainer, 'NOT CONNECTED'); assert.equal(q.job.measuredSpeedup, null)
  assert.equal(((await m.council.train({ ...trainReq, rank: 4, evidence })) as any).status, 'INVALID')
})

test('GATE 3: tampered receipt fails', async () => {
  const { m, chainFile } = await setup()
  await m.registry.setActive('qwen4')
  const q: any = await m.council.train({ ...trainReq, evidence })
  assert.ok((await m.chain.verify()).ok)
  const lines = (await readFile(chainFile, 'utf8')).trim().split('\n')
  const tampered = lines.map((l, i) => (i === 1 ? l.replace('active model qwen4', 'active model evil') : l))
  assert.equal(verifyChain(tampered).ok, false)
  await writeFile(chainFile, tampered.join('\n') + '\n')
  assert.equal((await m.chain.verify()).ok, false)
  assert.equal(await m.chain.find(q.job.receipt), null, 'a receipt after the tamper is no longer trusted')
  const ex: any = await m.council.export({ jobId: q.job.id, format: 'GGUF', receipt: q.job.receipt })
  assert.equal(ex.status, 'BLOCKED')
  assert.equal(verifyChain(lines.filter((_, i) => i !== 1)).ok, false, 'a deleted line also fails')
})

test('GATE 4: browser without permission blocked', async () => {
  const { m, chainFile } = await setup()
  const r: any = await m.research.browser({ browser: false }, { type: 'open', url: 'https://example.org' })
  assert.equal(r.status, 'BLOCKED')
  const noScope = (await m.issueGrant(['read', 'network'])).grant
  const d = await m.dispatcher.dispatch('browser_use.action', { url: 'https://example.org' }, noScope)
  assert.equal(d.status, 'BLOCKED'); assert.match(String(d.error), /missing scope: browser/)
  const log = await m.store.readLog('browser-use')
  assert.equal((log[0] as any).status, 'BLOCKED')
  assert.match(await readFile(chainFile, 'utf8'), /mirror:browser:blocked/)
  const allowed: any = await m.research.browser({ browser: true }, { type: 'open', url: 'https://example.org' })
  assert.equal(allowed.status, 'OK')
})

test('GATE 5: export without receipt blocked, and unsecured remote blocked', async () => {
  const { m, grant } = await setup()
  const q: any = await m.council.train({ ...trainReq, evidence })
  assert.equal(((await m.council.export({ jobId: q.job.id, format: 'GGUF' })) as any).status, 'BLOCKED')
  assert.equal(((await m.council.export({ jobId: q.job.id, format: 'GGUF', receipt: 'f'.repeat(64) })) as any).status, 'BLOCKED')
  const blockedRec = (await m.chain.lines()).map((l) => JSON.parse(l)).find((r) => r.action === 'mirror:council:export_blocked')
  assert.equal(((await m.council.export({ jobId: q.job.id, format: 'GGUF', receipt: blockedRec.hash })) as any).status, 'BLOCKED', 'a receipt of another kind is refused')
  const ok: any = await m.council.export({ jobId: q.job.id, format: 'GGUF', receipt: q.job.receipt })
  assert.equal(ok.status, 'EXPORTED_MANIFEST'); assert.match(ok.receipt, /^[0-9a-f]{64}$/)
  assert.equal(remoteGuard({ host: '0.0.0.0' }).allowed, false)
  assert.equal(remoteGuard({ host: '127.0.0.1', tunnel: 'cloudflare', password: 'short' }).allowed, false)
  const pub: any = remoteGuard({ host: '0.0.0.0', password: 'a-long-enough-password', disableTools: false })
  assert.equal(pub.allowed, true); assert.equal(pub.disableTools, true); assert.ok(!JSON.stringify(pub).includes('a-long-enough-password'))
  const d = await m.dispatcher.dispatch('remote_tunnel.check', { host: '0.0.0.0' }, grant)
  assert.equal(d.status, 'BLOCKED')
})

// ---------------- module tests ----------------
test('Agent 1 Registry: catalog, active-model receipt, honest NOT CONNECTED', async () => {
  const { m } = await setup()
  const cat = await m.registry.catalog()
  assert.equal(cat.backend.status, 'NOT CONNECTED')
  for (const n of ['Qwen4', 'Qwen3.8-27B', 'Gemma 4', 'DeepSeek-V4', 'Kimi K3', 'GLM-5.3', 'MiniMax-H3', 'Qwen-Image-2.1', 'FLUX', 'Z-Image', 'Wan'])
    assert.ok(cat.models.some((x) => x.name === n), n)
  const s: any = await m.registry.setActive('gemma-4')
  assert.match(s.receipt, /^[0-9a-f]{64}$/)
  assert.equal((await m.registry.openaiModels()).status, 503)
  const c: any = await m.registry.chatCompletions({ messages: [{ role: 'user', content: 'hi' }] })
  assert.equal(c.status, 503); assert.match(c.body.error.message, /^NOT CONNECTED/)
  const fetchImpl = async (url: string) => ({ ok: true, status: 200, json: async () => (url.endsWith('/api/tags') ? { models: [{ name: 'llama3.1:8b' }] } : { choices: [{ message: { content: 'real' } }] }), text: async () => '' })
  const live = await setup({ fetchImpl })
  const models: any = await live.m.registry.openaiModels()
  assert.equal(models.status, 200); assert.deepEqual(models.body.data.map((x: any) => x.id), ['llama3.1:8b'])
  const d = await live.m.dispatcher.dispatch('inference_api.chat', { model: 'llama3.1:8b', messages: [{ role: 'user', content: 'hi' }] }, live.grant)
  assert.equal(d.status, 'OK'); assert.equal((d.output as any).body.choices[0].message.content, 'real')
})

test('Agent 3 SVA Gate: permissions default, static guard, self-heal + dedup, permissions on the container', async () => {
  assert.deepEqual(normalizePermissions(undefined), { read: true, write: false, network: false, browser: false, sandbox: true })
  assert.equal(normalizePermissions({ sandbox: false }).sandbox, true)
  const p = DEFAULT_PERMISSIONS
  assert.ok(staticGuard('rm -rf /work', p).includes('rm -rf'))
  assert.ok(staticGuard('rm -fr x', p).includes('rm -rf'))
  assert.ok(staticGuard('cat ../../etc/passwd', p).some((h) => /traversal/.test(h)))
  assert.ok(staticGuard('cat /etc/shadow', p).some((h) => /\/etc/.test(h)))
  assert.ok(staticGuard('curl -s http://x', p).some((h) => /network/.test(h)))
  assert.ok(staticGuard('ls /var/run/docker.sock', p).length > 0)
  assert.deepEqual(staticGuard('curl -s https://example.com', { ...p, network: true }), [])
  assert.deepEqual(staticGuard('echo ok && ls /work', p), [])
  let n = 0
  const { m } = await setup({ exec: async (cmd: string) => (++n, cmd.includes('python3') ? { stdout: 'ok', stderr: '', exit: 0, timedOut: false } : { stdout: '', stderr: 'sh: 1: python: not found', exit: 127, timedOut: false }) })
  const { handoff } = await m.sva.sign({ code: 'python -c "print(1)"', approved: true, approver: 'v' })
  const r: any = await m.sva.run(handoff)
  assert.equal(r.status, 'OK'); assert.equal(r.attempts.length, 2); assert.equal(r.attempts[1].fix, 'python -> python3')
  const blocked: any = await m.sva.run((await m.sva.sign({ code: 'rm -rf /work', approved: true, approver: 'v' })).handoff)
  assert.equal(blocked.status, 'REJECTED'); assert.match(blocked.reason, /rm -rf/)
  let calls = 0
  const flaky = await setup({ exec: async () => (++calls, { stdout: '', stderr: 'boom', exit: 1, timedOut: false }) })
  const f: any = await flaky.m.sva.run((await flaky.m.sva.sign({ code: 'false', approved: true, approver: 'v' })).handoff)
  assert.equal(f.status, 'FAILED'); assert.equal(calls, 1, 'no repair known -> no blind retries')
  assert.equal(repair('a\r\nb', 'bash', { stdout: '', stderr: '', exit: 1 })?.fix, 'stripped CR line endings')
  const cfg = permissionConfig('ls', DEFAULT_PERMISSIONS, 'img')
  assert.equal(cfg.HostConfig.NetworkMode, 'none'); assert.equal(cfg.NetworkDisabled, true)
})

test('Dispatcher: 12 namespaces, HEALED status, 2-turn dedup guard, ToolReceipt chain', async () => {
  const { m, grant, chainFile } = await setup()
  assert.deepEqual([...m.dispatcher.namespaces()].sort(), [...SKILL_NAMESPACES].sort())
  const h = await m.dispatcher.dispatch('model_hub.set_active', { id: ' Qwen4 ' }, grant)
  assert.equal(h.status, 'HEALED'); assert.equal(h.receipt.attempts, 2)
  for (const k of ['receiptId', 'correlationId', 'toolName', 'argsSha256', 'outputSha256', 'prevReceiptHash', 'status', 'attempts', 'timestampUtc']) assert.ok(k in h.receipt, k)
  const sp = await m.dispatcher.dispatch('model_hub.set_active', { id: 'Qwen 4' }, grant)
  assert.equal(sp.status, 'HEALED', 'display name with a space heals to the catalog id')
  const bad = { id: 'no-such-model' }
  assert.equal((await m.dispatcher.dispatch('model_hub.set_active', bad, grant)).status, 'FAILED')
  const again = await m.dispatcher.dispatch('model_hub.set_active', bad, grant)
  assert.equal(again.status, 'BLOCKED'); assert.match(String(again.error), /dedup/)
  await m.dispatcher.dispatch('model_hub.catalog', {}, grant)
  await m.dispatcher.dispatch('model_hub.catalog', {}, grant)
  assert.equal((await m.dispatcher.dispatch('model_hub.set_active', bad, grant)).status, 'FAILED', 'outside the 2-turn window it may run again')
  const lines = (await readFile(chainFile, 'utf8')).trim().split('\n')
  assert.ok(verifyChain(lines).ok)
  assert.equal(JSON.parse(lines[lines.length - 1]).prev_hash, JSON.parse(lines[lines.length - 2]).hash)
})

test('Agent 4 research: no search = no report; full pages cited', async () => {
  const none = await setup({ research: { search: async () => [], fetchPage: async () => ({ ok: false, url: '' }) } })
  assert.equal(((await none.m.research.deepResearch('what is fraymus')) as any).status, 'REFUSED')
  const unread = await setup({ research: { search: async () => [{ title: 't', url: 'https://x' }], fetchPage: async (u: string) => ({ ok: false, url: u }) } })
  assert.equal(((await unread.m.research.deepResearch('fraymus receipts')) as any).status, 'REFUSED')
  const { m } = await setup()
  const r: any = await m.research.deepResearch('how do FRAYMUS receipts detect tampering')
  assert.equal(r.status, 'OK'); assert.match(r.report, /\[S1\]/); assert.match(r.report, /https:\/\/example\.org\/r/)
})

test('Agent 5 media: provenance required, slots honest, LoRA flow order', async () => {
  const { m } = await setup()
  assert.equal(((await m.media.generate({ kind: 'tts', text: 'hi' })) as any).status, 'REJECTED')
  assert.equal(((await m.media.generate({ kind: 'tts', text: 'hi', provenance: { source: 'Robot', prompt: 'p', model: 'm' } })) as any).status, 'REJECTED')
  assert.equal(((await m.media.generate({ kind: 'tts', text: 'hi', provenance: { source: 'Licensed', prompt: 'p', model: 'm' } })) as any).status, 'REJECTED')
  const ok: any = await m.media.generate({ kind: 'tts', text: 'hi', provenance: { source: 'AI', prompt: 'say hi', model: 'piper', lora: null } })
  assert.equal(ok.status, 'OK'); assert.match(ok.receipt, /^[0-9a-f]{64}$/)
  assert.ok((await m.media.slots()).every((s) => s.status === 'NOT CONNECTED'))
  assert.equal(((await m.media.generate({ kind: 'image', slot: 'flux', provenance: { source: 'Human', prompt: 'p', model: 'flux' } })) as any).status, 'NOT CONNECTED')
  const s1: any = await m.media.loraStep({ step: 'caption', data: { dataset: 'x' } })
  assert.equal(s1.next, 'rank')
  assert.equal(((await m.media.loraStep({ flowId: s1.flowId, step: 'train' })) as any).status, 'BLOCKED')
  assert.equal(((await m.media.loraStep({ flowId: s1.flowId, step: 'rank', data: { rank: 16 } })) as any).next, 'train')
  assert.equal(((await m.media.loraStep({ flowId: s1.flowId, step: 'train', data: {} })) as any).status, 'BLOCKED')
})

test('Agent 6 Synapse: connect agents with correlation UUID + receipt; label', async () => {
  const { m, grant } = await setup()
  await m.registry.setActive('qwen4')
  const d = await m.dispatcher.dispatch('agent_bridge.connect', { agent: 'codex' }, grant)
  assert.equal(d.status, 'OK')
  const o: any = d.output
  assert.match(o.correlationId, /^[0-9a-f-]{36}$/); assert.equal(o.env.OPENAI_MODEL, 'qwen4'); assert.match(o.launch, /codex/)
  assert.equal(((await m.synapse.connect('cursor', 'qwen4')) as any).status, 'INVALID')
  assert.match(MIRROR_LABEL, /Mirror, not copy/)
})

test('receipts: Python-written lines (floats like 0.0) verify; an edit still fails', async () => {
  const { createHash } = await import('node:crypto')
  const h = (t: string) => createHash('sha256').update(t).digest('hex')
  const G = verifyChain([]).head
  const body = `{"action":"schedule:heartbeat","inputs":[],"meta":{"duration_s":0.0,"exit":0},"note":"exit=0","outputs":[],"prev_hash":"${G}","seq":1,"ts":"2026-12-11T20:31:00+00:00"}`
  const hash = h(body)
  const line = body.replace('"inputs"', `"hash":"${hash}","inputs"`)
  assert.equal(verifyChain([line]).ok, true)
  assert.equal(verifyChain([line.replace('"exit":0', '"exit":1')]).ok, false)
})
