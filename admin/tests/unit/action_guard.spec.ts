/**
 * Fraymus Ultimate: UndoJournal and ConfirmationGate (clean-room action guards). Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ConfirmationGate,
  UndoJournal,
  isIrreversible,
  scopeHash,
  stableStringify,
} from '../../app/utils/agent_tools/action_guard.js'

test('UndoJournal undoes newest first and reports the result', async () => {
  const j = new UndoJournal()
  const log: string[] = []
  j.register('write_file', 'wrote a.txt', () => log.push('a'), { path: 'a.txt' })
  j.register('write_file', 'wrote b.txt', () => (log.push('b'), 'removed b'))
  assert.equal(j.size, 2)
  assert.equal(j.peek()?.description, 'wrote b.txt')
  const r = await j.undo()
  assert.deepEqual([r.ok, r.status, r.result, r.remaining], [true, 'undone', 'removed b', 1])
  await j.undo()
  assert.deepEqual(log, ['b', 'a'])
})

test('UndoJournal on an empty stack returns empty, never throws', async () => {
  const j = new UndoJournal()
  const r = await j.undo()
  assert.deepEqual([r.ok, r.status, r.remaining], [false, 'empty', 0])
})

test('UndoJournal is bounded (default depth 10) and evicts the oldest', () => {
  const j = new UndoJournal()
  assert.equal(j.depth, 10)
  let evicted: string | undefined
  const ids: string[] = []
  for (let i = 0; i < 11; i++) {
    const r = j.register('act', 'n' + i, () => i)
    ids.push(r.id)
    evicted = r.evicted ?? evicted
  }
  assert.equal(j.size, 10)
  assert.equal(evicted, ids[0])
  assert.equal(j.list().at(-1)?.description, 'n1')
  assert.throws(() => new UndoJournal({ depth: 0 }), RangeError)
})

test('UndoJournal turns a failing reverse handler into status failed', async () => {
  const j = new UndoJournal({ depth: 3 })
  j.register('pull_model', 'pulled x', async () => {
    throw new Error('disk busy')
  })
  const r = await j.undo()
  assert.deepEqual([r.ok, r.status, r.error, r.remaining], [false, 'failed', 'disk busy', 0])
})

test('UndoJournal.list hides handlers and copies meta', () => {
  const j = new UndoJournal()
  const meta = { k: 1 }
  j.register('a', 'd', () => 0, meta)
  const l = j.list()
  assert.equal('reverse' in l[0], false)
  ;(l[0].meta as any).k = 2
  assert.equal(j.list()[0].meta.k, 1)
})

test('stable scope hashing ignores key order', () => {
  assert.equal(stableStringify({ b: 1, a: [1, { d: 2, c: 3 }] }), '{"a":[1,{"c":3,"d":2}],"b":1}')
  assert.equal(scopeHash('delete_model', { name: 'x', tag: 'y' }), scopeHash('delete_model', { tag: 'y', name: 'x' }))
  assert.notEqual(scopeHash('delete_model', { name: 'x' }), scopeHash('wipe_volume', { name: 'x' }))
  assert.ok(isIrreversible('clear_hindsight_bank') && isIrreversible('force_push') && !isIrreversible('write_file'))
})

test('ConfirmationGate accepts the UI token once for the exact action and scope', () => {
  const g = new ConfirmationGate()
  const { pending, uiToken } = g.request('clear_hindsight_bank', { bank: 'fraymus' }, 'Clear bank fraymus')
  assert.equal('uiToken' in pending, false)
  assert.ok(uiToken.length >= 40)
  assert.match(ConfirmationGate.toolResult(pending), /^status=unverified action=clear_hindsight_bank .*verify_note=DO_NOT_CLAIM_DONE_UNTIL_VERIFIED$/)
  assert.equal(g.listPending().length, 1)
  const ok = g.confirm({ token: uiToken, action: 'clear_hindsight_bank', scope: { bank: 'fraymus' }, issuedBy: 'ui' })
  assert.equal(ok.ok, true)
  const again = g.confirm({ token: uiToken, action: 'clear_hindsight_bank', scope: { bank: 'fraymus' }, issuedBy: 'ui' })
  assert.deepEqual(again, { ok: false, reason: 'reused' })
  assert.equal(g.listPending().length, 0)
})

test('ConfirmationGate rejects expired tokens', () => {
  let t = 1_000_000
  const g = new ConfirmationGate({ ttlMs: 60_000, now: () => t })
  const { uiToken } = g.request('delete_model', { model: 'qwen3:14b' })
  t += 60_001
  assert.deepEqual(g.confirm({ token: uiToken, action: 'delete_model', scope: { model: 'qwen3:14b' }, issuedBy: 'ui' }), {
    ok: false,
    reason: 'expired',
  })
})

test('ConfirmationGate rejects action and scope mismatches and burns the token', () => {
  const g = new ConfirmationGate()
  const a = g.request('wipe_volume', { volume: 'scratch' })
  assert.deepEqual(g.confirm({ token: a.uiToken, action: 'wipe_volume', scope: { volume: 'models' }, issuedBy: 'ui' }), {
    ok: false,
    reason: 'scope_mismatch',
  })
  assert.equal(g.confirm({ token: a.uiToken, action: 'wipe_volume', scope: { volume: 'scratch' }, issuedBy: 'ui' }).ok, false)
  const b = g.request('force_push', { repo: 'x', branch: 'dev' })
  assert.deepEqual(g.confirm({ token: b.uiToken, action: 'delete_model', scope: { repo: 'x', branch: 'dev' }, issuedBy: 'ui' }), {
    ok: false,
    reason: 'action_mismatch',
  })
})

test('ConfirmationGate rejects model-forged and model-presented tokens', () => {
  const g = new ConfirmationGate()
  const { uiToken } = g.request('delete_model', { model: 'm' })
  const forged = 'A'.repeat(43)
  assert.deepEqual(g.confirm({ token: forged, action: 'delete_model', scope: { model: 'm' }, issuedBy: 'ui' }), {
    ok: false,
    reason: 'unknown_token',
  })
  assert.deepEqual(g.confirm({ token: uiToken, action: 'delete_model', scope: { model: 'm' }, issuedBy: 'model' }), {
    ok: false,
    reason: 'not_ui',
  })
  // the real token leaked to the model, so it is burned even for the UI now
  assert.deepEqual(g.confirm({ token: uiToken, action: 'delete_model', scope: { model: 'm' }, issuedBy: 'ui' }), {
    ok: false,
    reason: 'reused',
  })
  assert.deepEqual(g.confirm({ token: 42 as unknown, action: 'delete_model', scope: {}, issuedBy: 'ui' }), {
    ok: false,
    reason: 'malformed',
  })
})

test('ConfirmationGate tokens are unique and pending is bounded; cancel works', () => {
  const g = new ConfirmationGate({ maxPending: 3 })
  const toks = new Set<string>()
  let last
  for (let i = 0; i < 5; i++) {
    last = g.request('delete_model', { i })
    toks.add(last.uiToken)
  }
  assert.equal(toks.size, 5)
  assert.equal(g.listPending().length, 3)
  assert.equal(g.cancel(last!.pending.pendingId), true)
  assert.equal(g.listPending().length, 2)
  assert.equal(g.confirm({ token: last!.uiToken, action: 'delete_model', scope: { i: 4 }, issuedBy: 'ui' }).ok, false)
})
