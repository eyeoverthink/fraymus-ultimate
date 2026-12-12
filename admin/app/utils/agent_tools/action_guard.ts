/**
 * Fraymus Ultimate (agent tools): undo journal and human-issued confirmation gate for agent actions.
 *
 * Clean-room Fraymus code. Two guards around what the model may do on its own:
 *  - UndoJournal: reversible actions register a reverse handler; the newest can be undone on request. Bounded LIFO
 *    (default depth 10, oldest evicted); undo on an empty journal returns a structured 'empty' result, never throws.
 *  - ConfirmationGate: irreversible actions (deleting a model, clearing a Hindsight bank, wiping a volume, force-pushing)
 *    never run on the model's word. request() mints a one-time random token bound to the action and a hash of its
 *    scope, with a TTL. Only the admin UI may present it back (issuedBy: 'ui'). Expired, reused, mismatched, unknown
 *    (model-forged) or model-presented tokens are rejected, and a real token presented by the model is burned.
 *    Only the SHA-256 of a token is stored; the plaintext goes to the UI channel, never into model context.
 */
import { createHash, randomBytes } from 'node:crypto'

export type UndoMeta = Record<string, unknown>

export type UndoEntryInfo = {
  id: string
  action: string
  description: string
  createdAt: number
  meta: UndoMeta
}

export type UndoResult = {
  ok: boolean
  status: 'undone' | 'empty' | 'failed'
  id?: string
  action?: string
  description?: string
  remaining: number
  result?: unknown
  error?: string
}

type UndoEntry = UndoEntryInfo & { reverse: () => unknown | Promise<unknown> }

export class UndoJournal {
  readonly depth: number
  private entries: UndoEntry[] = []
  private readonly now: () => number
  private seq = 0

  constructor(opts: { depth?: number; now?: () => number } = {}) {
    const d = opts.depth ?? 10
    if (!Number.isInteger(d) || d < 1) throw new RangeError('UndoJournal depth must be a positive integer')
    this.depth = d
    this.now = opts.now ?? Date.now
  }

  /** Register a completed reversible action. Returns its id and the id of any entry evicted to stay within depth. */
  register(
    action: string,
    description: string,
    reverse: () => unknown | Promise<unknown>,
    meta: UndoMeta = {}
  ): { id: string; evicted?: string } {
    if (!action || typeof reverse !== 'function') throw new TypeError('register needs an action name and a reverse handler')
    const id = 'undo-' + ++this.seq + '-' + randomBytes(4).toString('hex')
    this.entries.push({ id, action, description, createdAt: this.now(), meta: { ...meta }, reverse })
    let evicted: string | undefined
    if (this.entries.length > this.depth) evicted = this.entries.shift()!.id
    return evicted ? { id, evicted } : { id }
  }

  get size(): number {
    return this.entries.length
  }

  /** Newest first, without the handlers (safe to show to the model or the UI). */
  list(): UndoEntryInfo[] {
    return this.entries
      .slice()
      .reverse()
      .map(({ reverse: _r, ...info }) => ({ ...info, meta: { ...info.meta } }))
  }

  peek(): UndoEntryInfo | undefined {
    return this.list()[0]
  }

  /** Undo the newest action. Never throws: a failing reverse handler comes back as status 'failed'. */
  async undo(): Promise<UndoResult> {
    const e = this.entries.pop()
    if (!e) return { ok: false, status: 'empty', remaining: 0, error: 'nothing to undo' }
    const base = { id: e.id, action: e.action, description: e.description, remaining: this.entries.length }
    try {
      const result = await e.reverse()
      return { ok: true, status: 'undone', ...base, result }
    } catch (err) {
      return { ok: false, status: 'failed', ...base, error: err instanceof Error ? err.message : String(err) }
    }
  }

  clear(): void {
    this.entries = []
  }
}

/** Actions that must go through the ConfirmationGate. */
export const IRREVERSIBLE_ACTIONS = [
  'delete_model',
  'clear_hindsight_bank',
  'delete_hindsight_memories',
  'wipe_volume',
  'force_push',
  'delete_repository',
  'drop_database',
] as const

export function isIrreversible(action: string): boolean {
  return (IRREVERSIBLE_ACTIONS as readonly string[]).includes(action)
}

/** Stable JSON (sorted keys) so the same scope always hashes the same. */
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null)
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']'
  const o = v as Record<string, unknown>
  return (
    '{' +
    Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + stableStringify(o[k]))
      .join(',') +
    '}'
  )
}

