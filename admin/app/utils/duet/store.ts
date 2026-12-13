/**
 * Fraymus Ultimate (stage 5, Duet): the persistent Duet thread, its background jobs, approvals and watcher state.
 *
 * Plain files under DUET_DIR (default /app/storage/duet), so everything survives a container restart:
 *   thread.jsonl     one message per line, append-only
 *   jobs.json        background jobs, with each job's agent-loop checkpoint
 *   approvals.json   approval requests (the nonce that lets a person decide never goes into the thread text)
 *   state.json       watcher snapshots, read marker, post times
 * Writes are atomic (temp file + rename) and serialized inside this process.
 */
import { randomBytes } from 'node:crypto'
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { JobPolicy } from './profiles.js'
import type { ToolArtifact } from '../agent_tools/agent_loop.js'

export type DuetRole = 'duet' | 'user'
export type DuetKind = 'text' | 'alert' | 'progress' | 'approval' | 'job'

export type DuetMessage = {
  id: string
  ts: string
  role: DuetRole
  kind: DuetKind
  text: string
  jobId?: string
  approvalId?: string
  watcher?: string
  artifact?: ToolArtifact
}

export type JobStatus = 'queued' | 'running' | 'waiting_approval' | 'done' | 'failed' | 'cancelled'
export type DuetJob = {
  id: string
  kind: 'task' | 'reply'
  prompt: string
  policy?: JobPolicy
  messageId?: string
  status: JobStatus
  createdAt: string
  updatedAt: string
  /** agent-loop messages after the last finished tool round; a resumed job continues from here */
  checkpoint?: Array<Record<string, unknown>>
  roundsDone?: number
  resumes?: number
  result?: string
  error?: string
}

export type ApprovalStatus = 'pending' | 'approved' | 'denied' | 'expired'
export type DuetApproval = {
  id: string
  jobId?: string
  tool: string
  args: Record<string, unknown>
  risk: string
  status: ApprovalStatus
  createdAt: string
  expiresAt: string
  decidedAt?: string
  decidedBy?: 'user' | 'timeout' | 'restart' | 'cancelled'
  /** handed only to the UI; required to decide */
  nonce: string
  receipt?: string
}

export type DuetState = {
  lastReadId?: string
  snapshots: Record<string, Record<string, string>>
  lastRun: Record<string, string>
  posts: string[]
}

export const newId = (prefix: string) =>
  `${prefix}_${Date.now().toString(36)}${randomBytes(4).toString('hex')}`

export function duetDir(): string {
  return process.env.DUET_DIR || '/app/storage/duet'
}

export class DuetStore {
  private chain: Promise<unknown> = Promise.resolve()
  constructor(readonly dir: string = duetDir()) {}

  private file(name: string) {
    return path.join(this.dir, name)
  }

  /** Serialize JSON reads too: on Windows an open reader can block an atomic rename. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn)
    this.chain = run.catch(() => undefined)
    return run
  }

  private async readJson<T>(name: string, fallback: T): Promise<T> {
    try {
      return JSON.parse(await readFile(this.file(name), 'utf8')) as T
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback
      // Never replace existing jobs or approvals with an empty map after a transient read failure.
      throw error
    }
  }

  private async writeJson(name: string, value: unknown) {
    await mkdir(this.dir, { recursive: true })
    const tmp = this.file(`${name}.${process.pid}.tmp`)
    await writeFile(tmp, JSON.stringify(value, null, 1), { mode: 0o600 })
    await rename(tmp, this.file(name))
  }

  // ---- thread
  post(m: Omit<DuetMessage, 'id' | 'ts'>): Promise<DuetMessage> {
    return this.serial(async () => {
      await mkdir(this.dir, { recursive: true })
      const msg: DuetMessage = { id: newId('m'), ts: new Date().toISOString(), ...m }
      await appendFile(this.file('thread.jsonl'), JSON.stringify(msg) + '\n', { mode: 0o600 })
      return msg
    })
  }

  async messages(limit = 200): Promise<DuetMessage[]> {
    let text = ''
    try {
      text = await readFile(this.file('thread.jsonl'), 'utf8')
    } catch {
      return []
    }
    const out: DuetMessage[] = []
    for (const line of text.split('\n')) {
      if (!line) continue
      try {
        out.push(JSON.parse(line))
      } catch {
        /* skip a torn line */
      }
    }
    return out.slice(-limit)
  }

  async unread(): Promise<number> {
    const [msgs, st] = await Promise.all([this.messages(500), this.state()])
    const at = st.lastReadId ? msgs.findIndex((m) => m.id === st.lastReadId) : -1
    return msgs.slice(at + 1).filter((m) => m.role === 'duet').length
  }

  markRead(id: string) {
    return this.updateState((s) => {
      s.lastReadId = id
    })
  }

  // ---- state
  private readState(): Promise<DuetState> {
    return this.readJson<DuetState>('state.json', { snapshots: {}, lastRun: {}, posts: [] })
  }

  state(): Promise<DuetState> {
    return this.serial(() => this.readState())
  }

  updateState(fn: (s: DuetState) => void): Promise<DuetState> {
    return this.serial(async () => {
      const s = await this.readState()
      s.snapshots ??= {}
      s.lastRun ??= {}
      s.posts ??= []
      fn(s)
      await this.writeJson('state.json', s)
      return s
    })
  }

  // ---- jobs
  jobs(): Promise<Record<string, DuetJob>> {
    return this.serial(() => this.readJson<Record<string, DuetJob>>('jobs.json', {}))
  }

  updateJobs<T>(fn: (jobs: Record<string, DuetJob>) => T): Promise<T> {
    return this.serial(async () => {
      const jobs = await this.readJson<Record<string, DuetJob>>('jobs.json', {})
      const r = fn(jobs)
      await this.writeJson('jobs.json', jobs)
      return r
    })
  }

  // ---- approvals
  approvals(): Promise<Record<string, DuetApproval>> {
    return this.serial(() => this.readJson<Record<string, DuetApproval>>('approvals.json', {}))
  }

  updateApprovals<T>(fn: (a: Record<string, DuetApproval>) => T): Promise<T> {
    return this.serial(async () => {
      const a = await this.readJson<Record<string, DuetApproval>>('approvals.json', {})
      const r = fn(a)
      await this.writeJson('approvals.json', a)
      return r
    })
  }
}
