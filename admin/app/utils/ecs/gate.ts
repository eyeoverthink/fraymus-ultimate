/**
 * FRAYMUS ECS: comp.gate, the SVA safety gate every entity carries (patch 19).
 *
 * Reuses the Mirror contracts; nothing is reimplemented here:
 *   - PermissionGrant: fraymus_mirror/skill_contract.grantProblem (HMAC-SHA256, TTL, sandbox on, scopes)
 *   - ConfirmationGate: agent_tools/action_guard (one-time, UI-only, scope-bound tokens)
 *   - ReceiptChain: fraymus_mirror/receipts (SHA-256 hash chain, same file receipts.py verifies)
 * Rules: an operation with scopes needs a valid grant covering them; outward and destructive operations also need a
 * human confirmation bound to this entity, operation, target and input; every evaluated action (approved or blocked)
 * is receipted. Patch 19 never invokes the bound service: an approved action is a gated dry run.
 */
import { createHash } from 'node:crypto'
import { canon } from '../agent_tools/maestro_skills.js'
import { ConfirmationGate, type PendingConfirmation } from '../agent_tools/action_guard.js'
import { grantProblem, type PermissionScope } from '../fraymus_mirror/skill_contract.js'
import { textItem, type ReceiptChain } from '../fraymus_mirror/receipts.js'
import { GATE_ID, getComponent, type EffectClass } from './catalog.js'
import { isRegistryComposed, type Entity } from './composer.js'

export type EcsAction = { component: string; op: string; target?: string; input?: Record<string, unknown> }
export type PlanDecision = 'ALLOWED' | 'NEEDS_GRANT' | 'NEEDS_GRANT_AND_CONFIRMATION' | 'BLOCKED'
export type ActionPlan = {
  decision: PlanDecision
  action: string
  component: string
  op: string
  effect: EffectClass | null
  requiredScopes: PermissionScope[]
  confirmationRequired: boolean
  binding: string | null
  reason?: string
}
export type GateStatus = 'APPROVED' | 'PENDING_CONFIRMATION' | 'BLOCKED'
export type GateOutcome = ActionPlan & { status: GateStatus; executed: false; receipt?: string; note: string }

export const CONFIRM_EFFECTS: readonly EffectClass[] = ['outward', 'destructive']

const blocked = (a: EcsAction, reason: string): ActionPlan => ({
  decision: 'BLOCKED', action: 'ecs:' + String(a?.component) + '.' + String(a?.op), component: String(a?.component ?? ''), op: String(a?.op ?? ''),
  effect: null, requiredScopes: [], confirmationRequired: false, binding: null, reason,
})

/** Pure: what the gate will ask for before this action may run. */
export function planAction(entity: Entity, action: EcsAction): ActionPlan {
  if (!isRegistryComposed(entity)) return blocked(action, 'entity was not composed by the registry (or ' + GATE_ID + ' was removed)')
  const comp = getComponent(String(action?.component ?? ''))
  if (!comp) return blocked(action, 'unknown component ' + String(action?.component))
  if (!entity.components.includes(comp.id)) return blocked(action, entity.name + ' has no ' + comp.id)
  const o = comp.ops.find((x) => x.name === action.op)
  if (!o) return blocked(action, comp.id + ' has no operation ' + String(action.op))
  const confirmationRequired = CONFIRM_EFFECTS.includes(o.effect)
  const decision: PlanDecision = !o.scopes.length && !confirmationRequired ? 'ALLOWED' : confirmationRequired ? 'NEEDS_GRANT_AND_CONFIRMATION' : 'NEEDS_GRANT'
  return { decision, action: 'ecs:' + comp.id + '.' + o.name, component: comp.id, op: o.name, effect: o.effect, requiredScopes: [...o.scopes], confirmationRequired, binding: comp.binding }
}

/** The scope a confirmation is bound to: this entity, this target, this exact input. */
export function confirmationScope(entity: Entity, action: EcsAction): Record<string, unknown> {
  return { entityId: entity.id, target: action.target ?? null, inputSha256: createHash('sha256').update(canon(action.input ?? {})).digest('hex') }
}

export class EcsGate {
  readonly confirmations: ConfirmationGate
  private readonly now: () => number
  constructor(private opts: { chain: ReceiptChain; key: () => Promise<Buffer>; confirmations?: ConfirmationGate; now?: () => number }) {
    this.confirmations = opts.confirmations ?? new ConfirmationGate({ ttlMs: 5 * 60_000 })
    this.now = opts.now ?? Date.now
  }

  /** Mint a one-time confirmation for an outward/destructive action. uiToken goes to the operator only. */
  async requestConfirmation(entity: Entity, action: EcsAction): Promise<{ ok: true; pending: PendingConfirmation; uiToken: string } | { ok: false; plan: ActionPlan }> {
    const p = planAction(entity, action)
    if (p.decision !== 'NEEDS_GRANT_AND_CONFIRMATION') return { ok: false, plan: p }
    const { pending, uiToken } = this.confirmations.request(p.action, confirmationScope(entity, action), entity.name + ': ' + p.action + (action.target ? ' -> ' + action.target : ''))
    await this.opts.chain.append('ecs:confirmation:requested', [textItem(canon({ entity: entity.id, action: p.action, target: action.target ?? null }))], [], pending.pendingId, { entity: entity.id, effect: String(p.effect) })
    return { ok: true, pending, uiToken }
  }

  /**
   * Run an action through the gate. confirmation.issuedBy must be 'ui' (the controller sets it only for an
   * operator-authenticated request). Nothing is executed in patch 19: APPROVED means "would run".
   */
  async evaluate(entity: Entity, action: EcsAction, auth: { grant?: unknown; confirmation?: { token: unknown; issuedBy: unknown } } = {}): Promise<GateOutcome> {
    const p = planAction(entity, action)
    const record = async (status: GateStatus, note: string, reason?: string): Promise<GateOutcome> => {
      const r = await this.opts.chain.append(
        status === 'APPROVED' ? 'ecs:action:approved' : status === 'BLOCKED' ? 'ecs:action:blocked' : 'ecs:action:pending',
        [textItem(canon({ entity: isRegistryComposed(entity) ? entity.id : 'unverified', action: p.action, target: action?.target ?? null }))],
        [], reason ?? note, { entity: String(entity?.id ?? ''), component: p.component, op: p.op, effect: String(p.effect), executed: false }
      )
      return { ...p, ...(reason ? { reason } : {}), status, executed: false, receipt: r.hash, note }
    }
    if (p.decision === 'BLOCKED') return record('BLOCKED', 'blocked by ' + GATE_ID, p.reason)
    if (p.requiredScopes.length) {
      const problem = grantProblem(auth.grant, p.requiredScopes, await this.opts.key(), this.now())
      if (problem) return record('BLOCKED', 'blocked by ' + GATE_ID, problem)
    }
    if (p.confirmationRequired) {
      if (!auth.confirmation) return record('PENDING_CONFIRMATION', 'needs a human confirmation: POST /api/ecs/confirmations, then present the token')
      const c = this.confirmations.confirm({ token: auth.confirmation.token, action: p.action, scope: confirmationScope(entity, action), issuedBy: auth.confirmation.issuedBy })
      if (!c.ok) return record('BLOCKED', 'blocked by ' + GATE_ID, 'confirmation rejected: ' + c.reason)
    }
    return record('APPROVED', 'approved by ' + GATE_ID + ' (dry run: patch 19 does not invoke ' + p.binding + ')')
  }
}
