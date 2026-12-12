/**
 * FRAYMUS ECS Registry & Entity Composer (patch 19): catalog, composition and stacking, the always-on comp.gate,
 * PermissionGrant + ConfirmationGate + ReceiptChain integration, and operator auth on the state-changing routes.
 * Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import EcsController from '../../app/controllers/ecs_controller.js'
import { ConfirmationGate } from '../../app/utils/agent_tools/action_guard.js'
import { ReceiptChain, verifyChain } from '../../app/utils/fraymus_mirror/receipts.js'
import { signGrant, type PermissionScope } from '../../app/utils/fraymus_mirror/skill_contract.js'
import {
  BLUEPRINTS,
  COMPONENTS,
  GATE_ID,
  compose,
  createEcs,
  expandBlueprint,
  isRegistryComposed,
  planAction,
  validateCatalog,
  type Entity,
} from '../../app/utils/ecs/index.js'

const KEY = randomBytes(32)
const grant = (scopes: PermissionScope[], over: Record<string, unknown> = {}) =>
  signGrant({ sessionId: 'test-session', scopes, sandboxEnabled: true, allowedPaths: ['/work'], issuedAt: new Date().toISOString(), ...over } as any, KEY)

async function setup() {
  const dir = await mkdtemp(path.join(tmpdir(), 'ecs-'))
  const file = path.join(dir, 'chain.jsonl')
  await writeFile(file, '')
  const chain = new ReceiptChain(file)
  const ecs = createEcs({ chain, key: async () => KEY, confirmations: new ConfirmationGate({ ttlMs: 60_000 }) })
  const lines = async () => (await readFile(file, 'utf8')).split('\n').filter(Boolean)
  return { ecs, chain, lines }
}
const entityOf = (spec: Parameters<typeof compose>[0]): Entity => {
  const r = compose(spec)
  assert.ok(r.ok, JSON.stringify(r))
  return (r as { entity: Entity }).entity
}

test('catalog: 15 atomic components, 7 blueprints, comp.gate the only always-on one, self-check clean', () => {
  assert.equal(COMPONENTS.length, 15)
  assert.equal(new Set(COMPONENTS.map((c) => c.id)).size, 15)
  for (const id of ['comp.browser', 'comp.capture', 'comp.scraper', 'comp.stealth', 'comp.ocr', 'comp.gate'])
    assert.ok(COMPONENTS.some((c) => c.id === id), id)
  assert.deepEqual(COMPONENTS.filter((c) => c.alwaysOn).map((c) => c.id), [GATE_ID])
  assert.deepEqual(BLUEPRINTS.map((b) => b.id), ['@Photographer', '@UXAuditor', '@DatasetHarvester', '@WorkflowOperator', '@DeepResearcher', '@VisualRemixer', '@OuroborosBuilder'])
  assert.deepEqual(validateCatalog(), [])
  for (const c of COMPONENTS) for (const o of c.ops) assert.ok(['none', 'write', 'outward', 'destructive'].includes(o.effect), c.id + '.' + o.name)
})

test('every blueprint composes, always carries comp.gate first, and is deterministic', () => {
  for (const b of BLUEPRINTS) {
    const e = entityOf({ blueprints: [b.id] })
    assert.equal(e.components[0], GATE_ID, b.id)
    for (const c of b.components) assert.ok(e.components.includes(c), b.id + ' ' + c)
    assert.equal(entityOf({ blueprints: [b.id] }).id, e.id)
    assert.ok(Object.isFrozen(e) && Object.isFrozen(e.components))
    assert.ok(isRegistryComposed(e))
  }
})

test('stacking: extends is transitive, blueprints merge as a set, order does not change the entity', () => {
  const remixer = expandBlueprint('@VisualRemixer')
  assert.deepEqual(remixer.blueprints, ['@Photographer', '@VisualRemixer'])
  for (const c of ['comp.browser', 'comp.capture', 'comp.ocr', 'comp.imagegen', 'comp.remix']) assert.ok(remixer.components.includes(c), c)
  const ouro = expandBlueprint('@OuroborosBuilder')
  assert.deepEqual(ouro.blueprints, ['@WorkflowOperator', '@UXAuditor', '@OuroborosBuilder'])
  for (const c of ['comp.workflow', 'comp.sandbox', 'comp.audit', 'comp.repo']) assert.ok(ouro.components.includes(c), c)
  const a = entityOf({ blueprints: ['@Photographer', '@DeepResearcher'] })
  const b = entityOf({ blueprints: ['@DeepResearcher', '@Photographer', '@Photographer'] })
  assert.equal(a.id, b.id)
  assert.deepEqual(a.components, b.components)
  assert.equal(new Set(a.components).size, a.components.length)
  const plus = entityOf({ blueprints: ['@Photographer'], components: ['comp.search'] })
  assert.ok(plus.components.includes('comp.search') && plus.id !== entityOf({ blueprints: ['@Photographer'] }).id)
})

test('composition rules: unknown ids, unmet requires, empty entities and removing comp.gate are errors', () => {
  const bad = (spec: any, re: RegExp) => {
    const r = compose(spec)
    assert.equal(r.ok, false, JSON.stringify(spec))
    assert.ok((r as any).errors.some((e: string) => re.test(e)), JSON.stringify(r))
  }
  bad({ components: ['comp.nope'] }, /unknown component comp\.nope/)
  bad({ blueprints: ['@Nobody'] }, /unknown blueprint/)
  bad({ components: ['comp.capture'] }, /comp\.capture requires comp\.browser/)
  bad({ components: ['comp.stealth'] }, /requires one of comp\.browser, comp\.scraper/)
  bad({ components: ['comp.research'] }, /requires comp\.search/)
  bad({ components: ['comp.repo'] }, /requires comp\.sandbox/)
  bad({}, /at least one/)
  bad({ components: [GATE_ID] }, /at least one/)
  bad({ blueprints: ['@Photographer'], exclude: [GATE_ID] }, /cannot be removed/)
  bad({ blueprints: ['@Photographer'], exclude: ['comp.browser'] }, /comp\.capture requires comp\.browser/)
  const ok = entityOf({ blueprints: ['@Photographer'], exclude: ['comp.ocr'] })
  assert.ok(!ok.components.includes('comp.ocr') && ok.components.includes(GATE_ID))
})

test('comp.gate cannot be bypassed: edited entities, missing components and unknown ops are blocked', () => {
  const e = entityOf({ blueprints: ['@Photographer'] })
  const noGate = { ...e, components: e.components.filter((c) => c !== GATE_ID) } as Entity
  assert.equal(planAction(noGate, { component: 'comp.browser', op: 'open' }).decision, 'BLOCKED')
  const widened = { ...e, components: [...e.components, 'comp.sandbox'] } as Entity
  assert.equal(planAction(widened, { component: 'comp.sandbox', op: 'run' }).decision, 'BLOCKED')
  assert.match(planAction(e, { component: 'comp.sandbox', op: 'run' }).reason!, /has no comp\.sandbox/)
  assert.match(planAction(e, { component: 'comp.browser', op: 'rm_rf' }).reason!, /no operation/)
  assert.equal(planAction(e, { component: 'comp.ocr', op: 'read_text' }).decision, 'NEEDS_GRANT')
  assert.equal(planAction(e, { component: 'comp.browser', op: 'open' }).decision, 'NEEDS_GRANT_AND_CONFIRMATION')
  assert.equal(planAction(e, { component: GATE_ID, op: 'check' }).decision, 'ALLOWED')
  const h = entityOf({ blueprints: ['@DatasetHarvester'] })
  assert.equal(planAction(h, { component: 'comp.stealth', op: 'profile' }).decision, 'ALLOWED')
  const o = entityOf({ blueprints: ['@OuroborosBuilder'] })
  assert.equal(planAction(o, { component: 'comp.sandbox', op: 'run' }).confirmationRequired, true)
  assert.equal(planAction(o, { component: 'comp.repo', op: 'force_push' }).effect, 'destructive')
})

test('grant integration: unsigned, forged, expired, sandbox-off and missing-scope grants are blocked and receipted', async () => {
  const { ecs, lines } = await setup()
  const spawned = await ecs.spawn({ blueprints: ['@Photographer'] })
  assert.ok(spawned.ok && spawned.receipt)
  const e = ecs.get((spawned as any).entity.id)!
  const act = { component: 'comp.capture', op: 'screenshot' }
  const cases: [unknown, RegExp][] = [
    [undefined, /no permission grant/],
    [{ ...grant(['browser', 'write']), signature: 'x' }, /unsigned/],
    [{ ...grant(['browser', 'write']), scopes: ['browser', 'write', 'exec'] }, /bad grant signature/],
    [signGrant({ sessionId: 's', scopes: ['browser', 'write'], sandboxEnabled: true, allowedPaths: ['/work'], issuedAt: '2020-01-01T00:00:00.000Z' }, KEY), /expired/],
    [signGrant({ sessionId: 's', scopes: ['browser', 'write'], sandboxEnabled: false, allowedPaths: ['/work'], issuedAt: new Date().toISOString() }, KEY), /sandbox/],
    [signGrant({ sessionId: 's', scopes: ['browser', 'write'], sandboxEnabled: true, allowedPaths: ['/work'], issuedAt: new Date().toISOString() }, randomBytes(32)), /bad grant signature/],
    [grant(['browser']), /missing scope: write/],
  ]
  for (const [g, re] of cases) {
    const out = await ecs.gate.evaluate(e, act, { grant: g })
    assert.equal(out.status, 'BLOCKED')
    assert.match(String(out.reason), re)
    assert.equal(out.executed, false)
  }
  const ok = await ecs.gate.evaluate(e, act, { grant: grant(['browser', 'write']) })
  assert.equal(ok.status, 'APPROVED')
  assert.equal(ok.executed, false)
  const chain = await lines()
  assert.equal(chain.length, 1 + cases.length + 1)
  assert.deepEqual(verifyChain(chain).ok, true)
  assert.equal(JSON.parse(chain[0]).action, 'ecs:entity:spawned')
  assert.equal(JSON.parse(chain[chain.length - 1]).action, 'ecs:action:approved')
  assert.equal(chain.filter((l) => JSON.parse(l).action === 'ecs:action:blocked').length, cases.length)
})

test('confirmation integration: outward/destructive needs a one-time UI token bound to entity, op, target and input', async () => {
  const { ecs, lines } = await setup()
  const e = ((await ecs.spawn({ blueprints: ['@OuroborosBuilder'] })) as any).entity as Entity
  const g = grant(['network', 'write', 'exec', 'browser', 'read'])
  const act = { component: 'comp.repo', op: 'open_pr', target: 'eyeoverthink/example', input: { title: 'x' } }
  assert.equal((await ecs.gate.evaluate(e, act, { grant: g })).status, 'PENDING_CONFIRMATION')
  const req = await ecs.gate.requestConfirmation(e, act)
  assert.ok(req.ok)
  const token = (req as any).uiToken as string
  assert.ok(!JSON.stringify((req as any).pending).includes(token))
  // the model presenting a real token burns it
  const modelTry = await ecs.gate.evaluate(e, act, { grant: g, confirmation: { token, issuedBy: 'model' } })
  assert.match(String(modelTry.reason), /not_ui/)
  assert.match(String((await ecs.gate.evaluate(e, act, { grant: g, confirmation: { token, issuedBy: 'ui' } })).reason), /reused/)
  // a token for one target/input does not cover another
  const t2 = ((await ecs.gate.requestConfirmation(e, act)) as any).uiToken
  const other = await ecs.gate.evaluate(e, { ...act, target: 'eyeoverthink/other' }, { grant: g, confirmation: { token: t2, issuedBy: 'ui' } })
  assert.match(String(other.reason), /scope_mismatch/)
  // the right token from the UI approves exactly once
  const t3 = ((await ecs.gate.requestConfirmation(e, act)) as any).uiToken
  assert.equal((await ecs.gate.evaluate(e, act, { grant: g, confirmation: { token: t3, issuedBy: 'ui' } })).status, 'APPROVED')
  assert.match(String((await ecs.gate.evaluate(e, act, { grant: g, confirmation: { token: t3, issuedBy: 'ui' } })).reason), /reused/)
  // a confirmation never replaces the grant
  const t4 = ((await ecs.gate.requestConfirmation(e, act)) as any).uiToken
  assert.match(String((await ecs.gate.evaluate(e, act, { grant: grant(['read']), confirmation: { token: t4, issuedBy: 'ui' } })).reason), /missing scope/)
  // write-only ops do not mint confirmations
  assert.equal((await ecs.gate.requestConfirmation(e, { component: 'comp.workflow', op: 'run_step' })).ok, false)
  const chain = await lines()
  assert.ok(verifyChain(chain).ok)
  assert.ok(!chain.some((l) => l.includes(token) || l.includes(t3)), 'confirmation tokens never reach the receipt chain')
})

// ── routes ──────────────────────────────────────────────────────────────────────────────────────────────────────────
function fakeCtx(headers: Record<string, string>, body: Record<string, unknown>) {
  const out: { status?: number; body?: any } = {}
  let touched = false
  const ctx: any = {
    params: {},
    request: { header: (n: string) => headers[n.toLowerCase()], body: () => ((touched = true), body), input: (k: string) => ((touched = true), body[k]) },
    response: { status: (c: number) => ((out.status = c), { json: (b: unknown) => ((out.body = b), out) }) },
  }
  return { ctx, out, touched: () => touched }
}

test('routes: spawn, confirmations and dry-run require the Mirror operator token; read-only routes do not', async () => {
  const prev = process.env.FRAYMUS_MIRROR_ADMIN_TOKEN
  const c = new EcsController()
  try {
    for (const method of ['spawn', 'requestConfirmation', 'dryRun'] as const) {
      delete process.env.FRAYMUS_MIRROR_ADMIN_TOKEN
      let f = fakeCtx({}, { blueprints: ['@Photographer'] })
      await c[method](f.ctx)
      assert.equal(f.out.status, 503, method + ' fails closed without a configured token')
      assert.equal(f.touched(), false, method + ' read nothing before auth')
      process.env.FRAYMUS_MIRROR_ADMIN_TOKEN = 'ecs-test-operator-token-0123456789'
      f = fakeCtx({}, { blueprints: ['@Photographer'] })
      await c[method](f.ctx)
      assert.equal(f.out.status, 401, method + ' without a token')
      f = fakeCtx({ authorization: 'Bearer wrong-token-wrong-token' }, {})
      await c[method](f.ctx)
      assert.equal(f.out.status, 401, method + ' with a wrong token')
    }
    const f = fakeCtx({}, { blueprints: ['@UXAuditor'] })
    await c.compose(f.ctx)
    assert.equal(f.out.status, 200)
    assert.equal(f.out.body.entity.components[0], GATE_ID)
    assert.equal((await c.components()).length, 15)
    assert.equal((await c.blueprints()).length, 7)
  } finally {
    if (prev === undefined) delete process.env.FRAYMUS_MIRROR_ADMIN_TOKEN
    else process.env.FRAYMUS_MIRROR_ADMIN_TOKEN = prev
  }
  const routes = await readFile(new URL('../../start/routes.ts', import.meta.url), 'utf8')
  for (const p of ['/components', '/blueprints', '/compose', '/plan', '/entities', '/confirmations', '/dry-run']) assert.ok(routes.includes("'" + p + "', [EcsController"), p)
  assert.match(routes, /\.prefix\('\/api\/ecs'\)/)
  const ctl = await readFile(new URL('../../app/controllers/ecs_controller.ts', import.meta.url), 'utf8')
  for (const m of ['spawn', 'requestConfirmation', 'dryRun']) assert.match(ctl, new RegExp('async ' + m + '\\(ctx: HttpContext\\) \\{\\n    const denied = denyUnlessOperator\\(ctx\\)'))
})
