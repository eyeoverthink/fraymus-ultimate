/**
 * Fraymus Ultimate (agent tools, stage 4): run_shell, in a throwaway locked-down container.
 *
 * Never in nomad_admin and never on the host: every call starts a fresh container from RUN_SHELL_IMAGE (an image
 * already on this machine; it is never downloaded by this tool) with no network, a read-only root, a scratch /work
 * tmpfs, CPU / memory / process / time caps, every capability dropped, running as nobody, and removes it after.
 * Output is capped. Off unless the "ai.runShell" setting is on.
 *
 * Every command and its result are appended to a receipt log (JSON lines). Each receipt holds the sha256 of the
 * command, stdout and stderr, and is chained to the previous receipt by its own sha256, so a removed or edited
 * entry shows.
 */
import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { ToolResult } from './agent_loop.js'
import { truncate } from './agent_loop.js'
import {
  SANDBOX_LABEL,
  demuxDockerLogs,
  type SandboxDocker,
  type SandboxContainer,
} from './python_sandbox.js'
import { applyWorkspace, workspaceActive } from './sandbox_env.js'

export const DEFAULT_SHELL_IMAGE = 'python:3-slim'
export const SHELL_TIMEOUT_MS = 30_000
export const MAX_COMMAND_CHARS = 8000
const MAX_STDOUT = 8000
const MAX_STDERR = 3000
export const RECEIPT_GENESIS = '0'.repeat(64)

export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex')

export function receiptDir(): string {
  return process.env.AGENT_SHELL_DIR || '/app/storage/agent-shell'
}

/** The container config. Exported so tests can check every restriction. */
export function shellContainerConfig(
  command: string,
  image = DEFAULT_SHELL_IMAGE
): Record<string, any> {
  return applyWorkspace({
    Image: image,
    Cmd: ['/bin/sh', '-c', command],
    WorkingDir: '/work',
    User: '65534:65534',
    Env: ['HOME=/work', 'TMPDIR=/tmp', 'PATH=/usr/local/bin:/usr/bin:/bin'],
    Tty: false,
    OpenStdin: false,
    NetworkDisabled: true,
    Labels: { [SANDBOX_LABEL]: 'run-shell' },
    HostConfig: {
      NetworkMode: 'none',
      Memory: 256 * 1024 * 1024,
      MemorySwap: 256 * 1024 * 1024,
      NanoCpus: 1_000_000_000,
      PidsLimit: 64,
      ReadonlyRootfs: true,
      Tmpfs: {
        '/work': 'rw,nosuid,nodev,size=64m,mode=1777',
        '/tmp': 'rw,nosuid,nodev,noexec,size=16m,mode=1777',
      },
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges'],
      Ulimits: [{ Name: 'fsize', Soft: 32 * 1024 * 1024, Hard: 32 * 1024 * 1024 }],
      AutoRemove: false,
    },
  })
}

export type ShellReceipt = {
  ts: string
  command: string
  command_sha256: string
  exit_code: number | null
  timed_out: boolean
  duration_ms: number
  stdout_sha256: string
  stderr_sha256: string
  stdout_bytes: number
  stderr_bytes: number
  stdout_head: string
  stderr_head: string
  prev: string
  receipt_sha256: string
}

/** Pure: build a receipt chained to `prev`. */
export function makeReceipt(
  r: Omit<
    ShellReceipt,
    | 'receipt_sha256'
    | 'prev'
    | 'command_sha256'
    | 'stdout_sha256'
    | 'stderr_sha256'
    | 'stdout_bytes'
    | 'stderr_bytes'
    | 'stdout_head'
    | 'stderr_head'
  > & {
    stdout: string
    stderr: string
  },
  prev: string
): ShellReceipt {
  const base = {
    ts: r.ts,
    command: r.command,
    command_sha256: sha256(r.command),
    exit_code: r.exit_code,
    timed_out: r.timed_out,
    duration_ms: r.duration_ms,
    stdout_sha256: sha256(r.stdout),
    stderr_sha256: sha256(r.stderr),
    stdout_bytes: Buffer.byteLength(r.stdout),
    stderr_bytes: Buffer.byteLength(r.stderr),
    stdout_head: r.stdout.slice(0, 2000),
    stderr_head: r.stderr.slice(0, 1000),
    prev,
  }
  return { ...base, receipt_sha256: sha256(JSON.stringify(base)) }
}

/** Pure: check a receipt log; returns the index of the first bad line, or -1 when the chain is intact. */
export function verifyReceipts(lines: string[]): number {
  let prev = RECEIPT_GENESIS
  for (const [i, line] of lines.entries()) {
    try {
      const { receipt_sha256: got, ...base } = JSON.parse(line) as ShellReceipt
      if (base.prev !== prev || sha256(JSON.stringify(base)) !== got) return i
      prev = got
    } catch {
      return i
    }
  }
  return -1
}

