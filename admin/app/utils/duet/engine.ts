/**
 * Fraymus Ultimate (stage 5, Duet): the engine. Watchers on a schedule, background jobs through the agent loop,
 * the approval gate, the thread. Everything outside (models, tools, settings, Docker) is passed in, so tests run it
 * with fakes and DuetService runs it with NOMAD's services.
 */
import type { LoopChunk, LoopMessage, ToolHandler } from '../agent_tools/agent_loop.js'
import { runAgentLoop } from '../agent_tools/agent_loop.js'
import type { ToolSchema } from '../agent_tools/tool_healing.js'
import { estimateMessagesTokens, estimateTokens } from '../token_estimate.js'
import { defaultPolicy, parsePolicy, permitsTool, profiles, type JobPolicy } from './profiles.js'
import { expireApprovals, gateTools } from './approvals.js'
import { DuetStore, newId, type DuetJob } from './store.js'
import {
  WATCHER_NAMES,
  diffSnapshots,
  inQuietHours,
  parseVerdict,
  takeSnapshot,
  underRateLimit,
  verdictPrompt,
  type WatchDeps,
  type WatcherName,
} from './watchers.js'

export type Hold = { release: () => Promise<void> }

export type DuetToolkit = {
  tools: Record<string, ToolHandler>
  schemas: unknown[]
  systemPrompt: string
  mcpReadOnly: Record<string, string[]>
}

export type DuetDeps = {
  store: DuetStore
  setting: (key: string) => Promise<unknown>
  /** one streamed model call (Ollama chatStream); tools offered when `tools` is set */
  chatStream: (req: {
    model: string
    gateway?: boolean
    messages: LoopMessage[]
    tools?: unknown[]
    numCtx?: number
    signal?: AbortSignal
  }) => Promise<AsyncIterable<LoopChunk>>
  /** one short model call for a watcher verdict */
  ask: (model: string, prompt: string) => Promise<string>
  holdGpu: (holder: string) => Promise<Hold>
  toolkit: (policy: JobPolicy, model: string, prompt: string) => Promise<DuetToolkit>
  watchDeps: () => Promise<WatchDeps>
  notify?: (text: string) => Promise<unknown>
  numCtx?: (model: string) => number | Promise<number>
  receiptsDir?: string
  log?: (msg: string) => void
}

export type WatchOutcome =
  | 'disabled'
  | 'skipped'
  | 'baseline'
  | 'unchanged'
  | 'quiet-hours'
  | 'rate-limited'
  | 'not-worth'
  | 'posted'

const num = (v: unknown, d: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d)

export class DuetEngine {
  private running = false
  private watching = false
  private current: { id: string; abort: AbortController } | null = null

  constructor(private readonly d: DuetDeps) {}

  get store() {
    return this.d.store
  }

  async enabled() {
    return (await this.d.setting('duet.enabled')) === true
  }

  async model(): Promise<string> {
    return String(
      (await this.d.setting('duet.model')) ||
        (await this.d.setting('chat.lastModel')) ||
        'qwen3:14b'
    )
  }

  async approvalTimeoutMs() {
    return Math.max(10, num(await this.d.setting('duet.approvalTimeoutS'), 600)) * 1000
  }

  // ---------------------------------------------------------------- thread & jobs
  async userMessage(text: string, asTask: boolean, policy = defaultPolicy): Promise<DuetJob> {
    const message = await this.d.store.post({
      role: 'user',
      kind: 'text',
      text: text.slice(0, 8000),
    })
    return this.enqueue(asTask ? 'task' : 'reply', text, policy, message.id)
  }

  async enqueue(
    kind: DuetJob['kind'],
    prompt: string,
    policy = defaultPolicy,
    messageId?: string
  ): Promise<DuetJob> {
    const now = new Date().toISOString()
    const job: DuetJob = {
      id: newId('job'),
      kind,
      policy,
      messageId,
      prompt: prompt.slice(0, 8000),
      status: 'queued',
      createdAt: now,
      updatedAt: now,
    }
    await this.d.store.updateJobs((j) => {
      j[job.id] = job
    })
    if (kind === 'task') {
      await this.d.store.post({
        role: 'duet',
        kind: 'job',
        jobId: job.id,
        text: `Queued ${profiles[policy.profile].label} job (${policy.mode}): ${prompt.slice(0, 200)}`,
      })
    }
    return job
  }

