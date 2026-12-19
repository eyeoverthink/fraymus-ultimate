import type { HttpContext } from '@adonisjs/core/http'
import KVStore from '#models/kv_store'
import { duetService } from '#services/duet_service'
import { decideApproval } from '../utils/duet/approvals.js'
import { parsePolicy, profiles, type Profile } from '../utils/duet/profiles.js'
import { gatewayModel } from '../utils/duet/gateway.js'
import { listSkills, parseFrontmatter } from '../utils/agent_tools/maestro_skills.js'
import { WATCHER_LABELS, WATCHER_NAMES, type WatcherName } from '../utils/duet/watchers.js'
import {
  checkOperatorToken,
  denyUnlessOperator,
  presentedOperatorToken,
} from '../utils/fraymus_mirror/operator_auth.js'
import { creationPath } from '../utils/open_creation/path.js'

function denyUnlessHostOperator(ctx: HttpContext) {
  if (creationPath() !== 'host') return null
  return denyUnlessOperator(ctx)
}

/** Fraymus Ultimate (stage 5): the Duet thread, jobs, approvals and watchers. */
export default class DuetController {
  async summary(ctx: HttpContext) {
    const d = await duetService()
    const [unread, approvals] = await Promise.all([d.store.unread(), d.store.approvals()])
    const pending = Object.values(approvals).filter((a) => a.status === 'pending').length
    const [last] = await d.store.messages(1)
    const host = creationPath() === 'host'
    const operator = checkOperatorToken(
      presentedOperatorToken((name) => ctx.request.header(name)),
      process.env.FRAYMUS_MIRROR_ADMIN_TOKEN
    ).ok
    const showText = !host || operator
    return {
      enabled: (await KVStore.getValue('duet.enabled')) === true,
      unread,
      pendingApprovals: pending,
      last: last
        ? {
            id: last.id,
            ts: last.ts,
            role: last.role,
            ...(showText ? { text: last.text.slice(0, 160) } : {}),
          }
        : null,
    }
  }

  async messages(ctx: HttpContext) {
    const denied = denyUnlessHostOperator(ctx)
    if (denied) return denied
    const { request } = ctx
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
    const agents = (Object.keys(profiles) as Profile[]).map((id) => ({
      id,
      label: profiles[id].label,
      scope: profiles[id].scope,
      gatewayModel: gatewayModel(id),
    }))
    return { messages, approvals: cards, jobs: jobList, agents }
  }

  async capabilities({ request, response }: HttpContext) {
    const policy = parsePolicy(request.input('profile'), request.input('mode'))
    if (!policy) return response.badRequest({ message: 'Unknown agent or permission mode' })
    if (request.input('gateway') === '1') {
      policy.gatewayModel = gatewayModel(policy.profile)
      if (!policy.gatewayModel) return response.badRequest({ message: 'Gateway unavailable' })
    }
    const d = await duetService()
    const model = policy.gatewayModel ?? (await d.engine.model())
    const kit = await d.toolkit(policy, model, '')
    const catalog = kit.tools.read_skill ? await listSkills() : []
    const skills = catalog
      .filter((s) => parseFrontmatter(s.text)['user-invocable'] !== 'false')
      .map(({ name, description }) => ({ name, description }))
    return { model, tools: Object.keys(kit.tools), skills }
  }

  async post(ctx: HttpContext) {
    const denied = denyUnlessHostOperator(ctx)
    if (denied) return denied
    const { request, response } = ctx
    const text = String(request.input('text') ?? '').trim()
    if (!text) return response.badRequest({ message: 'text is required' })
    const policy = parsePolicy(
      request.input('profile', 'duet'),
      request.input('mode', 'supervised')
    )
    if (!policy) return response.badRequest({ message: 'Unknown agent or permission mode' })
    const requested = request.input('gatewayModel')
    if (requested !== undefined) {
      if (!requested || requested !== gatewayModel(policy.profile))
        return response.badRequest({ message: 'Gateway model not configured for this profile' })
      policy.gatewayModel = requested
    }
    const d = await duetService()
    if (!(await d.engine.enabled()))
      return response.status(409).send({ message: 'Turn Duet on in Settings before sending.' })
    const job = await d.engine.userMessage(text, request.input('task') === true, policy)
    void d.engine.drain()
    return { job: { id: job.id, kind: job.kind, status: job.status } }
  }

  async read({ request }: HttpContext) {
    const d = await duetService()
    const provided = String(request.input('id') ?? '')
    const [last] = provided ? [] : await d.store.messages(1)
    const id = provided || last?.id
    if (id) await d.store.markRead(id)
    return { ok: true }
  }

  async decide(ctx: HttpContext) {
    const denied = denyUnlessHostOperator(ctx)
    if (denied) return denied
    const { params, request, response } = ctx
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