const chainTails = new Map<string, Promise<string>>()
async function lastReceipt(file: string): Promise<string> {
  try {
    const text = await readFile(file, 'utf8')
    const lines = text.trim().split('\n').filter(Boolean)
    if (!lines.length) return RECEIPT_GENESIS
    return (JSON.parse(lines[lines.length - 1]) as ShellReceipt).receipt_sha256
  } catch {
    return RECEIPT_GENESIS
  }
}

/** Append a receipt (serialized, so concurrent calls keep the chain). */
export async function appendReceipt(
  r: Parameters<typeof makeReceipt>[0],
  dir = receiptDir()
): Promise<ShellReceipt> {
  const file = path.join(dir, 'receipts.jsonl')
  const before = chainTails.get(file)
  const run = (async () => {
    await mkdir(dir, { recursive: true })
    const prev = before ? await before.catch(() => lastReceipt(file)) : await lastReceipt(file)
    const receipt = makeReceipt(r, prev)
    await appendFile(file, JSON.stringify(receipt) + '\n', { mode: 0o600 })
    return receipt
  })()
  chainTails.set(
    file,
    run.then((x) => x.receipt_sha256)
  )
  return run
}

export type RunShellOptions = {
  docker: SandboxDocker | null
  image?: string
  timeoutMs?: number
  signal?: AbortSignal
  receiptsDir?: string
  now?: () => Date
}

export async function runShell(command: string, opts: RunShellOptions): Promise<ToolResult> {
  const cmd = String(command ?? '')
  if (!cmd.trim())
    return {
      ok: false,
      content: 'Error: run_shell needs a non-empty "command".',
      summary: 'no command',
    }
  if (cmd.length > MAX_COMMAND_CHARS) {
    return {
      ok: false,
      content: `Error: command longer than ${MAX_COMMAND_CHARS} characters.`,
      summary: 'command too long',
    }
  }
  const docker = opts.docker
  if (!docker) {
    return {
      ok: false,
      content:
        'Error: the shell sandbox is unavailable (no Docker). Tell the user the command was not run.',
      summary: 'sandbox unavailable',
    }
  }
  const image = opts.image || DEFAULT_SHELL_IMAGE
  try {
    await docker.getImage(image).inspect()
  } catch {
    return {
      ok: false,
      content: `Error: the shell sandbox image ${image} is not on this server (it is never downloaded by this tool). Tell the user the command was not run.`,
      summary: 'sandbox image missing',
    }
  }
  const timeoutMs = opts.timeoutMs ?? SHELL_TIMEOUT_MS
  const started = Date.now()
  let container: SandboxContainer | null = null
  let exitCode: number | null = null
  let timedOut = false
  let stdout = ''
  let stderr = ''
  try {
    container = await docker.createContainer(shellContainerConfig(cmd, image))
    await container.start()
    let timer: NodeJS.Timeout | undefined
    let onAbort: (() => void) | undefined
    const stop = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs)
      onAbort = () => resolve('timeout')
      opts.signal?.addEventListener('abort', onAbort, { once: true })
    })
    const outcome = await Promise.race([container.wait(), stop])
    clearTimeout(timer)
    if (onAbort) opts.signal?.removeEventListener('abort', onAbort)
    if (outcome === 'timeout') {
      timedOut = true
      await container.kill().catch(() => undefined)
    } else {
      exitCode = outcome.StatusCode
    }
    const raw = await container.logs({ stdout: true, stderr: true, follow: false })
    ;({ stdout, stderr } = demuxDockerLogs(Buffer.isBuffer(raw) ? raw : Buffer.from(raw as any)))
  } catch (err) {
    stderr = `sandbox error: ${err instanceof Error ? err.message : err}`
  } finally {
    if (container) await container.remove({ force: true }).catch(() => undefined)
  }
  const durationMs = Date.now() - started
  let receipt: ShellReceipt | null = null
  try {
    receipt = await appendReceipt(
      {
        ts: (opts.now ?? (() => new Date()))().toISOString(),
        command: cmd,
        exit_code: exitCode,
        timed_out: timedOut,
        duration_ms: durationMs,
        stdout,
        stderr,
      },
      opts.receiptsDir
    )
  } catch {
    /* reported below */
  }
  const ok = !timedOut && exitCode === 0
  const out = truncate(stdout, MAX_STDOUT)
  const err = truncate(stderr, MAX_STDERR)
  return {
    ok,
    content: JSON.stringify({
      exit_code: exitCode,
      timed_out: timedOut,
      stdout: out,
      stderr: err,
      receipt: receipt?.receipt_sha256 ?? 'NOT RECORDED (receipt log unwritable)',
      sandbox: `throwaway container: no network, read-only root, /work ${workspaceActive() ? 'is the persistent host workspace' : 'scratch'}, 256 MB, 1 CPU, 64 processes`,
      ...(timedOut ? { note: `Killed after ${Math.round(timeoutMs / 1000)} s.` } : {}),
    }),
    summary: timedOut
      ? `timed out after ${Math.round(timeoutMs / 1000)} s`
      : `exit ${exitCode}${out.trim() ? `: ${truncate(out.trim().split('\n').slice(-1)[0], 90)}` : ''} (receipt ${receipt?.receipt_sha256.slice(0, 12) ?? 'missing'})`,
  }
}
