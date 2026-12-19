/**
 * Fraymus Ultimate (stage 5, Duet): the approval gate.
 *
 * A high-risk tool call made by Duet posts an Approve / Deny card in the thread and waits. Only a person can decide:
 * deciding needs the approval's nonce, which is kept in approvals.json and shown only to the UI (never in the thread
 * text the model reads), and no tool Duet can call reaches the decide endpoint (the page reader refuses loopback and
 * private addresses; the sandboxes have no network). Unanswered requests expire as denied. Every decision gets a
 * sha256 receipt in the same chain as run_shell (storage/agent-shell/receipts.jsonl).
 */
import { randomBytes, timingSafeEqual } from 'node:crypto'
import type { ToolHandler } from '../agent_tools/agent_loop.js'
import { appendReceipt } from '../agent_tools/run_shell.js'
import { withApprovedHostCall } from '../open_creation/grant.js'
import { classifyToolCall } from './risk.js'
import { DuetStore, newId, type DuetApproval } from './store.js'

export type GateOptions = {
  store: DuetStore
  timeoutMs: () => Promise<number>
  pollMs?: number
  receiptsDir?: string
  mcpReadOnly?: Record<string, string[]>
  jobId?: string
  askReason?: string
  enabled?: () => Promise<boolean>
  onWaiting?: () => Promise<void>
  onPosted?: (text: string) => void
  now?: () => number
}

async function receipt(a: DuetApproval, receiptsDir?: string) {
  const r = await appendReceipt(
    {
      ts: new Date().toISOString(),
      command: `duet-approval ${a.status}: ${a.tool} ${JSON.stringify(a.args).slice(0, 2000)}`,
      exit_code: a.status === 'approved' ? 0 : 1,
      timed_out: a.status === 'expired',
      duration_ms: Date.parse(a.decidedAt ?? a.createdAt) - Date.parse(a.createdAt),
      stdout: JSON.stringify({
        approval: a.id,
        job: a.jobId ?? null,
        decision: a.status,
        by: a.decidedBy,
        risk: a.risk,
      }),
      stderr: '',
    },
    receiptsDir
  )
  return r.receipt_sha256
}

/** A person's decision. The only way an approval becomes "approved". */
export async function decideApproval(
  store: DuetStore,
  id: string,
  decision: 'approve' | 'deny',
  nonce: string,
  receiptsDir?: string
): Promise<{ ok: boolean; status?: string; message?: string }> {
  const approvals = await store.approvals()
  const a0 = approvals[id]
  if (!a0) return { ok: false, message: 'no such approval' }
  const given = Buffer.from(String(nonce ?? ''))
  const want = Buffer.from(a0.nonce)
  if (given.length !== want.length || !timingSafeEqual(given, want)) {
    return { ok: false, message: 'invalid approval token' }
  }
  const decided = await store.updateApprovals((all) => {
    const a = all[id]
    if (!a || a.status !== 'pending') return null
    if (Date.parse(a.expiresAt) <= Date.now()) {
      a.status = 'expired'
      a.decidedBy = 'timeout'
    } else {
      a.status = decision === 'approve' ? 'approved' : 'denied'
      a.decidedBy = 'user'
    }
    a.decidedAt = new Date().toISOString()
    return { ...a }
  })
  if (!decided) return { ok: false, status: a0.status, message: `already ${a0.status}` }
  const sha = await receipt(decided, receiptsDir)
  await store.updateApprovals((all) => {
    if (all[id]) all[id].receipt = sha
  })
  await store.post({
    role: 'duet',
    kind: 'text',
    approvalId: id,
    jobId: decided.jobId,
    text: `${decided.status === 'approved' ? '✅ Approved' : decided.status === 'denied' ? '⛔ Denied' : '⌛ Expired (denied)'}: ${decided.tool}. Receipt ${sha.slice(0, 16)}`,
  })
  return { ok: true, status: decided.status }
}