  async cancel(id: string) {
    const ok = await this.d.store.updateJobs((j) => {
      if (!j[id] || ['done', 'failed', 'cancelled'].includes(j[id].status)) return false
      j[id].status = 'cancelled'
      j[id].updatedAt = new Date().toISOString()
      return true
    })
    if (ok && this.current?.id === id) this.current.abort.abort()
    return ok
  }

  /** After a restart: jobs that were running continue from their last checkpoint; open approvals expire. */
  async recover(): Promise<number> {
    await expireApprovals(this.d.store, this.d.receiptsDir, 'restart')
    const resumed = await this.d.store.updateJobs((j) =>
      Object.values(j)
        .filter((x) => x.status === 'running' || x.status === 'waiting_approval')
        .map((x) => {
          x.status = 'queued'
          x.resumes = (x.resumes ?? 0) + 1
          x.updatedAt = new Date().toISOString()
          return { id: x.id, rounds: x.roundsDone ?? 0, kind: x.kind }
        })
    )
    for (const r of resumed) {
      await this.d.store.post({
        role: 'duet',
        kind: 'progress',
        jobId: r.id,
        text: `NOMAD restarted; resuming this ${r.kind === 'task' ? 'job' : 'reply'} from step ${r.rounds}.`,
      })
    }
    return resumed.length
  }

