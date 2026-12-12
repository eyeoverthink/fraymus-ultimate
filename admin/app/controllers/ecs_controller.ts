/**
 * FRAYMUS ECS Registry & Entity Composer (patch 19) — HTTP surface. Deterministic and offline.
 *   GET  /api/ecs/components             the 15 atomic components (ops, scopes, effect class, binding)
 *   GET  /api/ecs/blueprints             the 7 stackable entity blueprints, expanded
 *   POST /api/ecs/compose                validate a composition { blueprints?, components?, exclude?, name? } (no state)
 *   POST /api/ecs/plan                   what comp.gate will require for { entityId | spec, action } (no state)
 *   GET  /api/ecs/entities               spawned entities
 *   GET  /api/ecs/entities/:id           describe one entity
 *   POST /api/ecs/entities               spawn (receipted)                                      operator token
 *   POST /api/ecs/confirmations          mint a one-time confirmation for an outward/destructive action   operator token
 *   POST /api/ecs/dry-run                run { entityId, action, grant, confirmationToken? } through comp.gate (receipted)   operator token
 * State-changing routes require FRAYMUS_MIRROR_ADMIN_TOKEN exactly like POST /api/mirror/grant (operator_auth.ts).
 */
import type { HttpContext } from '@adonisjs/core/http'
import { ReceiptChain } from '../utils/fraymus_mirror/receipts.js'
import { Store } from '../utils/fraymus_mirror/store.js'
import { loadKey } from '../utils/fraymus_mirror/sva_gate.js'
import { denyUnlessOperator } from '../utils/fraymus_mirror/operator_auth.js'
import { compose, createEcs, type Ecs, type EcsAction, type Entity, type EntitySpec } from '../utils/ecs/index.js'

let ecsInstance: Ecs | null = null
/** Same receipt chain and HMAC key as the Mirror, so grants from POST /api/mirror/grant work here. */
function ecs(): Ecs {
  if (!ecsInstance) {
    const store = new Store()
    ecsInstance = createEcs({ chain: new ReceiptChain(), key: () => loadKey(store.dir) })
  }
  return ecsInstance
}

const specOf = (b: any): EntitySpec => ({
  name: b?.name,
  blueprints: Array.isArray(b?.blueprints) ? b.blueprints.map(String) : [],
  components: Array.isArray(b?.components) ? b.components.map(String) : [],
  exclude: Array.isArray(b?.exclude) ? b.exclude.map(String) : [],
})
const actionOf = (a: any): EcsAction => ({
  component: String(a?.component ?? ''),
  op: String(a?.op ?? ''),
  ...(a?.target !== undefined ? { target: String(a.target) } : {}),
  ...(a?.input && typeof a.input === 'object' ? { input: a.input } : {}),
})

export default class EcsController {
  async components() {
    return ecs().components()
  }

  async blueprints() {
    return ecs().blueprints()
  }

  async compose({ request, response }: HttpContext) {
    const r = compose(specOf(request.body()))
    return response.status(r.ok ? 200 : 422).json(r)
  }

  async plan({ request, response }: HttpContext) {
    const b = request.body()
    let entity: Entity | undefined
    if (b?.entityId) entity = ecs().get(String(b.entityId))
    else {
      const r = compose(specOf(b?.spec))
      if (!r.ok) return response.status(422).json(r)
      entity = r.entity
    }
    if (!entity) return response.status(404).json({ error: 'unknown entity' })
    return ecs().plan(entity, actionOf(b?.action))
  }

  async entities() {
    return ecs().list()
  }

  async show({ params, response }: HttpContext) {
    const e = ecs().get(params.id)
    return e ? e : response.status(404).json({ error: 'unknown entity' })
  }

  async spawn(ctx: HttpContext) {
    const denied = denyUnlessOperator(ctx)
    if (denied) return denied
    const r = await ecs().spawn(specOf(ctx.request.body()))
    return ctx.response.status(r.ok ? 201 : 422).json(r)
  }

  async requestConfirmation(ctx: HttpContext) {
    const denied = denyUnlessOperator(ctx)
    if (denied) return denied
    const b = ctx.request.body()
    const e = ecs().get(String(b?.entityId ?? ''))
    if (!e) return ctx.response.status(404).json({ error: 'unknown entity' })
    const r = await ecs().gate.requestConfirmation(e, actionOf(b?.action))
    return ctx.response.status(r.ok ? 200 : 422).json(r)
  }

  async dryRun(ctx: HttpContext) {
    const denied = denyUnlessOperator(ctx)
    if (denied) return denied
    const b = ctx.request.body()
    const e = ecs().get(String(b?.entityId ?? ''))
    if (!e) return ctx.response.status(404).json({ error: 'unknown entity' })
    // issuedBy 'ui' only because this request carried the operator token
    const confirmation = b?.confirmationToken ? { token: String(b.confirmationToken), issuedBy: 'ui' } : undefined
    const out = await ecs().gate.evaluate(e, actionOf(b?.action), { grant: b?.grant, confirmation })
    return ctx.response.status(out.status === 'BLOCKED' ? 403 : out.status === 'PENDING_CONFIRMATION' ? 202 : 200).json(out)
  }
}
