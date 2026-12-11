/**
 * FRAYMUS Mirror: the self-healing ToolDispatcher. For every call: verify the grant signature and required scopes
 * (else BLOCKED), refuse an identical call that failed in the session's last 2 turns (dedup guard), execute with
 * self-heal (max 3 attempts), and append a hash-chained SHA-256 receipt (the shared chain.jsonl).
 */
import { randomUUID } from 'node:crypto'
import { canon } from '../agent_tools/maestro_skills.js'
import type { ReceiptChain } from './receipts.js'
import { sha256 } from './receipts.js'
import type { FraymusSkill, SkillOutcome, ToolReceipt, ToolStatus } from './skill_contract.js'
import { grantProblem } from './skill_contract.js'

export const MAX_HEAL_ATTEMPTS = 3
export const DEDUP_TURNS = 2

export type DispatchResult = { status: ToolStatus; output: unknown; error?: string; receipt: ToolReceipt }

export class ToolDispatcher {
  private skills = new Map<string, FraymusSkill>()
  private history = new Map<string, Array<{ key: string; failed: boolean }>>()
  constructor(private chain: ReceiptChain, private key: () => Promise<Buffer>) {}

  register(skill: FraymusSkill) {
    const id = `${skill.namespace}.${skill.name}`
    if (this.skills.has(id)) throw new Error(`skill ${id} already registered`)
    this.skills.set(id, skill)
    return this
  }

  list() {
    return [...this.skills.entries()].map(([id, s]) => ({ id, namespace: s.namespace, name: s.name, description: s.description, requiredScopes: s.requiredScopes, inputSchema: s.inputSchema }))
  }

  namespaces() {
    return [...new Set([...this.skills.values()].map((s) => s.namespace))]
  }

  static callKey(toolName: string, args: unknown) {
    return sha256(`${toolName}\n${canon(args ?? {})}`)
  }

  private async receipt(toolName: string, correlationId: string, args: unknown, output: unknown, status: ToolStatus, attempts: number, note: string): Promise<ToolReceipt> {
    const argsSha256 = sha256(canon(args ?? {}))
    const outputSha256 = sha256(canon(output ?? null))
    const r = await this.chain.append(`tool:${toolName}`, [{ text: toolName, sha256: argsSha256 }], [{ text: status, sha256: outputSha256 }], note.slice(0, 300), { correlationId, status, attempts })
    return { receiptId: r.hash, correlationId, toolName, argsSha256, outputSha256, prevReceiptHash: r.prev_hash, status, attempts, timestampUtc: r.ts }
  }

  async dispatch(toolName: string, args: unknown, grant: any, correlationId: string = randomUUID()): Promise<DispatchResult> {
    const skill = this.skills.get(toolName)
    if (!skill) {
      const receipt = await this.receipt(toolName, correlationId, args, null, 'BLOCKED', 0, 'unknown skill')
      return { status: 'BLOCKED', output: null, error: `unknown skill ${toolName}`, receipt }
    }
    const problem = grantProblem(grant, skill.requiredScopes, await this.key())
    if (problem) {
      const receipt = await this.receipt(toolName, correlationId, args, null, 'BLOCKED', 0, `REJECTED: ${problem}`)
      return { status: 'BLOCKED', output: null, error: `REJECTED: ${problem}`, receipt }
    }
    const session = String(grant.sessionId)
    const turns = this.history.get(session) ?? []
    const key = ToolDispatcher.callKey(toolName, args)
    if (turns.slice(-DEDUP_TURNS).some((t) => t.key === key && t.failed)) {
      const receipt = await this.receipt(toolName, correlationId, args, null, 'BLOCKED', 0, 'dedup guard: identical call failed in the last 2 turns')
      return { status: 'BLOCKED', output: null, error: 'dedup guard: this exact call just failed; change the arguments', receipt }
    }
    let input: any = args
    let outcome: SkillOutcome<unknown> = { ok: false, output: null, error: 'not run' }
    let attempts = 0
    const tried = new Set<string>()
    for (let i = 0; i < MAX_HEAL_ATTEMPTS; i++) {
      const k = sha256(canon(input ?? {}))
      if (tried.has(k)) break
      tried.add(k)
      attempts++
      try {
        outcome = await skill.execute(input, { grant, correlationId, attempt: attempts })
      } catch (e) {
        outcome = { ok: false, output: null, error: (e as Error).message }
      }
      if (outcome.ok || outcome.blocked) break
      const healed = skill.heal?.(input, outcome) ?? null
      if (healed === null) break
      input = healed
    }
    const status: ToolStatus = outcome.blocked ? 'BLOCKED' : outcome.ok ? (attempts > 1 ? 'HEALED' : 'OK') : 'FAILED'
    turns.push({ key, failed: !outcome.ok })
    this.history.set(session, turns.slice(-10))
    const receipt = await this.receipt(toolName, correlationId, args, outcome.output, status, attempts, outcome.error ?? status)
    return { status, output: outcome.output, ...(outcome.error ? { error: outcome.error } : {}), receipt }
  }
}
