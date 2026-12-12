import { readFile, stat } from 'node:fs/promises'

/**
 * Fraymus Ultimate: wait for a GPU lock file before loading a model.
 *
 * Programs that share one graphics card with NOMAD's Ollama (an image or video studio, a render worker) can
 * hold a lock file while they use the card. The format is the one fraymus-video-studio's `gpu_lock.py`
 * defines and its worker follows: the file is created exclusively, line 1 is the holder's process id,
 * line 2 (optional) names the holder, and a file older than 900 s is stale, because a holder that died
 * cannot remove it. A live holder renews the file's time while it works.
 *
 * NOMAD only reads the lock. It never takes it: a chat that held the card would make every render wait.
 */

export const STALE_AFTER_S = 900
export const DEFAULT_MAX_WAIT_S = 120
export const MAX_WAIT_LIMIT_S = 900

export type GpuLockState = {
  held: boolean
  holder: string | null
  pid: number | null
  ageS: number | null
  stale: boolean
  error?: string
}

export type GpuWaitResult = {
  waitedMs: number
  timedOut: boolean
  state: GpuLockState
}

const FREE: GpuLockState = { held: false, holder: null, pid: null, ageS: null, stale: false }

/**
 * Stage 3: holder lines of the locks this NOMAD process holds right now. NOMAD's own model calls inside a turn that
 * holds the lock (the chat model, the vision model, embeddings for a knowledge-base search) must not wait for it.
 */
export const OWN_HOLDERS = new Set<string>()

/** Printable ASCII only, short: the holder line is written by another program and shown in the chat. */
function cleanHolder(line: string | undefined): string | null {
  const s = (line ?? '')
    .replace(/[^\x20-\x7e]/g, '')
    .trim()
    .slice(0, 80)
  return s || null
}

/** Pure: what a lock file's text and age mean. */
export function interpretLock(text: string, ageS: number): GpuLockState {
  const [first, second] = text.split(/\r?\n/)
  const pid = Number.parseInt((first ?? '').trim(), 10)
  const stale = ageS > STALE_AFTER_S
  return {
    held: !stale,
    holder: cleanHolder(second) ?? (Number.isFinite(pid) ? `process ${pid}` : 'another program'),
    pid: Number.isFinite(pid) ? pid : null,
    ageS: Math.round(ageS),
    stale,
  }
}

export async function readGpuLock(
  path: string,
  now: () => number = Date.now
): Promise<GpuLockState> {
  try {
    const info = await stat(path)
    const text = await readFile(path, 'utf8')
    return interpretLock(text, Math.max(0, (now() - info.mtimeMs) / 1000))
  } catch (err: any) {
    // Gone between stat and read, or never there: the card is free.
    if (err?.code === 'ENOENT') return FREE
    // Unreadable (permissions, a folder that is not mounted): do not block chats on a lock we cannot see.
    return { ...FREE, error: err?.message ?? String(err) }
  }
}

/** Clamp a stored setting to a wait in seconds. */
export function maxWaitSeconds(raw: unknown, fallback = DEFAULT_MAX_WAIT_S): number {
  const n = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10)
  if (!Number.isFinite(n)) return fallback
  return Math.min(MAX_WAIT_LIMIT_S, Math.max(0, Math.round(n)))
}

export function busyMessage(state: GpuLockState, waitedS: number): string {
  const who = state.holder ?? 'another program'
  return `The graphics card is busy (${who}). Waited ${waitedS} s; the model was not loaded so that work is not disturbed. Try again in a few minutes.`
}

export function waitingMessage(state: GpuLockState, waitedS: number): string {
  return `Waiting for the graphics card (in use by ${state.holder ?? 'another program'}, ${waitedS} s so far)`
}

/**
 * Poll until the lock is free, stale, or `maxWaitMs` has passed. `onWait` is called on the first poll that
 * finds the card held and then every `notifyEveryMs`, so a chat can say why it is slow.
 */
export async function waitForGpu(
  path: string,
  opts: {
    maxWaitMs: number
    pollMs?: number
    notifyEveryMs?: number
    signal?: AbortSignal
    onWait?: (state: GpuLockState, waitedS: number) => void
    now?: () => number
    sleep?: (ms: number) => Promise<void>
  }
): Promise<GpuWaitResult> {
  const now = opts.now ?? Date.now
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const pollMs = opts.pollMs ?? 1000
  const notifyEveryMs = opts.notifyEveryMs ?? 5000
  const start = now()
  let lastNotify = -Infinity
  while (true) {
    const state = await readGpuLock(path, now)
    const waitedMs = now() - start
    if (!state.held || (state.holder !== null && OWN_HOLDERS.has(state.holder))) {
      return { waitedMs, timedOut: false, state }
    }
    if (opts.signal?.aborted || waitedMs >= opts.maxWaitMs)
      return { waitedMs, timedOut: true, state }
    if (opts.onWait && waitedMs - lastNotify >= notifyEveryMs) {
      lastNotify = waitedMs
      opts.onWait(state, Math.round(waitedMs / 1000))
    }
    await sleep(Math.min(pollMs, Math.max(1, opts.maxWaitMs - waitedMs)))
  }
}

