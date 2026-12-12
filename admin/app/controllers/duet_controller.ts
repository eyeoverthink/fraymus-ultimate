import type { HttpContext } from '@adonisjs/core/http'
import KVStore from '#models/kv_store'
import { duetService } from '#services/duet_service'
import { decideApproval } from '../utils/duet/approvals.js'
import { WATCHER_LABELS, WATCHER_NAMES, type WatcherName } from '../utils/duet/watchers.js'

/** Fraymus Ultimate (stage 5): the Duet thread, jobs, approvals and watchers. */
export default class DuetController {
  async summary({}: HttpContext) {
    const d = await duetService()
    const [unread, approvals] = await Promise.all([d.store.unread(), d.store.approvals()])
    const pending = Object.values(approvals).filter((a) => a.status === 'pending').length
    const last = (await d.store.messages(1))[0]
    return {
      enabled: (await KVStore.getValue('duet.enabled')) === true,
      unread,
      pendingApprovals: pending,
      last: last
        ? { id: last.id, ts: last.ts, text: last.text.slice(0, 160), role: last.role }
        : null,
    }
  }

  async messages({ request }: HttpContext) {
    const d = await duetService()
    const limit = Math.min(500, Math.max(1, Number(request.input('limit')) || 200))
    const [messages, approvals, jobs] = await Promise.all([
      d.store.messages(limit),
      d.store.approvals(),
      d.store.jobs(),
    ])
    // the nonce goes to the page only (it is what the Approve button sends); the model never sees this payload
    const cards = Object.fromEntries(
      Object.values(approvals).map((a) => [
        a.id,
        {
          id: a.id,
          tool: a.tool,
          risk: a.risk,
          status: a.status,
          expiresAt: a.expiresAt,
          decidedBy: a.decidedBy,
          receipt: a.receipt,
          nonce: a.status === 'pending' ? a.nonce : undefined,
        },
      ])
    )
    const jobList = Object.values(jobs)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 20)
      .map(({ checkpoint, ...j }) => ({
        ...j,
        steps: j.roundsDone ?? 0,
        hasCheckpoint: !!checkpoint,
      }))
    return { messages, approvals: cards, jobs: jobList }
  }

  async post({ request, response }: HttpContext) {
    const text = String(request.input('text') ?? '').trim()
    if (!text) return response.badRequest({ message: 'text is required' })
    const d = await duetService()
    const job = await d.engine.userMessage(text, request.input('task') === true)
    void d.engine.drain()
    return { job: { id: job.id, kind: job.kind, status: job.status } }
  }

  async read({ request }: HttpContext) {
    const d = await duetService()
    const id = String(request.input('id') ?? '') || (await d.store.messages(1))[0]?.id
    if (id) await d.store.markRead(id)
    return { ok: true }
  }

  async decide({ params, request, response }: HttpContext) {
    const decision = request.input('decision')
    if (decision !== 'approve' && decision !== 'deny') {
      return response.badRequest({ message: 'decision must be approve or deny' })
    }
    const d = await duetService()
    const r = await decideApproval(
      d.store,
      String(params.id),
      decision,
      String(request.input('nonce') ?? '')
    )
    return r.ok ? r : response.status(409).send(r)
  }

  async cancelJob({ params }: HttpContext) {
    const d = await duetService()
    return { ok: await d.engine.cancel(String(params.id)) }
  }

  async watchers({}: HttpContext) {
    const d = await duetService()
    const st = await d.store.state()
    return Promise.all(
      WATCHER_NAMES.map(async (name) => ({
        name,
        label: WATCHER_LABELS[name],
        enabled: (await KVStore.getValue(`duet.watch.${name}` as any)) === true,
        lastRun: st.lastRun[name] ?? null,
        keys: Object.keys(st.snapshots[name] ?? {}).length,
      }))
    )
  }

  async runWatcher({ request, response }: HttpContext) {
    const name = String(request.input('name') ?? '') as WatcherName
    if (!WATCHER_NAMES.includes(name)) return response.badRequest({ message: 'unknown watcher' })
    const d = await duetService()
    const t0 = Date.now()
    const outcome = await d.engine.runWatcher(name, { force: true })
    return { name, outcome, ms: Date.now() - t0 }
  }
}
