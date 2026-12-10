/**
 * Fraymus Ultimate (stage 5, Duet): the engine. Watchers on a schedule, background jobs through the agent loop,
 * the approval gate, the thread. Everything outside (models, tools, settings, Docker) is passed in, so tests run it
 * with fakes and DuetService runs it with NOMAD's services.
 */
import type { LoopChunk, LoopMessage, ToolHandler } from '../agent_tools/agent_loop.js'
import { runAgentLoop } from '../agent_tools/agent_loop.js'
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
    messages: LoopMessage[]
    tools?: unknown[]
    numCtx?: number
    signal?: AbortSignal
  }) => Promise<AsyncIterable<LoopChunk>>
  /** one short model call for a watcher verdict */
  ask: (model: string, prompt: string) => Promise<string>
  holdGpu: (holder: string) => Promise<Hold>
  toolkit: () => Promise<DuetToolkit>
  watchDeps: () => Promise<WatchDeps>
  notify?: (text: string) => Promise<unknown>
  numCtx?: (model: string) => number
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
  async userMessage(text: string, asTask: boolean): Promise<DuetJob> {
    await this.d.store.post({ role: 'user', kind: 'text', text: text.slice(0, 8000) })
    return this.enqueue(asTask ? 'task' : 'reply', text)
  }

  async enqueue(kind: DuetJob['kind'], prompt: string): Promise<DuetJob> {
    const now = new Date().toISOString()
    const job: DuetJob = {
      id: newId('job'),
      kind,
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
        text: `Queued background job: ${prompt.slice(0, 200)}`,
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
      while (true) {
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
    await this.d.store.updateJobs((j) => {
      if (j[id]) Object.assign(j[id], patch, { updatedAt: new Date().toISOString() })
    })
  }

  async runJob(id: string): Promise<void> {
    const job = (await this.d.store.jobs())[id]
    if (!job || job.status !== 'queued') return
    const abort = new AbortController()
    this.current = { id, abort }
    await this.setJob(id, { status: 'running' })
    try {
      const model = await this.model()
      const kit = await this.d.toolkit()
      const tools = gateTools(kit.tools, {
        store: this.d.store,
        timeoutMs: () => this.approvalTimeoutMs(),
        receiptsDir: this.d.receiptsDir,
        mcpReadOnly: kit.mcpReadOnly,
        jobId: id,
        onPosted: () => {
          void this.setJob(id, { status: 'waiting_approval' })
          void this.d.notify?.('Duet needs your approval')
        },
      })
      const rounds = job.roundsDone ?? 0
      let messages: LoopMessage[]
      if (job.checkpoint?.length) {
        messages = job.checkpoint as LoopMessage[]
      } else {
        const history =
          job.kind === 'reply'
            ? (await this.d.store.messages(14))
                .filter((m) => m.kind === 'text' || m.kind === 'alert')
                .slice(0, -1)
                .map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.text }))
            : []
        messages = [
          { role: 'system', content: kit.systemPrompt },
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
      const numCtx = this.d.numCtx?.(model)
      let answer = ''
      let step = rounds
      const loop = runAgentLoop({
        messages,
        tools,
        signal: abort.signal,
        maxToolRounds: Math.max(1, 6 - rounds),
        onCheckpoint: async (msgs, round) => {
          step = rounds + round
          await this.setJob(id, { checkpoint: msgs as any, roundsDone: step, status: 'running' })
        },
        callModel: async (msgs, withTools) => {
          const hold = await this.d.holdGpu('nomad-duet')
          try {
            const stream = await this.d.chatStream({
              model,
              messages: msgs,
              numCtx,
              signal: abort.signal,
              ...(withTools ? { tools: kit.schemas } : {}),
            })
            return (async function* () {
              try {
                yield* stream
              } finally {
                await hold.release()
              }
            })()
          } catch (e) {
            await hold.release()
            throw e
          }
        },
      })
      for await (const item of loop) {
        if ('toolEvent' in item) {
          const t = item.toolEvent
          if (t.phase === 'result' && job.kind === 'task') {
            await this.d.store.post({
              role: 'duet',
              kind: 'progress',
              jobId: id,
              text: `Step ${rounds + t.round}: ${t.ok === false ? '⚠️' : '✓'} ${t.name}: ${t.summary}`,
            })
          }
          continue
        }
        if (item.rethink) answer = ''
        answer += item.message?.content ?? ''
      }
      const status = (await this.d.store.jobs())[id]?.status
      if (status === 'cancelled') {
        await this.d.store.post({
          role: 'duet',
          kind: 'progress',
          jobId: id,
          text: 'Job cancelled.',
        })
        return
      }
      const text = answer.replace(/<think>[\s\S]*?<\/think>/g, '').trim() || '(no answer)'
      await this.setJob(id, { status: 'done', result: text.slice(0, 8000), checkpoint: undefined })
      await this.d.store.post({
        role: 'duet',
        kind: 'text',
        jobId: id,
        text: job.kind === 'task' ? `Job finished.\n\n${text}` : text,
      })
      if (job.kind === 'task') await this.d.notify?.(`Duet job finished: ${text.slice(0, 200)}`)
    } catch (e) {
      const msg = (e as Error).message
      await this.setJob(id, { status: 'failed', error: msg })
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

  /**
   * One scheduler tick: expire approvals, run due watchers, run queued jobs. "Duet on" (`duet.enabled`) gates only the
   * watchers and their proactive posts; background jobs the user asked for always run, including ones resumed after a
   * restart.
   */
  async tick(now = new Date()): Promise<Record<string, WatchOutcome>> {
    const out: Record<string, WatchOutcome> = {}
    await expireApprovals(this.d.store, this.d.receiptsDir)
    if ((await this.enabled()) && !this.watching) {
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