  /** Run queued jobs one at a time until none are left. */
  async drain(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      while (await this.enabled()) {
        const next = Object.values(await this.d.store.jobs())
          .filter((j) => j.status === 'queued')
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0]
        if (!next) return
        await this.runJob(next.id)
      }
    } finally {
      this.running = false
    }
  }

  private async setJob(id: string, patch: Partial<DuetJob>) {
    return this.d.store.updateJobs((j) => {
      if (!j[id] || j[id].status === 'cancelled') return false
      Object.assign(j[id], patch, { updatedAt: new Date().toISOString() })
      return true
    })
  }

  async runJob(id: string): Promise<void> {
    const jobs = await this.d.store.jobs()
    const job = jobs[id]
    if (!job || job.status !== 'queued') return
    const abort = new AbortController()
    this.current = { id, abort }
    try {
      if (!(await this.setJob(id, { status: 'running' }))) return
      const policy = job.policy ?? defaultPolicy
      if (!parsePolicy(policy.profile, policy.mode)) throw new Error('Invalid job permissions')
      const model = policy.gatewayModel || (await this.model())
      const kit = await this.d.toolkit(policy, model, job.prompt)
      const allowed = Object.fromEntries(
        Object.entries(kit.tools).filter(([name]) => permitsTool(policy, name, kit.mcpReadOnly))
      )
      const schemas = (kit.schemas as ToolSchema[]).filter((s) =>
        Object.hasOwn(allowed, s.function.name)
      )
      const tools = gateTools(allowed, {
        store: this.d.store,
        enabled: () => this.enabled(),
        askReason: policy.gatewayModel
          ? `result goes to gateway model ${model}`
          : policy.mode === 'ask'
            ? 'ask before every tool'
            : undefined,
        timeoutMs: () => this.approvalTimeoutMs(),
        receiptsDir: this.d.receiptsDir,
        mcpReadOnly: kit.mcpReadOnly,
        jobId: id,
        onWaiting: async () => {
          await this.setJob(id, { status: 'waiting_approval' })
        },
        onPosted: () => {
          void this.d.notify?.('Duet needs your approval')
        },
      })
      const system = [
        kit.systemPrompt,
        profiles[policy.profile].instruction,
        `Permission mode: ${policy.mode}. Only these tools are authorized: ${Object.keys(allowed).join(', ') || 'none'}.`,
        policy.mode === 'plan' ? 'Return a plan only; do not perform actions.' : '',
      ].join('\n')
      const rounds = job.roundsDone ?? 0
      let messages: LoopMessage[]
      if (job.checkpoint?.length) {
        messages = [
          { role: 'system', content: system },
          ...(job.checkpoint as LoopMessage[]).filter((m) => m.role !== 'system'),
        ]
      } else {
        // A later queued prompt must never be executed under this job's permissions.
        const thread =
          job.kind === 'reply' && !policy.gatewayModel && job.messageId
            ? await this.d.store.messages(100)
            : []
        const at = thread.findIndex((m) => m.id === job.messageId)
        const history = thread
          .slice(0, Math.max(0, at))
          .filter((m) => m.kind === 'text' || m.kind === 'alert' || m.artifact)
          .slice(-13)
          .map((m) => ({
            role: m.role === 'user' ? 'user' : 'assistant',
            content: m.artifact ? `${m.text} ${m.artifact.url}` : m.text,
          }))
        messages = [
          { role: 'system', content: system },
          ...history,
          {
            role: 'user',
            content:
              job.kind === 'task'
                ? `Background job. Work through it step by step with your tools, then report the result briefly.\n\n${job.prompt}`
                : job.prompt,
          },
        ]
      }
      const numCtx = policy.gatewayModel ? undefined : await this.d.numCtx?.(model)
      const schemaTokens = estimateTokens(JSON.stringify(schemas))
      let answer = ''
      let step = rounds
      let attempts = messages.filter((m) => m.role === 'tool').length
      const loop = runAgentLoop({
        messages,
        tools,
        toolSchemas: schemas,
        budget: numCtx
          ? {
              maxPromptTokens: numCtx - Math.min(2048, Math.floor(numCtx / 4)),
              estimate: (msgs) => schemaTokens + estimateMessagesTokens(msgs),
            }
          : undefined,
        signal: abort.signal,
        maxToolRounds: Math.max(0, (job.kind === 'task' ? 12 : 6) - rounds),
        onCheckpoint: async (msgs, round) => {
          step = rounds + round
          await this.setJob(id, { checkpoint: msgs as any, roundsDone: step, status: 'running' })
        },
        callModel: async (msgs, withTools) => {
          if (!(await this.enabled())) throw new Error('Duet switched off')
          const hold = policy.gatewayModel ? null : await this.d.holdGpu('nomad-duet')
          try {
            const stream = await this.d.chatStream({
              model,
              gateway: !!policy.gatewayModel,
              messages: msgs,
              numCtx,
              signal: abort.signal,
              ...(withTools ? { tools: schemas } : {}),
            })
            return (async function* () {
              try {
                yield* stream
              } finally {
                await hold?.release()
              }
            })()
          } catch (e) {
            await hold?.release()
            throw e
          }
        },
      })
      for await (const item of loop) {
        if ('toolEvent' in item) {
          const t = item.toolEvent
          if (t.phase === 'call') {
            if (++attempts > 24) throw new Error('Duet tool budget exhausted (24 calls)')
            answer = ''
          }
          if (
            t.phase === 'result' &&
            (job.kind === 'task' || t.artifact || t.ok === false) &&
            !abort.signal.aborted
          ) {
            await this.d.store.post({
              role: 'duet',
              kind: 'progress',
              jobId: id,
              artifact: t.ok ? t.artifact : undefined,
              text: `Step ${rounds + t.round}: ${t.ok === false ? '⚠️' : '✅'} ${t.name}: ${t.summary}`,
            })
          }
          continue
        }
        if (item.rethink) answer = ''
        answer += item.message?.content ?? ''
      }
      if (abort.signal.aborted) {
        await this.d.store.post({
          role: 'duet',
          kind: 'progress',
          jobId: id,
          text: 'Job cancelled.',
        })
        return
      }
      const text = answer.replace(/<think>[\s\S]*?<\/think>/g, '').trim()
      if (!text) throw new Error('Model returned no final answer')
      if (
        !(await this.setJob(id, {
          status: 'done',
          result: text.slice(0, 8000),
          checkpoint: undefined,
        }))
      )
        return
      await this.d.store.post({
        role: 'duet',
        kind: 'text',
        jobId: id,
        text: job.kind === 'task' ? `Job finished.\n\n${text}` : text,
      })
      if (job.kind === 'task') await this.d.notify?.(`Duet job finished: ${text.slice(0, 200)}`)
    } catch (e) {
      const msg = (e as Error).message
      if (!(await this.setJob(id, { status: 'failed', error: msg }))) return
      await this.d.store.post({
        role: 'duet',
        kind: 'progress',
        jobId: id,
        text: `Job failed: ${msg}`,
      })
    } finally {
      this.current = null
    }
  }

  // ---------------------------------------------------------------- watchers
  async watcherEnabled(name: WatcherName) {
    return (await this.d.setting(`duet.watch.${name}`)) === true
  }

  async runWatcher(
    name: WatcherName,
    opts: { force?: boolean; now?: Date } = {}
  ): Promise<WatchOutcome> {
    if (!opts.force && !(await this.watcherEnabled(name))) return 'disabled'
    const now = opts.now ?? new Date()
    const st = await this.d.store.state()
    const prev = st.snapshots[name]
    let snap
    try {
      snap = await takeSnapshot(name, await this.d.watchDeps(), prev)
    } catch (e) {
      this.d.log?.(`watcher ${name} failed: ${(e as Error).message}`)
      snap = null
    }
    await this.d.store.updateState((s) => {
      s.lastRun[name] = now.toISOString()
    })
    if (!snap) return 'skipped'
    if (!prev) {
      await this.d.store.updateState((s) => {
        s.snapshots[name] = snap!
      })
      return 'baseline'
    }
    const lines = diffSnapshots(prev, snap)
    if (lines.length === 0) return 'unchanged'
    // quiet hours: keep the old snapshot, so the change is noticed again afterwards
    if (inQuietHours(String((await this.d.setting('duet.quietHours')) ?? ''), now))
      return 'quiet-hours'
    const maxPerHour = num(await this.d.setting('duet.maxPostsPerHour'), 6)
    if (!underRateLimit(st.posts, maxPerHour, now.getTime())) return 'rate-limited'

    let verdict: { notify: boolean; message: string } | null = null
    const model = await this.model()
    let hold: Hold | null = null
    try {
      hold = await this.d.holdGpu('nomad-duet-watch')
      verdict = parseVerdict(await this.d.ask(model, verdictPrompt(name, lines)))
    } catch (e) {
      this.d.log?.(`watcher ${name}: model unavailable: ${(e as Error).message}`)
    } finally {
      await hold?.release()
    }
    await this.d.store.updateState((s) => {
      s.snapshots[name] = snap!
    })
    if (verdict && !verdict.notify) return 'not-worth'
    const text = verdict?.message
      ? `${verdict.message}\n\n${lines.slice(0, 6).join('\n')}`
      : `Something changed (the model could not be asked):\n${lines.slice(0, 8).join('\n')}`
    await this.d.store.post({ role: 'duet', kind: 'alert', watcher: name, text })
    await this.d.store.updateState((s) => {
      s.posts = [
        ...s.posts.filter((t) => now.getTime() - Date.parse(t) < 3_600_000),
        now.toISOString(),
      ]
    })
    await this.d.notify?.(verdict?.message || `NOMAD: ${name} changed`)
    return 'posted'
  }

  /** One scheduler tick: expire approvals, run due watchers, run queued jobs. */
  async tick(now = new Date()): Promise<Record<string, WatchOutcome>> {
    const out: Record<string, WatchOutcome> = {}
    await expireApprovals(this.d.store, this.d.receiptsDir)
    if (!(await this.enabled())) return out
    if (!this.watching) {
      this.watching = true
      try {
        const intervalMs = num(await this.d.setting('duet.intervalMin'), 5) * 60_000
        const st = await this.d.store.state()
        for (const name of WATCHER_NAMES) {
          if (!(await this.watcherEnabled(name))) continue
          const last = st.lastRun[name] ? Date.parse(st.lastRun[name]) : 0
          if (now.getTime() - last < intervalMs) continue
          out[name] = await this.runWatcher(name, { now })
        }
      } finally {
        this.watching = false
      }
    }
    void this.drain()
    return out
  }
}
