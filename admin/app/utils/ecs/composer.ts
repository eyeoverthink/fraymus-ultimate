/**
 * FRAYMUS ECS Entity Composer (patch 19): blueprints + components -> one validated, frozen entity.
 *
 * Rules: blueprints stack (a blueprint is its own components plus everything it extends, transitively); components
 * merge as a set; every requires / requiresAny must be satisfied; comp.gate is always attached and an exclude of it is
 * an error. The entity id is a hash of what it is made of, so the gate can tell a registry-composed entity from a
 * hand-edited one. Pure and deterministic: no I/O.
 */
import { createHash } from 'node:crypto'
import { canon } from '../agent_tools/maestro_skills.js'
import type { PermissionScope } from '../fraymus_mirror/skill_contract.js'
import { BLUEPRINTS, COMPONENTS, GATE_ID, getBlueprint, getComponent, type EffectClass } from './catalog.js'

export type EntitySpec = { name?: string; blueprints?: string[]; components?: string[]; exclude?: string[] }
export type EntityOp = { component: string; op: string; effect: EffectClass; scopes: PermissionScope[] }
export type Entity = {
  id: string
  name: string
  blueprints: string[]
  components: string[]
  scopes: PermissionScope[]
  effects: EffectClass[]
  ops: EntityOp[]
}
export type ComposeResult = { ok: true; entity: Entity } | { ok: false; errors: string[] }

export const MAX_STACK_DEPTH = 8

/** Every component a blueprint stands for, following extends; throws on unknown ids, cycles or runaway depth. */
export function expandBlueprint(id: string, trail: string[] = []): { blueprints: string[]; components: string[] } {
  const bp = getBlueprint(id)
  if (!bp) throw new Error('unknown blueprint ' + id)
  if (trail.includes(bp.id)) throw new Error('blueprint cycle: ' + [...trail, bp.id].join(' -> '))
  if (trail.length >= MAX_STACK_DEPTH) throw new Error('blueprint stack deeper than ' + MAX_STACK_DEPTH)
  const blueprints: string[] = []
  const components: string[] = []
  for (const parent of bp.extends ?? []) {
    const sub = expandBlueprint(parent, [...trail, bp.id])
    blueprints.push(...sub.blueprints)
    components.push(...sub.components)
  }
  blueprints.push(bp.id)
  components.push(...bp.components)
  return { blueprints: [...new Set(blueprints)], components: [...new Set(components)] }
}

/** gate first, then catalog order: the same set always gives the same list and the same id. */
export function orderComponents(ids: Iterable<string>): string[] {
  const set = new Set(ids)
  set.add(GATE_ID)
  return COMPONENTS.map((c) => c.id as string).filter((id) => set.has(id))
}

export function entityId(components: string[], blueprints: string[]): string {
  return 'ent-' + createHash('sha256').update(canon({ components: orderComponents(components), blueprints: [...blueprints].sort() })).digest('hex').slice(0, 24)
}

export function compose(spec: EntitySpec): ComposeResult {
  const errors: string[] = []
  const blueprints: string[] = []
  const wanted = new Set<string>([GATE_ID])
  for (const raw of spec?.blueprints ?? []) {
    try {
      const x = expandBlueprint(String(raw))
      blueprints.push(...x.blueprints)
      x.components.forEach((c) => wanted.add(c))
    } catch (e) {
      errors.push((e as Error).message)
    }
  }
  for (const raw of spec?.components ?? []) {
    const id = String(raw)
    if (!getComponent(id)) errors.push('unknown component ' + id)
    else wanted.add(id)
  }
  for (const raw of spec?.exclude ?? []) {
    const id = String(raw)
    if (getComponent(id)?.alwaysOn) errors.push(id + ' is always attached and cannot be removed')
    else wanted.delete(id)
  }
  if (wanted.size === 1 && !errors.length) errors.push('an entity needs at least one blueprint or component besides ' + GATE_ID)
  const components = orderComponents([...wanted].filter((id) => getComponent(id)))
  for (const id of components) {
    const c = getComponent(id)!
    for (const r of c.requires ?? []) if (!wanted.has(r)) errors.push(id + ' requires ' + r)
    if (c.requiresAny?.length && !c.requiresAny.some((r) => wanted.has(r))) errors.push(id + ' requires one of ' + c.requiresAny.join(', '))
  }
  if (errors.length) return { ok: false, errors: [...new Set(errors)] }
  const uniqBlueprints = [...new Set(blueprints)]
  const ops: EntityOp[] = components.flatMap((id) => getComponent(id)!.ops.map((o) => ({ component: id, op: o.name, effect: o.effect, scopes: [...o.scopes] })))
  const entity: Entity = {
    id: entityId(components, uniqBlueprints),
    name: String(spec?.name ?? '').trim().slice(0, 80) || uniqBlueprints.join('+') || 'custom',
    blueprints: uniqBlueprints,
    components,
    scopes: [...new Set(ops.flatMap((o) => o.scopes))].sort() as PermissionScope[],
    effects: [...new Set(ops.map((o) => o.effect))],
    ops,
  }
  return { ok: true, entity: deepFreeze(entity) }
}

/** True only for an entity whose id matches what it is made of and which still carries comp.gate. */
export function isRegistryComposed(e: Partial<Entity> | null | undefined): boolean {
  if (!e || !Array.isArray(e.components) || !Array.isArray(e.blueprints) || typeof e.id !== 'string') return false
  if (!e.components.includes(GATE_ID)) return false
  return e.id === entityId(e.components, e.blueprints)
}

/** Catalog self-check: unique ids, known references, gate present and always on, blueprints compose. Empty = OK. */
export function validateCatalog(): string[] {
  const problems: string[] = []
  const ids = COMPONENTS.map((c) => c.id)
  if (new Set(ids).size !== ids.length) problems.push('duplicate component id')
  const gate = getComponent(GATE_ID)
  if (!gate?.alwaysOn) problems.push(GATE_ID + ' missing or not always-on')
  if (COMPONENTS.filter((c) => c.alwaysOn).length !== 1) problems.push('only ' + GATE_ID + ' may be always-on')
  for (const c of COMPONENTS) for (const r of [...(c.requires ?? []), ...(c.requiresAny ?? [])]) if (!getComponent(r)) problems.push(c.id + ' references unknown ' + r)
  for (const b of BLUEPRINTS) {
    for (const r of b.components) if (!getComponent(r)) problems.push(b.id + ' references unknown ' + r)
    const res = compose({ blueprints: [b.id] })
    if (!res.ok) problems.push(b.id + ': ' + res.errors.join('; '))
  }
  return problems
}

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object') {
    for (const v of Object.values(o as object)) deepFreeze(v)
    Object.freeze(o)
  }
  return o
}
