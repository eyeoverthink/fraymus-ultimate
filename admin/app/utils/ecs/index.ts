/**
 * FRAYMUS ECS Registry & Entity Composer (patch 19): catalog, composer, the comp.gate safety gate and the spawned
 * entities of this admin process. Deterministic and offline: no LLM, no network, no browser or scraper is launched.
 */
import { textItem, type ReceiptChain } from '../fraymus_mirror/receipts.js'
import type { ConfirmationGate } from '../agent_tools/action_guard.js'
import { BLUEPRINTS, COMPONENTS } from './catalog.js'
import { compose, expandBlueprint, type ComposeResult, type Entity, type EntitySpec } from './composer.js'
import { EcsGate, planAction, type EcsAction } from './gate.js'

export * from './catalog.js'
export * from './composer.js'
export * from './gate.js'

export const ECS_VERSION = 'fraymus-ecs-v1' as const
export const MAX_ENTITIES = 200

export function createEcs(opts: { chain: ReceiptChain; key: () => Promise<Buffer>; confirmations?: ConfirmationGate; now?: () => number }) {
  const gate = new EcsGate(opts)
  const entities = new Map<string, Entity>()
  return {
    version: ECS_VERSION,
    gate,
    components: () => COMPONENTS,
    blueprints: () => BLUEPRINTS.map((b) => ({ ...b, expanded: expandBlueprint(b.id) })),
    compose: (spec: EntitySpec): ComposeResult => compose(spec),
    /** Compose and register; receipted. The same spec always yields the same entity id. */
    async spawn(spec: EntitySpec): Promise<ComposeResult & { receipt?: string }> {
      const res = compose(spec)
      if (!res.ok) return res
      if (!entities.has(res.entity.id) && entities.size >= MAX_ENTITIES) entities.delete(entities.keys().next().value as string)
      entities.set(res.entity.id, res.entity)
      const r = await opts.chain.append('ecs:entity:spawned', [textItem(res.entity.components.join(','))], [], res.entity.name, { entity: res.entity.id, components: res.entity.components.length })
      return { ...res, receipt: r.hash }
    },
    get: (id: string): Entity | undefined => entities.get(String(id)),
    list: (): Entity[] => [...entities.values()],
    plan: (entity: Entity, action: EcsAction) => planAction(entity, action),
  }
}
export type Ecs = ReturnType<typeof createEcs>
