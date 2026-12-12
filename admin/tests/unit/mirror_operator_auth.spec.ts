/**
 * FRAYMUS Mirror operator auth (optional): POST /api/mirror/grant and /api/mirror/handoff. Plain-node suite.
 */
import * as assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  OPERATOR_TOKEN_ENV,
  OPERATOR_TOKEN_HEADER,
  checkOperatorToken,
  configuredOperatorToken,
  presentedOperatorToken,
} from '../../app/utils/fraymus_mirror/operator_auth.js'
import { createMirror } from '../../app/utils/fraymus_mirror/index.js'

const TOKEN = 'unit-test-operator-token-0123456789'

test('off by default: no FRAYMUS_MIRROR_OPERATOR_TOKEN means grant/handoff stay open as before', () => {
  assert.equal(configuredOperatorToken({}), null)
  assert.equal(configuredOperatorToken({ [OPERATOR_TOKEN_ENV]: '   ' }), null)
  assert.deepEqual(checkOperatorToken(null, configuredOperatorToken({})), { ok: true, enforced: false })
  assert.deepEqual(checkOperatorToken('anything', null), { ok: true, enforced: false })
})

test('when set: missing or wrong token is 401, the right one passes (header or Bearer)', () => {
  const conf = configuredOperatorToken({ [OPERATOR_TOKEN_ENV]: '  ' + TOKEN + '\n' })
  assert.equal(conf, TOKEN)
  const missing = checkOperatorToken(presentedOperatorToken(undefined, undefined), conf)
  assert.equal(missing.ok, false)
  assert.equal((missing as { status: number }).status, 401)
  const wrong = checkOperatorToken(presentedOperatorToken('nope', null), conf)
  assert.deepEqual([wrong.ok, (wrong as { status: number }).status], [false, 401])
  const prefix = checkOperatorToken(TOKEN.slice(0, -1), conf)
  assert.equal(prefix.ok, false)
  assert.deepEqual(checkOperatorToken(presentedOperatorToken(TOKEN, null), conf), { ok: true, enforced: true })
  assert.deepEqual(checkOperatorToken(presentedOperatorToken(null, 'Bearer ' + TOKEN), conf), { ok: true, enforced: true })
  assert.equal(presentedOperatorToken(null, 'Basic abc'), null)
})

test('a token shorter than 16 characters fails closed (503) instead of silently opening', () => {
  const conf = configuredOperatorToken({ [OPERATOR_TOKEN_ENV]: 'short' })
  const r = checkOperatorToken('short', conf)
  assert.deepEqual([r.ok, (r as { status: number }).status], [false, 503])
})

test('routes: only grant and handoff carry the operator middleware; it is registered in the kernel', () => {
  const routes = readFileSync(new URL('../../start/routes.ts', import.meta.url), 'utf8')
  assert.match(routes, /router\.post\('\/api\/mirror\/grant', \[FraymusMirrorController, 'grant'\]\)\.use\(middleware\.mirrorOperator\(\)\)/)
  assert.match(routes, /router\.post\('\/api\/mirror\/handoff', \[FraymusMirrorController, 'handoff'\]\)\.use\(middleware\.mirrorOperator\(\)\)/)
  const kernel = readFileSync(new URL('../../start/kernel.ts', import.meta.url), 'utf8')
  assert.match(kernel, /mirrorOperator: \(\) => import\('#middleware\/mirror_operator_auth_middleware'\)/)
  const mw = readFileSync(new URL('../../app/middleware/mirror_operator_auth_middleware.ts', import.meta.url), 'utf8')
  assert.ok(mw.includes('OPERATOR_TOKEN_HEADER') && OPERATOR_TOKEN_HEADER === 'x-fraymus-operator-token')
})

test('the HMAC grant contract is unchanged: grants are still signed and still verified by the dispatcher', async () => {
  const { mkdtemp, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const path = (await import('node:path')).default
  const { ReceiptChain } = await import('../../app/utils/fraymus_mirror/receipts.js')
  const { Store } = await import('../../app/utils/fraymus_mirror/store.js')
  const dir = await mkdtemp(path.join(tmpdir(), 'mirror-auth-'))
  const chainFile = path.join(dir, 'chain.jsonl')
  await writeFile(chainFile, '')
  const m = createMirror({
    store: new Store(dir),
    chain: new ReceiptChain(chainFile),
    fetchImpl: async () => { throw new Error('ECONNREFUSED') },
    exec: async () => ({ stdout: '', stderr: '', exit: 0, timedOut: false }),
    research: { search: async () => [], fetchPage: async (url: string) => ({ ok: false, url, title: '', text: '' }) },
    media: { tts: async () => ({ ok: false }), diffusionModels: async () => null },
  } as any)
  const g: any = await m.issueGrant(['read'])
  assert.ok(g.grant && typeof g.grant === 'object')
  const forged = { ...g.grant, scopes: ['read', 'exec'] }
  const r: any = await m.dispatcher.dispatch('sandbox_exec.run', { handoff: null }, forged)
  assert.equal(r.status, 'BLOCKED')
})
