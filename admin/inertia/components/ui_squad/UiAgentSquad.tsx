/**
 * Fraymus Ultimate: Autonomous UI Agent Squad drawer (@Navigator · @FormPilot · @ClickOps · @UXAuditor).
 * Offline: plans with offline-deterministic-planner-v1 (app/utils/agent_tools/ui_agent_squad.ts), no LLM, no network.
 * Human-gated clicks (Promote, Open GitHub PR, Clear History, Delete, Reset, ...) pause on a card that only a real
 * (isTrusted) click on Confirm can release, even with Auto-Click ON. Only allowlisted safe clicks can ever auto-run,
 * and Auto-Click itself starts OFF (AUTO_CLICK_DEFAULT).
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import '../../css/ui_agent_squad.css'
import {
  AUTO_CLICK_DEFAULT,
  FillUndoStack,
  PLANNER_VERSION,
  SQUAD_GREETING,
  SQUAD_QUICK_CHIPS,
  UiHumanGate,
  auditSnapshot,
  classifyClick,
  matchClickable,
  matchField,
  planUiCommand,
  type AuditReport,
  type UiStep,
} from '../../../app/utils/agent_tools/ui_agent_squad'
import { collectAuditSnapshot, collectClickables, collectFields, elementFor, flash, readFieldValue, setFieldValue } from '~/lib/ui_squad_dom'

type Gate = { id: string; target: string; reason: string | null; ref: string | null; human: boolean; state: 'pending' | 'confirmed' | 'cancelled' | 'failed'; rest: UiStep[] }
type Msg = { id: string; role: 'user' | 'squad'; text: string; at: string; agent?: string; gate?: Gate; report?: AuditReport; undo?: boolean }

const K_MSGS = 'uas:messages'
const K_PENDING = 'uas:pending'
const K_OPEN = 'uas:open'
// v2: the default flipped to OFF; a new key so an old stored "true" from the ON-by-default build is not carried over.
const K_AUTO = 'uas:autoClick:v2'
const K_UNDO = 'uas:undo'

const nowIso = () => new Date().toISOString()
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
const uid = () => Math.random().toString(36).slice(2, 10)
const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms))
function load<T>(k: string, fallback: T, store: Storage = sessionStorage): T {
  try { const v = store.getItem(k); return v ? (JSON.parse(v) as T) : fallback } catch { return fallback }
}
function save(k: string, v: unknown, store: Storage = sessionStorage) { try { store.setItem(k, JSON.stringify(v)) } catch {} }

export type SquadNavigate = (path: string, inertia: boolean) => Promise<'same-page' | 'reloading'>
const fullReloadNavigate: SquadNavigate = async (path) => { window.location.assign(path); return 'reloading' }

const gate = new UiHumanGate()
const undoStack = FillUndoStack.from(load(K_UNDO, []))

export default function UiAgentSquad({ navigate = fullReloadNavigate }: { navigate?: SquadNavigate }) {
  const [open, setOpen] = useState<boolean>(() => load(K_OPEN, false))
  const [autoClick, setAutoClick] = useState<boolean>(() => load(K_AUTO, AUTO_CLICK_DEFAULT, localStorage) === true)
  const [msgs, setMsgs] = useState<Msg[]>(() => load(K_MSGS, [] as Msg[]))
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [undoCount, setUndoCount] = useState(undoStack.size)
  const listRef = useRef<HTMLDivElement>(null)
  const autoRef = useRef(autoClick)
  autoRef.current = autoClick

  useEffect(() => save(K_OPEN, open), [open])
  useEffect(() => save(K_AUTO, autoClick, localStorage), [autoClick])
  useEffect(() => { save(K_MSGS, msgs.slice(-60)); listRef.current?.scrollTo({ top: 1e9 }) }, [msgs])

  const push = useCallback((m: Omit<Msg, 'id' | 'at'>) => setMsgs((p) => [...p, { id: uid(), at: nowIso(), ...m }]), [])
  const patchGate = (gid: string, state: Gate['state']) =>
    setMsgs((p) => p.map((m) => (m.gate?.id === gid ? { ...m, gate: { ...m.gate, state } } : m)))

  const runAudit = useCallback((label = '@UXAuditor') => {
    const report = auditSnapshot(collectAuditSnapshot())
    push({ role: 'squad', agent: label, text: report.summary + '\n' + report.outcome, report })
  }, [push])

  const runSteps = useCallback(async (steps: UiStep[]): Promise<void> => {
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i]
      const rest = steps.slice(i + 1)
      if (s.kind === 'navigate') {
        if (window.location.pathname === s.path) { push({ role: 'squad', agent: '@Navigator', text: 'Already on ' + s.label + '.' }); continue }
        push({ role: 'squad', agent: '@Navigator', text: 'Navigating to ' + s.label + ' (' + s.path + ')…' })
        save(K_PENDING, rest)
        const r = await navigate(s.path, s.inertia)
        if (r === 'reloading') return
        save(K_PENDING, [])
        await sleep(450)
        continue
      }
      if (s.kind === 'audit') { runAudit(); continue }
      if (s.kind === 'undo') { doUndo(); continue }
      if (s.kind === 'fill') {
        const m = matchField(collectFields(), s.target)
        const el = m.field ? elementFor(m.field.ref) : null
        if (!m.field || !el) { push({ role: 'squad', agent: '@FormPilot', text: 'status=unverified: ' + ((m as { reason?: string }).reason ?? 'field not found') + '.' }); continue }
        const previous = readFieldValue(el)
        setFieldValue(el, s.value)
        flash(el)
        const ok = readFieldValue(el) === s.value || m.field.tag === 'select'
        const label = m.field.label || m.field.placeholder || m.field.ariaLabel || m.field.name || s.target
        undoStack.push({ fieldRef: m.field.ref, label, previous, next: s.value, at: Date.now() })
        save(K_UNDO, undoStack.toJSON()); setUndoCount(undoStack.size)
        push({ role: 'squad', agent: '@FormPilot', undo: true, text: (ok ? 'status=done' : 'status=unverified') + ': filled "' + label + '" (was "' + previous.slice(0, 40) + '").' })
        continue
      }
      // click / preflight
      const target = s.kind === 'preflight' ? 'pre-flight' : s.target
      const hit = matchClickable(collectClickables(), target) ?? (s.kind === 'preflight' ? matchClickable(collectClickables(), 'preflight') : null)
      if (!hit) {
        if (s.kind === 'preflight') { push({ role: 'squad', agent: '@ClickOps', text: 'No pre-flight control on this page; running the @UXAuditor pre-flight audit instead.' }); runAudit('@UXAuditor pre-flight'); continue }
        push({ role: 'squad', agent: '@ClickOps', text: 'status=unverified: no visible control matches "' + target + '".' })
        continue
      }
      const v = classifyClick(target, hit.item.text, hit.item.ariaLabel, hit.item.title, hit.item.gate === 'human' ? 'data-ui-gate=human' : null, hit.item.danger ? 'destroy' : null)
      if (v.requiresHumanGate || !autoRef.current) {
        const g = gate.request('click', hit.item.text || target, v.reason)
        const el = elementFor(hit.item.ref)
        if (el) flash(el)
        push({
          role: 'squad', agent: '@ClickOps',
          text: v.requiresHumanGate ? 'Paused: "' + (hit.item.text || target) + '" needs your OK (' + v.reason + '). It only runs if you click Confirm.' : 'Auto-Click is OFF: confirm before I click "' + (hit.item.text || target) + '".',
          gate: { id: g.id, target: hit.item.text || target, reason: v.reason, ref: hit.item.ref, human: v.requiresHumanGate, state: 'pending', rest },
        })
        return // the remaining steps continue only after the human decides
      }
      const el = elementFor(hit.item.ref)
      if (!el) { push({ role: 'squad', agent: '@ClickOps', text: 'status=unverified: the control disappeared before the click.' }); continue }
      flash(el)
      ;(el as HTMLElement).click()
      push({ role: 'squad', agent: '@ClickOps', text: 'status=done: clicked "' + (hit.item.text || target) + '".' })
      await sleep(350)
    }
  }, [navigate, push, runAudit])

  function doUndo() {
    const r = undoStack.undo()
    save(K_UNDO, undoStack.toJSON()); setUndoCount(undoStack.size)
    if (!r) { push({ role: 'squad', agent: '@FormPilot', text: 'Nothing to undo.' }); return }
    const el = elementFor(r.fieldRef)
    if (!el) { push({ role: 'squad', agent: '@FormPilot', text: 'status=unverified: "' + r.label + '" is no longer on this page, so it could not be restored.' }); return }
    setFieldValue(el, r.previous)
    flash(el)
    push({ role: 'squad', agent: '@FormPilot', text: 'status=done: restored "' + r.label + '" to "' + r.previous.slice(0, 40) + '".' })
  }

  // Resume steps left over from a full-page navigation (e.g. into /mirror).
  useEffect(() => {
    const pending = load<UiStep[]>(K_PENDING, [])
    if (pending.length) { save(K_PENDING, []); setOpen(true); window.setTimeout(() => void runSteps(pending), 600) }
  }, [runSteps])

  async function send(text: string) {
    const t = text.trim()
    if (!t || busy) return
    setInput('')
    push({ role: 'user', text: t })
    const plan = planUiCommand(t, { path: window.location.pathname, autoClick: autoRef.current, fields: collectFields(), clickables: collectClickables() })
    push({ role: 'squad', agent: plan.agents.join(' ') || 'Squad', text: plan.status === 'planned' ? 'Plan: ' + plan.summary : plan.summary })
    if (plan.status !== 'planned') return
    setBusy(true)
    try { await runSteps(plan.steps) } finally { setBusy(false) }
  }

  async function decide(m: Msg, confirm: boolean, ev: React.MouseEvent) {
    const g = m.gate
    if (!g || g.state !== 'pending') return
    if (!confirm) { gate.cancel(g.id); patchGate(g.id, 'cancelled'); push({ role: 'squad', agent: '@ClickOps', text: 'Cancelled: "' + g.target + '" was not clicked.' }); return }
    const d = gate.confirm(g.id, 'ui-click', ev.nativeEvent.isTrusted)
    if (!d.ok) { patchGate(g.id, 'failed'); push({ role: 'squad', agent: '@ClickOps', text: 'status=failed: confirmation rejected (' + d.error + ').' }); return }
    const el = elementFor(g.ref)
    if (!el) { patchGate(g.id, 'failed'); push({ role: 'squad', agent: '@ClickOps', text: 'status=unverified: "' + g.target + '" is no longer on the page.' }); return }
    patchGate(g.id, 'confirmed')
    flash(el)
    ;(el as HTMLElement).click()
    push({ role: 'squad', agent: '@ClickOps', text: 'status=done: you confirmed, clicked "' + g.target + '".' })
    if (g.rest.length) { setBusy(true); try { await sleep(350); await runSteps(g.rest) } finally { setBusy(false) } }
  }

  async function copyReport(r: AuditReport) {
    const json = JSON.stringify(r, null, 2)
    try { await navigator.clipboard.writeText(json) } catch {
      const ta = document.createElement('textarea'); ta.value = json; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove()
    }
    push({ role: 'squad', agent: '@UXAuditor', text: 'Copied the audit JSON (sha256 ' + (r.report_sha256 ?? '').slice(0, 12) + '…).' })
  }

  const all: Msg[] = [{ id: 'hello', role: 'squad', agent: 'Squad', text: SQUAD_GREETING, at: msgs[0]?.at ?? nowIso() }, ...msgs]

  return (
    <div data-ui-squad className="uas-root">
      {!open && (
        <button type="button" className="uas-launcher" onClick={() => setOpen(true)} aria-label="Open Autonomous UI Agent Squad" title="Autonomous UI Agent Squad">
          <span className="uas-launcher__dot" aria-hidden="true" />UI Agents
        </button>
      )}
      {open && (
        <section className="uas-drawer" role="dialog" aria-label="Autonomous UI Agent Squad">
          <header className="uas-head">
            <div className="uas-head__titles">
              <h2 className="uas-title">Autonomous UI Agent Squad</h2>
              <p className="uas-sub">@Navigator · @FormPilot · @ClickOps · @UXAuditor</p>
            </div>
            <button type="button" className={'uas-pill' + (autoClick ? ' uas-pill--on' : '')} aria-pressed={autoClick} onClick={() => setAutoClick((v) => !v)} title="Auto-Click allowlisted safe buttons only (state-changing and irreversible actions always pause)">
              Auto-Click {autoClick ? 'ON' : 'OFF'}
            </button>
            <button type="button" className="uas-icon" aria-label="Close UI Agent Squad" onClick={() => setOpen(false)}>×</button>
          </header>
          <div className="uas-chips">
            {SQUAD_QUICK_CHIPS.map((c) => (
              <button type="button" key={c} className="uas-chip" disabled={busy} onClick={() => void send(c)}>{c}</button>
            ))}
          </div>
          <div className="uas-list" ref={listRef} aria-live="polite">
            {all.map((m) => (
              <div key={m.id} className={'uas-msg uas-msg--' + m.role}>
                {m.role === 'squad' && m.agent && <div className="uas-agent">{m.agent}</div>}
                <div className="uas-text">{m.text}</div>
                {m.report && (
                  <div className="uas-report">
                    <div className="uas-report__counts">
                      <span className={'uas-badge uas-badge--' + m.report.status}>status={m.report.status}</span>
                      <span className="uas-badge uas-badge--err">{m.report.counts.errors} errors</span>
                      <span className="uas-badge uas-badge--warn">{m.report.counts.warnings} warnings</span>
                    </div>
                    <ul className="uas-issues">
                      {m.report.issues.slice(0, 8).map((i, k) => (
                        <li key={k} className={'uas-issue uas-issue--' + i.severity}>
                          <b>{i.rule}</b> {i.message}{i.selector ? <code> {i.selector}</code> : null}
                        </li>
                      ))}
                      {m.report.issues.length > 8 && <li className="uas-issue">…and {m.report.issues.length - 8} more in the JSON</li>}
                    </ul>
                    <button type="button" className="uas-small" onClick={() => void copyReport(m.report!)}>Copy JSON report</button>
                  </div>
                )}
                {m.gate && (
                  <div className={'uas-gate' + (m.gate.human ? ' uas-gate--human' : '')}>
                    <div className="uas-gate__title">{m.gate.human ? 'Human-gated action' : 'Click needs your OK'}: <b>{m.gate.target}</b></div>
                    {m.gate.state === 'pending' ? (
                      <div className="uas-gate__row">
                        <button type="button" className="uas-confirm" onClick={(e) => void decide(m, true, e)}>Confirm</button>
                        <button type="button" className="uas-cancel" onClick={(e) => void decide(m, false, e)}>Cancel</button>
                      </div>
                    ) : (
                      <div className="uas-gate__state">{m.gate.state}</div>
                    )}
                  </div>
                )}
                {m.undo && undoCount > 0 && <button type="button" className="uas-small" onClick={doUndo}>Undo</button>}
                <div className="uas-meta"><span className="uas-tag">{PLANNER_VERSION}</span><span>{hhmm(m.at)}</span></div>
              </div>
            ))}
          </div>
          <form className="uas-input" onSubmit={(e) => { e.preventDefault(); void send(input) }}>
            <input className="uas-field" value={input} onChange={(e) => setInput(e.target.value)} placeholder="Tell UI Agents what to navigate, fill, click, or audit..." aria-label="Command for the UI Agent Squad" />
            <button type="submit" className="uas-send" disabled={busy || !input.trim()}>Send</button>
          </form>
        </section>
      )}
    </div>
  )
}