/**
 * Fraymus Ultimate (agent tools, stage 3): TAKE the shared GPU lock for one NOMAD GPU job — a chat turn on the local
 * card, a ComfyUI image, a vision call — so the studio waits for NOMAD the way NOMAD waits for the studio.
 *
 * Same protocol as fraymus-video-studio's gpu_lock.py: create the file exclusively (O_CREAT|O_EXCL), line 1 the
 * process id, line 2 the holder's name; renew the file's time while working; remove it when done. Two differences,
 * both on purpose: NOMAD never removes someone else's lock, not even a stale one (a stale lock is reported as
 * "GPU busy" for a person to clear), and it only removes its own file after checking the contents are still its own.
 */
export type GpuHold = {
  /** False when no lock was taken (no path configured, or the folder is not writable). */
  held: boolean
  waitedMs: number
  release: () => Promise<void>
}

export class GpuLockTimeoutError extends Error {
  constructor(
    message: string,
    public readonly state: GpuLockState,
    public readonly waitedS: number
  ) {
    super(message)
    this.name = 'GpuLockTimeoutError'
  }
}

export type AcquireFs = {
  open: (
    path: string,
    flags: string
  ) => Promise<{ write: (s: string) => Promise<unknown>; close: () => Promise<void> }>
  readFile: (path: string, enc: 'utf8') => Promise<string>
  unlink: (path: string) => Promise<void>
  utimes: (path: string, a: Date, m: Date) => Promise<void>
  stat: (path: string) => Promise<{ mtimeMs: number }>
}

const NOOP_HOLD: GpuHold = { held: false, waitedMs: 0, release: async () => {} }

export async function acquireGpuLock(
  path: string,
  opts: {
    holder: string
    maxWaitMs: number
    pollMs?: number
    renewMs?: number
    notifyEveryMs?: number
    signal?: AbortSignal
    onWait?: (state: GpuLockState, waitedS: number) => void
    /** Called when the lock folder cannot be written: the job goes ahead unlocked (as before stage 3). */
    onUnwritable?: (error: string) => void
    now?: () => number
    sleep?: (ms: number) => Promise<void>
    fs?: AcquireFs
    pid?: number
  }
): Promise<GpuHold> {
  const fsImpl: AcquireFs = opts.fs ?? ((await import('node:fs/promises')) as unknown as AcquireFs)
  const now = opts.now ?? Date.now
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const pollMs = opts.pollMs ?? 500
  const notifyEveryMs = opts.notifyEveryMs ?? 5000
  const holderLine = opts.holder.replace(/[^\x20-\x7e]/g, '').slice(0, 60) || 'nomad'
  // a token of our own on line 2, so release() never removes a lock someone else re-created in the meantime
  const token = `${holderLine} ${Math.random().toString(36).slice(2, 10)}`
  const body = `${opts.pid ?? process.pid}\n${token}\n`
  const start = now()
  let lastNotify = -Infinity
  while (true) {
    try {
      const fh = await fsImpl.open(path, 'wx')
      try {
        await fh.write(body)
      } finally {
        await fh.close()
      }
      break
    } catch (err: any) {
      if (err?.code !== 'EEXIST') {
        opts.onUnwritable?.(err?.message ?? String(err))
        return { ...NOOP_HOLD, waitedMs: now() - start }
      }
    }
    const waitedMs = now() - start
    let state: GpuLockState
    try {
      const info = await fsImpl.stat(path)
      const text = await fsImpl.readFile(path, 'utf8')
      state = interpretLock(text, Math.max(0, (now() - info.mtimeMs) / 1000))
    } catch {
      continue // released between our open and our read: try again at once
    }
    if (opts.signal?.aborted || waitedMs >= opts.maxWaitMs) {
      throw new GpuLockTimeoutError(
        state.stale
          ? `The graphics card lock has been held by ${state.holder ?? 'another program'} for ${Math.round((state.ageS ?? 0) / 60)} minutes without being renewed. NOMAD does not break other programs' locks; ask whoever runs that job to clear it.`
          : busyMessage(state, Math.round(waitedMs / 1000)),
        state,
        Math.round(waitedMs / 1000)
      )
    }
    if (opts.onWait && waitedMs - lastNotify >= notifyEveryMs) {
      lastNotify = waitedMs
      opts.onWait(state, Math.round(waitedMs / 1000))
    }
    await sleep(Math.min(pollMs, Math.max(1, opts.maxWaitMs - waitedMs)))
  }

  const waitedMs = now() - start
  OWN_HOLDERS.add(token)
  const renewMs = opts.renewMs ?? 60_000
  const timer = setInterval(() => {
    const t = new Date()
    fsImpl.utimes(path, t, t).catch(() => undefined)
  }, renewMs)
  timer.unref?.()
  let released = false
  return {
    held: true,
    waitedMs,
    release: async () => {
      if (released) return
      released = true
      clearInterval(timer)
      OWN_HOLDERS.delete(token)
      try {
        const text = await fsImpl.readFile(path, 'utf8')
        if (text.split(/\r?\n/)[1] === token) await fsImpl.unlink(path)
      } catch {
        // already gone
      }
    },
  }
}
