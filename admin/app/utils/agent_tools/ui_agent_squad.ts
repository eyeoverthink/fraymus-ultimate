/**
 * Fraymus Ultimate: Autonomous UI Agent Squad (clean-room).
 * offline-deterministic-planner-v1: @Navigator, @FormPilot, @ClickOps and @UXAuditor.
 *
 * Pure TypeScript with no DOM, node or npm imports so the same code runs in the unit tests (node --test) and in the
 * browser drawer (inertia/components/ui_squad). No LLM and no network: every plan is a deterministic parse of the text.
 * Irreversible or human-gated clicks (Promote, Open GitHub PR, Clear History, Delete, Reset, ...) ALWAYS pause for a
 * real human click on a confirmation card, even with Auto-Click ON; the planner can never confirm its own gate.
 * Gating is allowlist-first: a click auto-executes only when EVERY label it was matched on is on the safe list
 * (navigation, refresh, copy, pre-flight, ...). Anything else, including state-changing actions such as Save,
 * Apply update, Stop service, Restart, Kill and Trash, needs the human gate. Auto-Click defaults OFF.
 */

/** Auto-Click is opt-in: the drawer starts with it OFF and the planner treats a missing flag as OFF. */
export const AUTO_CLICK_DEFAULT = false

export const PLANNER_VERSION = 'offline-deterministic-planner-v1' as const
export type SquadAgent = '@Navigator' | '@FormPilot' | '@ClickOps' | '@UXAuditor'
export const SQUAD_AGENTS: readonly SquadAgent[] = ['@Navigator', '@FormPilot', '@ClickOps', '@UXAuditor']

// ── Routes (@Navigator) ───────────────────────────────────────────────────────────────────────────────────────────────
export type UiRoute = { path: string; label: string; aliases: string[]; inertia: boolean }
export const UI_ROUTES: readonly UiRoute[] = [
  { path: '/home', label: 'Home', aliases: ['home', 'dashboard', 'command center', 'start page', 'main page', 'root', '/'], inertia: true },
  { path: '/mirror', label: 'Mirror', aliases: ['mirror', 'fraymus mirror', 'synapse', 'mirror panel', 'telemetry'], inertia: false },
  { path: '/supply-depot', label: 'Supply Depot', aliases: ['supply depot', 'supply', 'depot', 'apps', 'app store', 'services'], inertia: true },
  { path: '/settings/models', label: 'Models', aliases: ['models', 'model manager', 'ollama models', 'ai models', 'model settings'], inertia: true },
  { path: '/chat', label: 'Chat / Maestro', aliases: ['chat', 'maestro', 'assistant', 'ai chat', 'agent', 'knowledge base'], inertia: true },
  { path: '/settings/system', label: 'Settings', aliases: ['settings', 'system', 'system settings', 'preferences'], inertia: true },
  { path: '/settings/advanced', label: 'Advanced Settings', aliases: ['advanced', 'advanced settings'], inertia: true },
  { path: '/settings/update', label: 'Updates', aliases: ['update', 'updates', 'software update'], inertia: true },
  { path: '/settings/zim', label: 'Content Library', aliases: ['library', 'content', 'zim', 'content library', 'wikipedia'], inertia: true },
  { path: '/settings/benchmark', label: 'Benchmark', aliases: ['benchmark', 'benchmarks'], inertia: true },
  { path: '/settings/courses', label: 'Courses', aliases: ['courses', 'course', 'lessons'], inertia: true },
  { path: '/settings/support', label: 'Support', aliases: ['support', 'help center'], inertia: true },
  { path: '/maps', label: 'Maps', aliases: ['maps', 'map'], inertia: true },
  { path: '/duet', label: 'Duet', aliases: ['duet'], inertia: true },
  { path: '/about', label: 'About', aliases: ['about'], inertia: true },
  { path: '/docs/home', label: 'Docs', aliases: ['docs', 'documentation', 'manual'], inertia: true },
  { path: '/drug-reference', label: 'Drug Reference', aliases: ['drug reference', 'drugs', 'medications'], inertia: true },
]

