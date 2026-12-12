/**
 * Fraymus Ultimate: Autonomous UI Agent Squad planner, human gate, undo and UX audit. Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  AUTO_CLICK_DEFAULT,
  FillUndoStack,
  HUMAN_GATE_KEYWORDS,
  PLANNER_VERSION,
  SQUAD_GREETING,
  UiHumanGate,
  auditSnapshot,
  classifyClick,
  matchField,
  planUiCommand,
  resolveRoute,
  sha256Hex,
  splitClauses,
  stableJson,
  type AuditNode,
  type ClickStep,
  type FieldDescriptor,
  type FillStep,
} from '../../app/utils/agent_tools/ui_agent_squad.js'

const ctx = (extra: Record<string, unknown> = {}) => ({ path: '/home', autoClick: true, ...extra })

test('planner version and greeting are the offline deterministic ones', () => {
  const p = planUiCommand('go to mirror', ctx())
  assert.equal(p.plannerVersion, 'offline-deterministic-planner-v1')
  assert.equal(PLANNER_VERSION, 'offline-deterministic-planner-v1')
  assert.match(SQUAD_GREETING, /Promote, Open GitHub PR, Clear History, Delete, Reset, Restart, Kill, Stop, Shutdown\) always pause for your click/)
  assert.match(SQUAD_GREETING, /Auto-Click starts OFF/)
})

test('@Navigator resolves every main view', () => {
  const cases: [string, string][] = [
    ['go to Mirror', '/mirror'], ['open the supply depot', '/supply-depot'], ['navigate to models', '/settings/models'],
    ['take me to Maestro', '/chat'], ['open chat', '/chat'], ['go to settings', '/settings/system'], ['go home', '/home'],
    ['go to /', '/home'], ['show me the maps page', '/maps'], ['visit docs', '/docs/home'], ['Supply Depot', '/supply-depot'],
  ]
  for (const [cmd, path] of cases) {
    const p = planUiCommand(cmd, ctx())
    assert.equal(p.status, 'planned', cmd)
    assert.equal(p.steps[0].kind, 'navigate', cmd)
    assert.equal((p.steps[0] as { path: string }).path, path, cmd)
    assert.deepEqual(p.agents, ['@Navigator'], cmd)
  }
  assert.equal(resolveRoute('nowhere-land'), null)
  assert.equal(resolveRoute('/mirror')?.inertia, false)
})

test('compound commands split into ordered steps (quick chips)', () => {
  const p = planUiCommand('Go to Mirror and run pre-flight checks', ctx())
  assert.deepEqual(p.steps.map((s) => s.kind), ['navigate', 'preflight'])
  const q = planUiCommand('Go to Supply Depot and run pre-flight checks', ctx())
  assert.equal((q.steps[0] as { path: string }).path, '/supply-depot')
  assert.equal(q.steps[1].kind, 'preflight')
  const a = planUiCommand('Audit UX & UI on this page', ctx())
  assert.deepEqual(a.steps.map((s) => s.kind), ['audit'])
  assert.deepEqual(a.agents, ['@UXAuditor'])
  assert.deepEqual(splitClauses('fill note with "salt and pepper" and then click Save'), ['fill note with "salt and pepper"', 'click Save'])
})

const fields: FieldDescriptor[] = [
  { ref: 'f1', tag: 'input', type: 'text', label: 'Display name', name: 'display_name', value: 'old' },
  { ref: 'f2', tag: 'input', type: 'email', placeholder: 'Email address', value: '' },
  { ref: 'f3', tag: 'textarea', ariaLabel: 'Message to Maestro', value: 'draft' },
  { ref: 'f4', tag: 'input', type: 'password', label: 'Password' },
  { ref: 'f5', tag: 'select', name: 'model', options: ['llama3.1:8b'], value: '' },
  { ref: 'f6', tag: 'input', type: 'text', label: 'Hidden one', visible: false },
]

test('@FormPilot fills by label, placeholder, aria-label and name and records the previous value', () => {
  const s1 = planUiCommand('fill display name with Vaughn', ctx({ fields })).steps[0] as FillStep
  assert.deepEqual([s1.kind, s1.fieldRef, s1.value, s1.previousValue], ['fill', 'f1', 'Vaughn', 'old'])
  const s2 = planUiCommand('type "me@example.com" into email address', ctx({ fields })).steps[0] as FillStep
  assert.deepEqual([s2.fieldRef, s2.value], ['f2', 'me@example.com'])
  const s3 = planUiCommand('set message to maestro to hello there', ctx({ fields })).steps[0] as FillStep
  assert.deepEqual([s3.fieldRef, s3.value, s3.previousValue], ['f3', 'hello there', 'draft'])
  const s4 = planUiCommand('set model to llama3.1:8b', ctx({ fields })).steps[0] as FillStep
  assert.equal(s4.fieldRef, 'f5')
  assert.equal(planUiCommand('fill hidden one with x', ctx({ fields })).steps[0].kind, 'fill')
  assert.equal((planUiCommand('fill hidden one with x', ctx({ fields })).steps[0] as FillStep).fieldRef, null)
})

test('@FormPilot never fills password, hidden or file fields', () => {
  const m = matchField(fields, 'password')
  assert.equal(m.field, null)
  assert.match((m as { reason: string }).reason, /password/)
  const s = planUiCommand('fill password with hunter2', ctx({ fields })).steps[0] as FillStep
  assert.equal(s.fieldRef, null)
})

test('FillUndoStack restores the previous value newest-first', () => {
  const u = new FillUndoStack(2)
  u.push({ fieldRef: 'f1', label: 'Display name', previous: 'old', next: 'a', at: 1 })
  u.push({ fieldRef: 'f1', label: 'Display name', previous: 'a', next: 'b', at: 2 })
  u.push({ fieldRef: 'f2', label: 'Email', previous: '', next: 'c', at: 3 })
  assert.equal(u.size, 2)
  assert.equal(u.undo()?.previous, '')
  assert.equal(u.undo()?.previous, 'a')
  assert.equal(u.undo(), null)
  const r = FillUndoStack.from([{ fieldRef: 'x', label: 'x', previous: 'p', next: 'n', at: 0 }])
  assert.equal(r.peek()?.previous, 'p')
  assert.equal(planUiCommand('undo', ctx()).steps[0].kind, 'undo')
})

const clickables = [
  { ref: 'b1', tag: 'button', text: 'Save' },
  { ref: 'b2', tag: 'button', text: 'Promote' },
  { ref: 'b3', tag: 'button', text: 'Open GitHub PR' },
  { ref: 'b4', tag: 'button', text: 'Clear History' },
  { ref: 'b5', tag: 'button', text: 'Run pre-flight' },
  { ref: 'b6', tag: 'button', text: 'Apply', gate: 'human' },
  { ref: 'b7', tag: 'button', text: 'Models', role: 'tab' },
]

test('@ClickOps auto-clicks safe buttons and tabs only when Auto-Click is ON', () => {
  const on = planUiCommand('click Save', ctx({ clickables })).steps[0] as ClickStep
  assert.deepEqual([on.elementRef, on.requiresHumanGate, on.autoExecute], ['b1', false, true])
  const off = planUiCommand('click Save', ctx({ clickables, autoClick: false })).steps[0] as ClickStep
  assert.deepEqual([off.requiresHumanGate, off.autoExecute], [false, false])
  const tab = planUiCommand('press the Models tab', ctx({ clickables })).steps[0] as ClickStep
  assert.equal(tab.elementRef, 'b7')
})

test('irreversible clicks ALWAYS pause for a human even with autoClick: true', () => {
  const cmds = ['Promote', 'click Promote', 'Open GitHub PR', 'click Open GitHub PR', 'Clear History', 'press clear history',
    'Delete this chat', 'click delete', 'Reset settings', 'remove the model', 'wipe the bank', 'destroy container',
    'force push', 'publish release', 'deploy now', 'uninstall ollama', 'purge cache', 'click Apply']
  for (const c of cmds) {
    const p = planUiCommand(c, ctx({ clickables, autoClick: true }))
    const s = p.steps[0] as ClickStep
    assert.equal(s.kind, 'click', c)
    assert.equal(s.requiresHumanGate, true, c)
    assert.equal(s.autoExecute, false, c)
  }
  for (const k of HUMAN_GATE_KEYWORDS) assert.equal(classifyClick(k).requiresHumanGate, true, k)
  for (const k of ['Save', 'Next', 'Models', 'Run pre-flight', 'Refresh', 'Copy']) assert.equal(classifyClick(k).requiresHumanGate, false, k)
  // a safe-sounding command that resolves to a destructive element is still gated by the element's own label
  const s = planUiCommand('click history', ctx({ clickables: [{ ref: 'z', tag: 'button', text: 'Clear History' }] })).steps[0] as ClickStep
  assert.deepEqual([s.elementRef, s.requiresHumanGate], ['z', true])
})

test('UiHumanGate redeems only a trusted human UI click, once, before expiry', () => {
  let now = 1000
  const g = new UiHumanGate(100, () => now)
  const a = g.request('click', 'Promote', 'promote')
  assert.deepEqual(g.confirm(a.id, 'planner'), { ok: false, error: 'not-human' })
  assert.deepEqual(g.confirm(a.id, 'auto-click'), { ok: false, error: 'not-human' })
  assert.deepEqual(g.confirm(a.id, 'model'), { ok: false, error: 'not-human' })
  assert.deepEqual(g.confirm(a.id, 'ui-click', false), { ok: false, error: 'untrusted-event' })
  assert.equal(g.confirm(a.id, 'ui-click').ok, true)
  assert.deepEqual(g.confirm(a.id, 'ui-click'), { ok: false, error: 'used' })
  assert.deepEqual(g.confirm('forged', 'ui-click'), { ok: false, error: 'unknown' })
  const b = g.request('click', 'Delete', 'delete')
  now += 101
  assert.deepEqual(g.confirm(b.id, 'ui-click'), { ok: false, error: 'expired' })
  const c = g.request('click', 'Reset', 'reset')
  assert.equal(g.cancel(c.id), true)
  assert.deepEqual(g.confirm(c.id, 'ui-click'), { ok: false, error: 'used' })
  assert.notEqual(g.request('a', 'b', null).id, g.request('a', 'b', null).id)
})

const n = (o: Partial<AuditNode>): AuditNode => ({ ref: 'n' + Math.random(), tag: 'div', visible: true, width: 100, height: 40, ...o })

test('@UXAuditor finds each issue class', () => {
  const r = auditSnapshot({
    url: '/mirror', viewportWidth: 800, scrollWidth: 1100,
    nodes: [
      n({ ref: 'h1', tag: 'h1', headingLevel: 1, accessibleName: 'Title' }),
      n({ ref: 'h3', tag: 'h3', headingLevel: 3, accessibleName: 'Jump' }),
      n({ ref: 'i1', tag: 'input', type: 'text', accessibleName: '' }),
      n({ ref: 'i2', tag: 'input', type: 'text', accessibleName: 'Named' }),
      n({ ref: 'i3', tag: 'input', type: 'hidden' }),
      n({ ref: 'img1', tag: 'img', alt: null, src: '/a.png', imgComplete: true, imgNaturalWidth: 10 }),
      n({ ref: 'img2', tag: 'img', alt: '', src: '/missing.png', imgComplete: true, imgNaturalWidth: 0 }),
      n({ ref: 'btn', tag: 'button', accessibleName: '', width: 16, height: 16 }),
      n({ ref: 'a1', tag: 'a', accessibleName: 'inline', width: 30, height: 14, inlineText: true }),
      n({ ref: 'wide', tag: 'table', right: 1100, accessibleName: '' }),
      n({ ref: 'gone', tag: 'img', alt: null, visible: false }),
    ],
  }, '2026-12-12T08:00:00.000Z')
  const by = (rule: string) => r.issues.filter((i) => i.rule === rule).map((i) => i.ref)
  assert.deepEqual(by('form-label'), ['i1'])
  assert.deepEqual(by('img-alt'), ['img1'])
  assert.deepEqual(by('broken-image'), ['img2'])
  assert.deepEqual(by('empty-control'), ['btn'])
  assert.deepEqual(by('target-size'), ['btn'])
  assert.deepEqual(by('heading-order'), ['h3'])
  assert.deepEqual(by('horizontal-overflow'), ['document', 'wide'])
  assert.equal(r.status, 'done')
  assert.deepEqual(r.counts, { errors: 4, warnings: 3, info: 1 })
  assert.match(r.outcome, /^status=done tool=ux_audit url=\/mirror nodes=10 errors=4 warnings=3 info=1$/)
  assert.equal(r.plannerVersion, 'offline-deterministic-planner-v1')
  assert.equal(r.report_sha256, sha256Hex(stableJson({ ...r, report_sha256: undefined })))
})

test('@UXAuditor reports unverified on an empty capture and clean pages as done', () => {
  const e = auditSnapshot({ url: '/', viewportWidth: 800, scrollWidth: 800, nodes: [] })
  assert.equal(e.status, 'unverified')
  assert.equal(e.verify_note, 'DO_NOT_CLAIM_DONE_UNTIL_VERIFIED')
  assert.match(e.outcome, /verify_note=DO_NOT_CLAIM_DONE_UNTIL_VERIFIED/)
  const ok = auditSnapshot({ url: '/', viewportWidth: 800, scrollWidth: 800, nodes: [n({ tag: 'h1', headingLevel: 1, accessibleName: 'x' }), n({ tag: 'button', accessibleName: 'Go' })] })
  assert.deepEqual([ok.status, ok.issues.length], ['done', 0])
  const f = auditSnapshot(null as never)
  assert.equal(f.status, 'failed')
})

test('sha256Hex matches node:crypto', () => {
  for (const s of ['', 'abc', 'é✓ unicode', 'x'.repeat(1000)]) assert.equal(sha256Hex(s), createHash('sha256').update(s).digest('hex'))
})

test('unrecognized text is reported, never guessed into a click', () => {
  const p = planUiCommand('what is the weather', ctx())
  assert.equal(p.status, 'unrecognized')
  assert.equal(p.steps.length, 0)
  assert.equal(planUiCommand('   ', ctx()).status, 'empty')
})

test('Auto-Click defaults to OFF: no click auto-executes unless autoClick is explicitly true', () => {
  assert.equal(AUTO_CLICK_DEFAULT, false)
  const items = [{ ref: 's', tag: 'button', text: 'Save' }]
  const noFlag = planUiCommand('click Save', { path: '/home', clickables: items } as any).steps[0] as ClickStep
  assert.deepEqual([noFlag.requiresHumanGate, noFlag.autoExecute], [false, false])
  // the drawer starts from AUTO_CLICK_DEFAULT under a new session-scoped key, so an old saved ON does not carry over
  const src = readFileSync(new URL('../../inertia/components/ui_squad/UiAgentSquad.tsx', import.meta.url), 'utf8')
  assert.match(src, /load\(K_AUTO, AUTO_CLICK_DEFAULT\)/)
  assert.doesNotMatch(src, /load\(K_AUTO, true/)
  assert.match(src, /K_AUTO = 'uas:autoClick\.v2'/)
})

test('restart, kill, stop service, stop and shutdown ALWAYS pause for a human, even with Auto-Click ON', () => {
  const items = [
    { ref: 'r1', tag: 'button', text: 'Restart' }, { ref: 'k1', tag: 'button', text: 'Kill process' },
    { ref: 's1', tag: 'button', text: 'Stop service' }, { ref: 's2', tag: 'button', text: 'Stop' },
    { ref: 'h1', tag: 'button', text: 'Shutdown' }, { ref: 'ok', tag: 'button', text: 'Save' },
  ]
  const cases: [string, string][] = [
    ['click Restart', 'restart'], ['restart ollama', 'restart'], ['reboot the box', 'restart'], ['press Kill process', 'kill'],
    ['kill the container', 'kill'], ['stop service', 'stop service'], ['stop the ollama service', 'stop service'],
    ['click Stop', 'stop'], ['stop generating', 'stop'], ['shutdown', 'shutdown'], ['shut down the server', 'shutdown'],
    ['click Shutdown', 'shutdown'], ['power off', 'shutdown'],
  ]
  for (const [c, reason] of cases) {
    const s = planUiCommand(c, ctx({ clickables: items, autoClick: true })).steps[0] as ClickStep
    assert.equal(s.kind, 'click', c)
    assert.equal(s.requiresHumanGate, true, c)
    assert.equal(s.autoExecute, false, c)
    assert.equal(s.gateReason, reason, c)
  }
  for (const k of ['restart', 'kill', 'stop service', 'stop', 'shutdown']) assert.ok((HUMAN_GATE_KEYWORDS as readonly string[]).includes(k), k)
  // a safe word that only resolves to a gated element is still gated by the element label
  const s = planUiCommand('click ollama', ctx({ clickables: [{ ref: 'x', tag: 'button', text: 'Restart Ollama' }] })).steps[0] as ClickStep
  assert.deepEqual([s.elementRef, s.requiresHumanGate, s.autoExecute], ['x', true, false])
  // "and restart" starts a new clause instead of hiding inside the previous one
  assert.deepEqual(splitClauses('go to models and restart ollama'), ['go to models', 'restart ollama'])
  // safe controls are unaffected
  for (const k of ['Save', 'Start', 'Next', 'Refresh', 'Status']) assert.equal(classifyClick(k).requiresHumanGate, false, k)
})