export function scopeHash(action: string, scope: Record<string, unknown>): string {
  return createHash('sha256').update(stableStringify({ action, scope })).digest('hex')
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex')

/** What the model is allowed to see about a pending confirmation (no token). */
export type PendingConfirmation = {
  pendingId: string
  action: string
  scopeHash: string
  summary: string
  expiresAt: number
}

export type ConfirmRejection =
  | 'malformed'
  | 'not_ui'
  | 'unknown_token'
  | 'expired'
  | 'reused'
  | 'action_mismatch'
  | 'scope_mismatch'

export type ConfirmResult =
  | { ok: true; action: string; scopeHash: string; pendingId: string }
  | { ok: false; reason: ConfirmRejection }

type Pending = PendingConfirmation & { tokenHash: string }

export class ConfirmationGate {
  readonly ttlMs: number
  private readonly now: () => number
  private readonly maxPending: number
  private pending = new Map<string, Pending>() // by tokenHash
  private used = new Set<string>() // consumed tokenHashes
  private readonly maxUsed = 1000

  constructor(opts: { ttlMs?: number; now?: () => number; maxPending?: number } = {}) {
    this.ttlMs = opts.ttlMs ?? 120_000
    this.now = opts.now ?? Date.now
    this.maxPending = opts.maxPending ?? 50
    if (!(this.ttlMs > 0)) throw new RangeError('ttlMs must be > 0')
  }

  /**
   * Ask for human confirmation. Give pending to the model; route uiToken ONLY to the admin UI button.
   */
  request(
    action: string,
    scope: Record<string, unknown>,
    summary = ''
  ): { pending: PendingConfirmation; uiToken: string } {
    if (!action || typeof scope !== 'object' || scope === null) throw new TypeError('request needs an action and a scope object')
    this.sweep()
    while (this.pending.size >= this.maxPending) {
      const oldest = this.pending.keys().next().value as string
      this.pending.delete(oldest)
    }
    const uiToken = randomBytes(32).toString('base64url')
    const tokenHash = sha(uiToken)
    const p: Pending = {
      pendingId: 'confirm-' + randomBytes(6).toString('hex'),
      action,
      scopeHash: scopeHash(action, scope),
      summary: summary || action,
      expiresAt: this.now() + this.ttlMs,
      tokenHash,
    }
    this.pending.set(tokenHash, p)
    const { tokenHash: _t, ...pub } = p
    return { pending: pub, uiToken }
  }

  /** Compact outcome line for the model while the action waits on a human. */
  static toolResult(p: PendingConfirmation): string {
    return (
      'status=unverified action=' + p.action + ' pending_id=' + p.pendingId + ' scope_hash=' + p.scopeHash.slice(0, 16) +
      ' awaiting=human_confirmation_in_admin_ui verify_note=DO_NOT_CLAIM_DONE_UNTIL_VERIFIED'
    )
  }

  /** Present a token back. Succeeds once, only from the UI, only for the exact action and scope it was minted for. */
  confirm(input: { token: unknown; action: string; scope: Record<string, unknown>; issuedBy: unknown }): ConfirmResult {
    if (!input || typeof input.token !== 'string' || input.token.length < 16 || typeof input.action !== 'string')
      return { ok: false, reason: 'malformed' }
    const h = sha(input.token)
    if (this.used.has(h)) return { ok: false, reason: 'reused' }
    const p = this.pending.get(h)
    if (input.issuedBy !== 'ui') {
      if (p) this.burn(h) // a real token reached the model or another channel: it is no longer trustworthy
      return { ok: false, reason: 'not_ui' }
    }
    if (!p) return { ok: false, reason: 'unknown_token' }
    this.burn(h) // one-time, whatever happens next
    if (this.now() > p.expiresAt) return { ok: false, reason: 'expired' }
    if (p.action !== input.action) return { ok: false, reason: 'action_mismatch' }
    if (scopeHash(input.action, input.scope) !== p.scopeHash) return { ok: false, reason: 'scope_mismatch' }
    return { ok: true, action: p.action, scopeHash: p.scopeHash, pendingId: p.pendingId }
  }

  /** Pending confirmations for the UI to render (no tokens). */
  listPending(): PendingConfirmation[] {
    this.sweep()
    return [...this.pending.values()].map(({ tokenHash: _t, ...pub }) => pub)
  }

  cancel(pendingId: string): boolean {
    for (const [h, p] of this.pending) if (p.pendingId === pendingId) return this.burn(h), true
    return false
  }

  private burn(h: string) {
    this.pending.delete(h)
    this.used.add(h)
    if (this.used.size > this.maxUsed) this.used.delete(this.used.values().next().value as string)
  }

  private sweep() {
    const t = this.now()
    for (const [h, p] of this.pending) if (t > p.expiresAt) this.burn(h)
  }
}