export function norm(s: string): string {
  return String(s ?? '').toLowerCase().replace(/[\u2018\u2019\u201c\u201d"']/g, '').replace(/[^a-z0-9/\-\s]/g, ' ').replace(/\s+/g, ' ').trim()
}

export function resolveRoute(target: string): UiRoute | null {
  let t = norm(target).replace(/^(the|my)\s+/, '').replace(/\s+(page|view|screen|tab|panel)$/, '').trim()
  if (!t) return null
  if (t.startsWith('/')) return UI_ROUTES.find((r) => r.path === t || (t === '/' && r.path === '/home')) ?? null
  for (const r of UI_ROUTES) if (r.aliases.includes(t) || norm(r.label) === t) return r
  return null
}

// ── Human gate classification (@ClickOps) ─────────────────────────────────────────────────────────────────────────────
export const HUMAN_GATE_KEYWORDS = [
  'promote', 'open github pr', 'clear history', 'delete', 'remove', 'reset', 'wipe', 'destroy', 'force', 'publish',
  'deploy', 'uninstall', 'purge', 'apply update', 'stop service', 'restart', 'kill', 'trash', 'save',
] as const
const GATE_PATTERNS: { re: RegExp; reason: string }[] = [
  { re: /\bpromot(e|es|ed|ing|ion)\b/, reason: 'promote' },
  { re: /\b(open|create|submit)\s+(a\s+)?(github\s+)?(pr|pull request)\b|\bgithub\s+(pr|pull request)\b/, reason: 'open github pr' },
  { re: /\bclear\b.*\b(history|chat|chats|log|logs|memory|bank|cache|all|data)\b/, reason: 'clear history' },
  { re: /\bdelet(e|es|ed|ing|ion)\b/, reason: 'delete' },
  { re: /\bremov(e|es|ed|ing|al)\b/, reason: 'remove' },
  { re: /\breset(s|ting)?\b|\bfactory\b/, reason: 'reset' },
  { re: /\bwip(e|es|ed|ing)\b/, reason: 'wipe' },
  { re: /\bdestroy(s|ed|ing)?\b/, reason: 'destroy' },
  { re: /\bforce(d|s)?\b|--force\b/, reason: 'force' },
  { re: /\bpublish(es|ed|ing)?\b/, reason: 'publish' },
  { re: /\bdeploy(s|ed|ing|ment)?\b/, reason: 'deploy' },
  { re: /\buninstall(s|ed|ing)?\b/, reason: 'uninstall' },
  { re: /\bpurg(e|es|ed|ing)\b/, reason: 'purge' },
  { re: /\b(erase|drop|truncate|revoke|overwrite|shut ?down)\b/, reason: 'irreversible' },
  { re: /\btrash(es|ed|ing)?\b|\bbin\b|\bdiscard(s|ed|ing)?\b/, reason: 'trash' },
  { re: /\bkill(s|ed|ing)?\b|\bterminat(e|es|ed|ing)\b|\babort(s|ed|ing)?\b/, reason: 'kill' },
  { re: /\bre-?start(s|ed|ing)?\b|\bre-?boot(s|ed|ing)?\b|\bre-?load model\b/, reason: 'restart' },
  { re: /\bstop(s|ped|ping)?\b|\bhalt(s|ed|ing)?\b|\bpause service\b|\bdisable(s|d)?\b/, reason: 'stop service' },
  { re: /\bapply\b|\bupdat(e|es|ed|ing)\b|\bupgrad(e|es|ed|ing)\b|\binstall(s|ed|ing)?\b|\bdownload(s|ed|ing)?\b|\bpull model\b/, reason: 'apply update' },
  { re: /\bapprov(e|es|ed|ing|al)\b|\bsign(s|ed|ing)?\b|\bgrant(s|ed|ing)?\b|\bconfirm(s|ed|ing)?\b|\bauthori[sz]e\b/, reason: 'approval' },
  { re: /\brun code\b|\bexecut(e|es|ed|ing)\b|\bhandoff\b|\btrain(s|ed|ing)?\b|\bfine-?tune\b/, reason: 'execute' },
  { re: /\bsav(e|es|ed|ing)\b|\bsubmit(s|ted|ting)?\b|\bsend(s|ing)?\b|\bpost(s|ed|ing)?\b|\bcommit(s|ted|ting)?\b|\bmerge(s|d)?\b|\bpush(es|ed|ing)?\b/, reason: 'state change' },
  { re: /\bbuy\b|\bpurchase\b|\bpay\b|\bcheckout\b/, reason: 'purchase' },
  { re: /\b(start|enable|launch)\s+(service|container|server|job|training|benchmark)\b|\bmove\b|\brename\b|\bimport\b|\bupload\b/, reason: 'state change' },
]

/**
 * Safe, read-only or navigation-only actions. A label is "safe" when it starts with one of these verbs/phrases or is
 * a known view name (UI_ROUTES label/alias), and no GATE_PATTERN matches it. Everything else needs the human gate.
 */
export const SAFE_ACTION_PATTERNS: readonly RegExp[] = [
  /^(refresh|reload( page| list| status)?|next|previous|prev|back|go back|more|less|show( more| less| details)?|hide( details)?|view( details)?|details|info|help|close|dismiss|cancel|expand|collapse|copy( \w+)*|search|filter|sort( \w+)*|preview|zoom( in| out)?|scroll|open( menu| details| panel| drawer)?|toggle (menu|sidebar|theme|details)|first|last|page \d+|\d+)$/,
  /^(run |start |do )?(the |a )?pre-?\s?flight( checks?)?$/,
  /^(run |start )?(an? )?(ux|ui|ux ui|ux and ui|a11y|accessibility)?\s?audit( this page| page)?$/,
  /^(check|test) (status|connection|health)$/,
]

/** True when the text uses destructive/state-changing wording (deny patterns only, no allowlist). */
export function hasGatedWording(text: string): boolean {
  const t = String(text ?? '').toLowerCase().replace(/[_\s]+/g, ' ')
  return GATE_PATTERNS.some((p) => p.re.test(t))
}

function isSafeLabel(t: string): boolean {
  const n = norm(t).replace(/\s+(button|tab|link)$/, '').trim()
  if (!n) return false
  if (SAFE_ACTION_PATTERNS.some((re) => re.test(n))) return true
  return UI_ROUTES.some((r) => norm(r.label) === n || r.aliases.includes(n))
}

export type GateVerdict = { requiresHumanGate: boolean; reason: string | null }

/**
 * Classify any label/command text. Destructive or state-changing wording ALWAYS needs a human click, and so does any
 * label that is not on the safe allowlist; autoClick never changes that. Only when every non-empty text is safe does
 * the click skip the gate.
 */
export function classifyClick(...texts: (string | null | undefined)[]): GateVerdict {
  const present = texts.filter((x): x is string => typeof x === 'string' && x.trim() !== '')
  for (const raw of present) {
    const t = String(raw).toLowerCase().replace(/[_\s]+/g, ' ')
    if (/\bdata-ui-gate\s*=?\s*human\b/.test(t)) return { requiresHumanGate: true, reason: 'marked human-gated' }
    for (const p of GATE_PATTERNS) if (p.re.test(t)) return { requiresHumanGate: true, reason: p.reason }
  }
  if (!present.length) return { requiresHumanGate: true, reason: 'not on the safe-action allowlist' }
  for (const raw of present) if (!isSafeLabel(raw)) return { requiresHumanGate: true, reason: 'not on the safe-action allowlist' }
  return { requiresHumanGate: false, reason: null }
}

// ── Page snapshots handed in by the browser (or by tests) ─────────────────────────────────────────────────────────────
export type FieldDescriptor = {
  ref: string
  tag: 'input' | 'textarea' | 'select' | string
  type?: string
  label?: string
  placeholder?: string
  name?: string
  ariaLabel?: string
  id?: string
  value?: string
  options?: string[]
  visible?: boolean
  disabled?: boolean
}
export type ClickableDescriptor = { ref: string; tag: string; role?: string; text: string; ariaLabel?: string; title?: string; gate?: string; danger?: boolean; visible?: boolean; disabled?: boolean }
export type UiContext = { path: string; autoClick: boolean; fields?: FieldDescriptor[]; clickables?: ClickableDescriptor[] }

const UNFILLABLE = new Set(['password', 'hidden', 'file', 'submit', 'button', 'reset', 'image', 'checkbox', 'radio'])

function scoreText(query: string, candidates: (string | undefined)[]): number {
  const q = norm(query)
  if (!q) return 0
  let best = 0
  for (const c of candidates) {
    const s = norm(c ?? '')
    if (!s) continue
    if (s === q) best = Math.max(best, 100)
    else if (s.startsWith(q) || q.startsWith(s)) best = Math.max(best, 70)
    else if (s.includes(q) || q.includes(s)) best = Math.max(best, 55)
    else {
      const qt = q.split(' ').filter((w) => w.length > 1)
      const st = new Set(s.split(' '))
      const hit = qt.filter((w) => st.has(w)).length
      if (qt.length && hit) best = Math.max(best, Math.round((40 * hit) / qt.length))
    }
  }
  return best
}

export type FieldMatch = { field: FieldDescriptor; score: number } | { field: null; score: 0; reason: string }

export function matchField(fields: FieldDescriptor[] | undefined, query: string): FieldMatch {
  let best: { field: FieldDescriptor; score: number } | null = null
  let blocked: string | null = null
  for (const f of fields ?? []) {
    if (f.visible === false || f.disabled) continue
    const s = scoreText(query, [f.label, f.placeholder, f.name, f.ariaLabel, f.id])
    if (s < 30) continue
    if (f.tag === 'input' && UNFILLABLE.has((f.type ?? 'text').toLowerCase())) { blocked = (f.type ?? '').toLowerCase(); continue }
    if (!best || s > best.score) best = { field: f, score: s }
  }
  if (best) return best
  return { field: null, score: 0, reason: blocked ? 'the matching field is a ' + blocked + ' field, which FormPilot never fills' : 'no visible text field matches "' + query + '"' }
}

export function matchClickable(items: ClickableDescriptor[] | undefined, query: string): { item: ClickableDescriptor; score: number } | null {
  let best: { item: ClickableDescriptor; score: number } | null = null
  for (const c of items ?? []) {
    if (c.visible === false || c.disabled) continue
    const s = scoreText(query, [c.text, c.ariaLabel, c.title])
    if (s >= 40 && (!best || s > best.score)) best = { item: c, score: s }
  }
  return best
}

// ── Plans ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
export type NavigateStep = { kind: 'navigate'; agent: '@Navigator'; path: string; label: string; inertia: boolean }
export type FillStep = { kind: 'fill'; agent: '@FormPilot'; target: string; value: string; fieldRef: string | null; previousValue: string | null; note?: string }
export type ClickStep = { kind: 'click'; agent: '@ClickOps'; target: string; elementRef: string | null; requiresHumanGate: boolean; gateReason: string | null; autoExecute: boolean; note?: string }
export type PreflightStep = { kind: 'preflight'; agent: '@ClickOps'; target: string; fallback: 'audit' }
export type AuditStep = { kind: 'audit'; agent: '@UXAuditor'; scope: 'page' }
export type UndoStep = { kind: 'undo'; agent: '@FormPilot' }
export type UiStep = NavigateStep | FillStep | ClickStep | PreflightStep | AuditStep | UndoStep
export type UiPlan = { plannerVersion: typeof PLANNER_VERSION; input: string; status: 'planned' | 'unrecognized' | 'empty'; agents: SquadAgent[]; steps: UiStep[]; summary: string; unparsed: string[] }

/** Split "go to Mirror and run pre-flight; then audit" into clauses, never inside quotes. */
export function splitClauses(input: string): string[] {
  const out: string[] = []
  let buf = ''
  let quote: string | null = null
  const s = String(input ?? '')
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (quote) { buf += ch; if (ch === quote) quote = null; continue }
    if (ch === '"' || ch === '\u201c') { quote = ch === '"' ? '"' : '\u201d'; buf += ch; continue }
    if (ch === ';' || ch === '\n') { out.push(buf); buf = ''; continue }
    const rest = s.slice(i).toLowerCase()
    const m = /^(,?\s+and then\s+|,?\s+then\s+|,\s*and\s+|\s+and\s+(?=(go|goto|open|navigate|take|click|press|tap|run|fill|type|enter|set|audit|check|inspect|select|undo|start|submit|delete|remove|reset|promote|clear|publish|deploy)\b)|,\s+(?=(go|open|click|fill|type|run|audit)\b))/.exec(rest)
    if (m) { out.push(buf); buf = ''; i += m[0].length - 1; continue }
    buf += ch
  }
  out.push(buf)
  return out.map((c) => c.trim().replace(/^(please|pls|ok|now)\s+/i, '').replace(/[.!]+$/, '').trim()).filter(Boolean)
}

function unquote(s: string): string {
  return s.trim().replace(/^["\u201c']([\s\S]*)["\u201d']$/, '$1')
}

function clickStep(target: string, ctx: UiContext): ClickStep {
  const t = unquote(target).replace(/\s+(button|tab|link)$/i, '').trim()
  const m = matchClickable(ctx.clickables, t)
  const verdict = classifyClick(t, m?.item.text, m?.item.ariaLabel, m?.item.title, m?.item.gate === 'human' ? 'data-ui-gate=human' : null, m?.item.danger ? 'destroy' : null)
  return {
    kind: 'click', agent: '@ClickOps', target: t, elementRef: m?.item.ref ?? null,
    requiresHumanGate: verdict.requiresHumanGate, gateReason: verdict.reason,
    autoExecute: Boolean(ctx.autoClick) && !verdict.requiresHumanGate && Boolean(m),
    note: m ? undefined : 'no visible control matches yet (resolved again on the page when the step runs)',
  }
}

function fillStep(target: string, value: string, ctx: UiContext): FillStep {
  const t = unquote(target).replace(/^(the|a)\s+/i, '').replace(/\s+(field|box|input|textarea)$/i, '').trim()
  const m = matchField(ctx.fields, t)
  return {
    kind: 'fill', agent: '@FormPilot', target: t, value: unquote(value),
    fieldRef: m.field ? m.field.ref : null, previousValue: m.field ? (m.field.value ?? '') : null,
    note: m.field ? undefined : (m as { reason: string }).reason,
  }
}

/** "set message to maestro to hello" has two split points: pick the target that best matches a visible field. */
function bestFillSplit(clause: string, target: string, value: string, ctx: UiContext): FillStep {
  let best = fillStep(target, value, ctx)
  let bestScore = best.fieldRef ? (matchField(ctx.fields, best.target) as { score: number }).score : 0
  const head = /^(?:fill(?:\s+in|\s+out)?|set|put|enter|type|write)\s+(?:in\s+|into\s+)?(?:the\s+)?/i.exec(clause)
  if (!head) return best
  const body = clause.slice(head[0].length)
  const sep = /\s+(?:with|to|=|as)\s+/gi
  let mm: RegExpExecArray | null
  while ((mm = sep.exec(body))) {
    const cand = fillStep(body.slice(0, mm.index), body.slice(mm.index + mm[0].length), ctx)
    const sc = cand.fieldRef ? (matchField(ctx.fields, cand.target) as { score: number }).score : 0
    if (sc > bestScore) { best = cand; bestScore = sc }
  }
  return best
}

const NAV_RE = /^(?:go(?:\s+back)?\s+to|go(?=\s+home\b)|goto|navigate\s+to|take\s+me\s+to|open(?:\s+up)?|show(?:\s+me)?|switch\s+to|visit|jump\s+to)\s+(.+)$/i
const FILL_WITH_RE = /^(?:fill(?:\s+in|\s+out)?|set|put|enter|type|write)\s+(?:in\s+|into\s+)?(?:the\s+)?(.+?)\s+(?:with|to|=|as)\s+([\s\S]+)$/i
const TYPE_INTO_RE = /^(?:type|enter|write|put|fill)\s+(["\u201c][\s\S]+?["\u201d]|\S+)\s+(?:in|into|on)\s+(?:the\s+)?(.+)$/i
const CLICK_RE = /^(?:click|press|tap|hit|select|choose|toggle|submit|activate|trigger)\s+(?:on\s+)?(?:the\s+)?(.+)$/i
const RUN_RE = /^(?:run|start|launch|execute|do)\s+(?:the\s+|a\s+)?(.+)$/i
const AUDIT_RE = /\b(audit|ux|a11y|accessibility|inspect\s+(this\s+)?(page|screen|ui)|check\s+(this\s+)?(page|screen|ui|layout))\b/i
const PREFLIGHT_RE = /\bpre-?\s?flight\b/i

export function planUiCommand(input: string, context: UiContext): UiPlan {
  const ctx: UiContext = { path: context?.path ?? '/', autoClick: context?.autoClick === true ? true : AUTO_CLICK_DEFAULT, fields: context?.fields ?? [], clickables: context?.clickables ?? [] }
  const text = String(input ?? '').trim()
  const plan: UiPlan = { plannerVersion: PLANNER_VERSION, input: text, status: 'empty', agents: [], steps: [], summary: '', unparsed: [] }
  if (!text) { plan.summary = 'Tell the squad what to navigate, fill, click or audit.'; return plan }
  for (const clause of splitClauses(text)) {
    const c = clause.trim()
    let m: RegExpExecArray | null
    if (/^undo\b/i.test(c)) { plan.steps.push({ kind: 'undo', agent: '@FormPilot' }); continue }
    if (PREFLIGHT_RE.test(c) && !NAV_RE.test(c)) {
      plan.steps.push({ kind: 'preflight', agent: '@ClickOps', target: c.replace(/^(run|start|do|launch|execute|click|press)\s+(the\s+|a\s+)?/i, ''), fallback: 'audit' })
      continue
    }
    if (AUDIT_RE.test(c) && !FILL_WITH_RE.test(c) && !CLICK_RE.test(c)) { plan.steps.push({ kind: 'audit', agent: '@UXAuditor', scope: 'page' }); continue }
    if ((m = NAV_RE.exec(c))) {
      const route = resolveRoute(m[1])
      if (route) { plan.steps.push({ kind: 'navigate', agent: '@Navigator', path: route.path, label: route.label, inertia: route.inertia }); continue }
      if (/^open/i.test(c)) { plan.steps.push(clickStep(c, ctx)); continue } // "Open GitHub PR" is a click, not a page
    }
    if ((m = TYPE_INTO_RE.exec(c)) && /["\u201c]/.test(m[1])) { plan.steps.push(fillStep(m[2], m[1], ctx)); continue }
    if ((m = FILL_WITH_RE.exec(c))) { plan.steps.push(bestFillSplit(c, m[1], m[2], ctx)); continue }
    if ((m = TYPE_INTO_RE.exec(c))) { plan.steps.push(fillStep(m[2], m[1], ctx)); continue }
    if ((m = CLICK_RE.exec(c)) || (m = RUN_RE.exec(c))) { plan.steps.push(clickStep(m[1], ctx)); continue }
    if (hasGatedWording(c)) { plan.steps.push(clickStep(c, ctx)); continue } // bare "Delete chat", "Promote"
    const route = resolveRoute(c)
    if (route) { plan.steps.push({ kind: 'navigate', agent: '@Navigator', path: route.path, label: route.label, inertia: route.inertia }); continue }
    plan.unparsed.push(c)
  }
  plan.agents = SQUAD_AGENTS.filter((a) => plan.steps.some((s) => s.agent === a || (a === '@UXAuditor' && s.kind === 'preflight')))
  plan.status = plan.steps.length ? 'planned' : 'unrecognized'
  plan.summary = plan.steps.length ? plan.steps.map(describeStep).join(' → ') : 'Not understood: try "go to Mirror", "fill email with a@b.c", "click Save" or "audit this page".'
  return plan
}

export function describeStep(s: UiStep): string {
  switch (s.kind) {
    case 'navigate': return '@Navigator → ' + s.label + ' (' + s.path + ')'
    case 'fill': return '@FormPilot fill "' + s.target + '" = "' + (s.value.length > 40 ? s.value.slice(0, 40) + '…' : s.value) + '"'
    case 'click': return '@ClickOps ' + (s.requiresHumanGate ? 'PAUSE for human click: "' + s.target + '" (' + s.gateReason + ')' : (s.autoExecute ? 'click "' : 'ask before clicking "') + s.target + '"')
    case 'preflight': return '@ClickOps pre-flight (button if present, else @UXAuditor audit)'
    case 'audit': return '@UXAuditor audit this page'
    case 'undo': return '@FormPilot undo last fill'
  }
}

// ── Human gate (UI-only clicks) ───────────────────────────────────────────────────────────────────────────────────────
export type GateSource = 'ui-click' | 'planner' | 'model' | 'auto-click' | string
export type PendingGate = { id: string; action: string; target: string; reason: string | null; createdAt: number; expiresAt: number }
export type GateDecision = { ok: true; id: string; action: string } | { ok: false; error: 'unknown' | 'expired' | 'used' | 'not-human' | 'untrusted-event' }

function randomId(): string {
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto
  const a = new Uint8Array(16)
  if (c?.getRandomValues) c.getRandomValues(a)
  else for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256)
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * One-time confirmations that only a trusted human click on the card can redeem. The planner, Auto-Click and any
 * model output are rejected; each id works once and expires (default 5 minutes).
 */
export class UiHumanGate {
  private pending = new Map<string, PendingGate>()
  private used = new Set<string>()
  constructor(private ttlMs = 5 * 60_000, private now: () => number = () => Date.now()) {}
  request(action: string, target: string, reason: string | null): PendingGate {
    const t = this.now()
    const g: PendingGate = { id: randomId(), action, target, reason, createdAt: t, expiresAt: t + this.ttlMs }
    this.pending.set(g.id, g)
    return g
  }
  confirm(id: string, source: GateSource, trustedEvent = true): GateDecision {
    if (this.used.has(id)) return { ok: false, error: 'used' }
    const g = this.pending.get(id)
    if (!g) return { ok: false, error: 'unknown' }
    if (source !== 'ui-click') return { ok: false, error: 'not-human' }
    if (!trustedEvent) return { ok: false, error: 'untrusted-event' }
    this.pending.delete(id)
    if (this.now() > g.expiresAt) return { ok: false, error: 'expired' }
    this.used.add(id)
    return { ok: true, id, action: g.action }
  }
  cancel(id: string): boolean { const had = this.pending.delete(id); if (had) this.used.add(id); return had }
  get size(): number { return this.pending.size }
}

// ── Undo for form fills (@FormPilot) ──────────────────────────────────────────────────────────────────────────────────
export type FillRecord = { fieldRef: string; label: string; previous: string; next: string; at: number }
export class FillUndoStack {
  private items: FillRecord[] = []
  constructor(private max = 50) {}
  push(r: FillRecord): void { this.items.push(r); if (this.items.length > this.max) this.items.shift() }
  /** Pops the newest fill; the caller writes record.previous back into the field. */
  undo(): FillRecord | null { return this.items.pop() ?? null }
  peek(): FillRecord | null { return this.items[this.items.length - 1] ?? null }
  get size(): number { return this.items.length }
  toJSON(): FillRecord[] { return this.items.slice() }
  static from(items: FillRecord[] | null | undefined, max = 50): FillUndoStack { const s = new FillUndoStack(max); for (const i of items ?? []) s.push(i); return s }
}

// ── UX audit (@UXAuditor) ─────────────────────────────────────────────────────────────────────────────────────────────
export type AuditNode = {
  ref: string
  selector?: string
  tag: string
  role?: string
  type?: string
  accessibleName?: string
  text?: string
  alt?: string | null
  src?: string
  imgComplete?: boolean
  imgNaturalWidth?: number
  width?: number
  height?: number
  right?: number
  visible?: boolean
  inlineText?: boolean
  headingLevel?: number
}
export type AuditSnapshot = { url: string; viewportWidth: number; scrollWidth: number; nodes: AuditNode[]; truncated?: boolean; at?: string }
export type AuditSeverity = 'error' | 'warning' | 'info'
export type AuditIssue = { rule: string; severity: AuditSeverity; ref: string; selector?: string; message: string }
export type AuditStatus = 'done' | 'unverified' | 'failed'
export type AuditReport = {
  tool: 'ui_agent_squad.ux_audit'
  plannerVersion: typeof PLANNER_VERSION
  url: string
  at: string
  status: AuditStatus
  verify_note?: string
  checked: { nodes: number; rules: string[] }
  counts: { errors: number; warnings: number; info: number }
  issues: AuditIssue[]
  summary: string
  outcome: string
  report_sha256?: string
}

export const AUDIT_RULES = ['form-label', 'img-alt', 'broken-image', 'target-size', 'horizontal-overflow', 'heading-order', 'empty-control'] as const
const FORM_TAGS = new Set(['input', 'textarea', 'select'])
const NON_LABEL_INPUTS = new Set(['hidden', 'submit', 'button', 'reset', 'image'])
export const MIN_TARGET_PX = 24

function isInteractive(n: AuditNode): boolean {
  if (n.tag === 'button' || n.tag === 'select' || n.tag === 'a') return true
  if (n.tag === 'input' && (n.type ?? 'text') !== 'hidden') return true
  return ['button', 'link', 'tab', 'checkbox', 'radio', 'switch', 'menuitem'].includes(n.role ?? '')
}

export function auditSnapshot(snap: AuditSnapshot, at: string = new Date().toISOString()): AuditReport {
  const issues: AuditIssue[] = []
  const add = (rule: string, severity: AuditSeverity, n: AuditNode | null, message: string) =>
    issues.push({ rule, severity, ref: n?.ref ?? 'document', selector: n?.selector, message })
  try {
    const nodes = (snap?.nodes ?? []).filter((n) => n.visible !== false)
    const name = (n: AuditNode) => (n.accessibleName ?? '').trim()
    for (const n of nodes) {
      if (FORM_TAGS.has(n.tag) && !NON_LABEL_INPUTS.has((n.type ?? 'text').toLowerCase()) && !name(n))
        add('form-label', 'error', n, '<' + n.tag + (n.type ? ' type=' + n.type : '') + '> has no label or accessible name')
      if (n.tag === 'img') {
        if (n.alt === null || n.alt === undefined) add('img-alt', 'error', n, 'image is missing an alt attribute' + (n.src ? ' (' + n.src.slice(-60) + ')' : ''))
        if (n.imgComplete && (n.imgNaturalWidth ?? 0) === 0 && n.src) add('broken-image', 'error', n, 'image failed to load: ' + n.src.slice(-80))
      }
      if ((n.tag === 'a' || n.tag === 'button' || n.role === 'button' || n.role === 'link') && !name(n))
        add('empty-control', 'error', n, '<' + n.tag + '> has no text or accessible name')
      if (isInteractive(n) && !n.inlineText && n.width !== undefined && n.height !== undefined && n.width > 0 && n.height > 0 && (n.width < MIN_TARGET_PX || n.height < MIN_TARGET_PX))
        add('target-size', 'warning', n, 'target is ' + Math.round(n.width) + 'x' + Math.round(n.height) + 'px (< ' + MIN_TARGET_PX + 'x' + MIN_TARGET_PX + ')')
    }
    if (snap.scrollWidth > snap.viewportWidth + 1) {
      add('horizontal-overflow', 'warning', null, 'page scrolls horizontally: ' + snap.scrollWidth + 'px content in a ' + snap.viewportWidth + 'px viewport')
      for (const n of nodes.filter((x) => (x.right ?? 0) > snap.viewportWidth + 1).slice(0, 5))
        add('horizontal-overflow', 'info', n, '<' + n.tag + '> extends to ' + Math.round(n.right ?? 0) + 'px')
    }
    const heads = nodes.filter((n) => n.headingLevel)
    let prev = 0
    for (const h of heads) {
      const lvl = h.headingLevel as number
      if (prev && lvl > prev + 1) add('heading-order', 'warning', h, 'heading jumps from h' + prev + ' to h' + lvl)
      prev = lvl
    }
    if (heads.length && !heads.some((h) => h.headingLevel === 1)) add('heading-order', 'info', null, 'page has no h1')
    const counts = {
      errors: issues.filter((i) => i.severity === 'error').length,
      warnings: issues.filter((i) => i.severity === 'warning').length,
      info: issues.filter((i) => i.severity === 'info').length,
    }
    const status: AuditStatus = nodes.length === 0 || snap.truncated ? 'unverified' : 'done'
    const summary = nodes.length === 0
      ? 'No visible elements were captured; nothing was verified.'
      : counts.errors + counts.warnings === 0
        ? 'Checked ' + nodes.length + ' elements: no errors or warnings.'
        : 'Checked ' + nodes.length + ' elements: ' + counts.errors + ' error(s), ' + counts.warnings + ' warning(s), ' + counts.info + ' note(s).'
    const report: AuditReport = {
      tool: 'ui_agent_squad.ux_audit', plannerVersion: PLANNER_VERSION, url: snap.url, at, status,
      checked: { nodes: nodes.length, rules: [...AUDIT_RULES] }, counts, issues, summary, outcome: '',
    }
    if (status === 'unverified') report.verify_note = 'DO_NOT_CLAIM_DONE_UNTIL_VERIFIED'
    report.outcome = outcomeLine(report)
    report.report_sha256 = sha256Hex(stableJson({ ...report, report_sha256: undefined }))
    return report
  } catch (e) {
    const report: AuditReport = {
      tool: 'ui_agent_squad.ux_audit', plannerVersion: PLANNER_VERSION, url: snap?.url ?? '', at, status: 'failed',
      checked: { nodes: 0, rules: [...AUDIT_RULES] }, counts: { errors: 0, warnings: 0, info: 0 }, issues: [],
      summary: 'Audit failed: ' + String((e as Error)?.message ?? e), outcome: '',
    }
    report.outcome = outcomeLine(report)
    return report
  }
}

/** key=value outcome line in the same shape as the workspace outcome.py (status=done|unverified|failed). */
export function outcomeLine(r: Pick<AuditReport, 'status' | 'url' | 'counts' | 'checked' | 'verify_note'>): string {
  const parts = ['status=' + r.status, 'tool=ux_audit', 'url=' + (r.url || '-').replace(/\s/g, '%20'), 'nodes=' + r.checked.nodes,
    'errors=' + r.counts.errors, 'warnings=' + r.counts.warnings, 'info=' + r.counts.info]
  if (r.verify_note) parts.push('verify_note=' + r.verify_note)
  return parts.join(' ')
}

export function stableJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null)
  if (Array.isArray(v)) return '[' + v.map((x) => (x === undefined ? 'null' : stableJson(x))).join(',') + ']'
  const o = v as Record<string, unknown>
  return '{' + Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => JSON.stringify(k) + ':' + stableJson(o[k])).join(',') + '}'
}

/** Small pure SHA-256 (hex) so reports carry the same receipt hash in the browser and in node. */
export function sha256Hex(message: string): string {
  const bytes = new TextEncoder().encode(message)
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ])
  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19])
  const len = bytes.length
  const total = Math.ceil((len + 9) / 64) * 64
  const buf = new Uint8Array(total)
  buf.set(bytes)
  buf[len] = 0x80
  const bitLen = len * 8
  const dv = new DataView(buf.buffer)
  dv.setUint32(total - 8, Math.floor(bitLen / 0x100000000))
  dv.setUint32(total - 4, bitLen >>> 0)
  const w = new Uint32Array(64)
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n))
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let [a, b, c, d, e, f, g, h] = H
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0
  }
  return Array.from(H, (x) => x.toString(16).padStart(8, '0')).join('')
}

export const SQUAD_GREETING =
  'Autonomous UI Agent Squad online. I can navigate views, fill any text field, click safe buttons, and run live UX/UI audits across every screen. Auto-Click starts OFF. Irreversible or human-gated actions (Promote, Open GitHub PR, Clear History, Delete, Reset) always pause for your click, and so does anything that changes state (Save, Apply update, Stop service, Restart, Kill, Trash).'
export const SQUAD_QUICK_CHIPS = [
  'Audit UX & UI on this page',
  'Go to Mirror and run pre-flight checks',
  'Go to Supply Depot and run pre-flight checks',
  'Go to Models and audit UX & UI',
] as const
