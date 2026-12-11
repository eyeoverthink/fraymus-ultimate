/**
 * FRAYMUS Mirror: the unified skill contract. Every mirror capability is a FraymusSkill in one of 12 namespaces,
 * invoked only through the ToolDispatcher with a signed PermissionGrant.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { canon } from '../agent_tools/maestro_skills.js'

export type PermissionScope = 'read' | 'write' | 'network' | 'exec' | 'browser' | 'gpu' | 'remote'
export const PERMISSION_SCOPES: PermissionScope[] = ['read', 'write', 'network', 'exec', 'browser', 'gpu', 'remote']

export type PermissionGrant = {
  sessionId: string
  scopes: PermissionScope[]
  sandboxEnabled: boolean
  allowedPaths: string[]
  issuedAt: string
  signature: string
}

export type ToolStatus = 'OK' | 'BLOCKED' | 'FAILED' | 'HEALED'
export type ToolReceipt = {
  receiptId: string
  correlationId: string
  toolName: string
  argsSha256: string
  outputSha256: string
  prevReceiptHash: string
  status: ToolStatus
  attempts: number
  timestampUtc: string
}

export const SKILL_NAMESPACES = [
  'model_hub', 'inference_api', 'dataset_forge', 'train_engine', 'model_export', 'sandbox_exec',
  'browser_use', 'research_rag', 'media_studio', 'audio_studio', 'agent_bridge', 'remote_tunnel',
] as const
export type SkillNamespace = (typeof SKILL_NAMESPACES)[number]

export type SkillContext = { grant: PermissionGrant; correlationId: string; attempt: number }
/** What a skill returns. `ok: false` with `blocked: true` means a policy refusal (not retried, not healed). */
export type SkillOutcome<T> = { ok: boolean; blocked?: boolean; output: T; error?: string }

export interface FraymusSkill<TInput = any, TOutput = any> {
  name: string
  namespace: SkillNamespace
  description: string
  requiredScopes: PermissionScope[]
  inputSchema: { type: 'object'; properties: Record<string, any>; required?: string[] }
  execute(input: TInput, ctx: SkillContext): Promise<SkillOutcome<TOutput>>
  /** optional self-heal: a repaired input for the next attempt, or null */
  heal?(input: TInput, failure: SkillOutcome<TOutput>): TInput | null
}

export const GRANT_TTL_MS = 8 * 60 * 60 * 1000

export function grantPayload(g: Omit<PermissionGrant, 'signature'>) {
  return canon({ sessionId: g.sessionId, scopes: [...g.scopes].sort(), sandboxEnabled: g.sandboxEnabled, allowedPaths: g.allowedPaths, issuedAt: g.issuedAt })
}

export function signGrant(g: Omit<PermissionGrant, 'signature'>, key: Buffer): PermissionGrant {
  const scopes = [...new Set(g.scopes)].filter((s) => PERMISSION_SCOPES.includes(s)).sort() as PermissionScope[]
  const base = { ...g, scopes }
  return { ...base, signature: createHmac('sha256', key).update(grantPayload(base)).digest('hex') }
}

/** Why a grant cannot be used for a skill, or null. */
export function grantProblem(g: any, required: PermissionScope[], key: Buffer, now = Date.now()): string | null {
  if (!g || typeof g !== 'object' || !g.sessionId) return 'no permission grant'
  if (typeof g.signature !== 'string' || !/^[0-9a-f]{64}$/.test(g.signature)) return 'unsigned permission grant'
  if (!Array.isArray(g.scopes) || !Array.isArray(g.allowedPaths)) return 'malformed grant'
  const want = Buffer.from(createHmac('sha256', key).update(grantPayload(g)).digest('hex'), 'hex')
  const got = Buffer.from(g.signature, 'hex')
  if (want.length !== got.length || !timingSafeEqual(want, got)) return 'bad grant signature (altered or not issued by this server)'
  const age = now - Date.parse(g.issuedAt)
  if (!(age >= 0 && age <= GRANT_TTL_MS)) return 'grant expired'
  if (g.sandboxEnabled !== true) return 'sandbox cannot be disabled'
  const missing = required.filter((s) => !g.scopes.includes(s))
  if (missing.length) return `missing scope: ${missing.join(', ')}`
  return null
}