/** Mark pending approvals past their time as expired (= denied), with receipts. */
export async function expireApprovals(
  store: DuetStore,
  receiptsDir?: string,
  reason: 'timeout' | 'restart' | 'cancelled' = 'timeout',
  jobId?: string
) {
  const now = Date.now()
  const expired = await store.updateApprovals((all) =>
    Object.values(all)
      .filter(
        (a) =>
          a.status === 'pending' &&
          (reason === 'cancelled'
            ? !!jobId && a.jobId === jobId
            : reason === 'restart' || Date.parse(a.expiresAt) <= now)
      )
      .map((a) => {
        a.status = 'expired'
        a.decidedBy = reason
        a.decidedAt = new Date().toISOString()
        return { ...a }
      })
  )
  for (const a of expired) {
    const sha = await receipt(a, receiptsDir)
    await store.updateApprovals((all) => {
      if (all[a.id]) all[a.id].receipt = sha
    })
    await store.post({
      role: 'duet',
      kind: 'text',
      approvalId: a.id,
      jobId: a.jobId,
      text: `⌛ Approval for ${a.tool} expired unanswered${reason === 'restart' ? ' (NOMAD restarted)' : ''}, so it was denied. Receipt ${sha.slice(0, 16)}`,
    })
  }
  return expired.length
}

/** Wrap tool handlers: high-risk calls wait for a person. */
export function gateTools(
  tools: Record<string, ToolHandler>,
  opts: GateOptions
): Record<string, ToolHandler> {
  const out: Record<string, ToolHandler> = {}
  for (const [name, handler] of Object.entries(tools)) {
    out[name] = async (args, ctx) => {
      const invoke = async () => {
        if ((opts.enabled && !(await opts.enabled())) || ctx.signal?.aborted)
          return { ok: false, content: 'Execution stopped.', summary: 'Execution stopped' }
        return handler(args, ctx)
      }
      const risk = classifyToolCall(name, args, { mcpReadOnly: opts.mcpReadOnly })
      if (risk.level !== 'high' && !opts.askReason) return invoke()
      const reason = [risk.reason, opts.askReason].filter(Boolean).join('; ')
      const timeoutMs = await opts.timeoutMs()
      const now = opts.now ?? Date.now
      const a: DuetApproval = {
        id: newId('ap'),
        jobId: opts.jobId,
        tool: name,
        args,
        risk: reason,
        status: 'pending',
        createdAt: new Date(now()).toISOString(),
        expiresAt: new Date(now() + timeoutMs).toISOString(),
        nonce: randomBytes(16).toString('hex'),
      }
      await opts.onWaiting?.()
      await opts.store.updateApprovals((all) => {
        all[a.id] = a
      })
      const shown = JSON.stringify(args)
      await opts.store.post({
        role: 'duet',
        kind: 'approval',
        approvalId: a.id,
        jobId: opts.jobId,
        text: `Approval needed: ${name} (${reason}).\n${shown}\nExpires in ${Math.round(timeoutMs / 1000)} s if unanswered.`,
      })
      opts.onPosted?.(`Approval needed: ${name}`)
      const pollMs = opts.pollMs ?? 1000
      while (true) {
        if (ctx.signal?.aborted) break
        const pending = await opts.store.approvals()
        const cur = pending[a.id]
        if (cur?.status === 'pending' && Date.parse(cur.expiresAt) <= Date.now()) {
          await expireApprovals(opts.store, opts.receiptsDir)
          continue
        }
        if (cur && cur.status !== 'pending') {
          if (cur.status === 'approved' && cur.decidedBy === 'user') return withApprovedHostCall(invoke)
          return {
            ok: false,
            content: JSON.stringify({
              status: cur.status === 'denied' ? 'denied' : 'expired',
              message: `The user did not approve ${name} (${cur.status}). Do not retry it or work around it; tell the user what you would have done.`,
            }),
            summary: `${name} ${cur.status} by ${cur.decidedBy}`,
          }
        }
        await new Promise((r) => setTimeout(r, pollMs))
      }
      if (opts.jobId) await expireApprovals(opts.store, opts.receiptsDir, 'cancelled', opts.jobId)
      return {
        ok: false,
        content: 'Error: cancelled while waiting for approval.',
        summary: 'cancelled',
      }
    }
  }
  return out
}
