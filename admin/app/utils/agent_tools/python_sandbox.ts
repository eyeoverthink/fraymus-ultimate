/**
 * Fraymus Ultimate (agent tools, stage 1): execute_python, in a throwaway Docker container.
 *
 * Each call starts a fresh python:3-slim container with no network, a read-only root, a small writable tmpfs at
 * /work, a memory/CPU/process cap, every capability dropped, running as `nobody`, and kills it after a timeout.
 * The container is always removed afterwards.
 *
 * Deliberately no "plain subprocess" fallback: the admin container holds the Docker socket, so Python run inside
 * it could take over the host. With no Docker the tool reports that it is unavailable instead.
 */
import type { ToolResult } from './agent_loop.js'
import { truncate } from './agent_loop.js'
import { applySandboxEnv, sandboxLimits } from './sandbox_env.js'

export const DEFAULT_SANDBOX_IMAGE = 'python:3-slim'
export const SANDBOX_LABEL = 'fraymus.agent-tools'
export const SANDBOX_TIMEOUT_MS = 20_000
export const MAX_CODE_CHARS = 20_000
const MAX_STDOUT = 4000
const MAX_STDERR = 2000

/** The part of a dockerode Container this uses. */
export interface SandboxContainer {
  id: string
  start(): Promise<unknown>
  wait(): Promise<{ StatusCode: number }>
  kill(): Promise<unknown>
  remove(opts?: { force?: boolean }): Promise<unknown>
  logs(opts: { stdout: boolean; stderr: boolean; follow?: false }): Promise<Buffer>
}

/** The part of dockerode this uses. */
export interface SandboxDocker {
  createContainer(opts: Record<string, any>): Promise<SandboxContainer>
  getImage(name: string): { inspect(): Promise<unknown> }
  pull(name: string): Promise<NodeJS.ReadableStream>
  modem: {
    followProgress(stream: NodeJS.ReadableStream, onFinished: (err: Error | null) => void): void
  }
}

export type PythonSandboxOptions = {
  docker: SandboxDocker | null
  image?: string
  timeoutMs?: number
  signal?: AbortSignal
}

/** The container config. Exported so tests can assert every restriction is present. */
export function sandboxContainerConfig(
  code: string,
  image = DEFAULT_SANDBOX_IMAGE
): Record<string, any> {
  return applySandboxEnv({
    Image: image,
    Cmd: ['python3', '-I', '-u', '-c', code],
    WorkingDir: '/work',
    User: '65534:65534',
    Env: ['HOME=/work', 'PYTHONDONTWRITEBYTECODE=1', 'MPLCONFIGDIR=/work'],
    Tty: false,
    AttachStdout: false,
    AttachStderr: false,
    NetworkDisabled: true,
    Labels: { [SANDBOX_LABEL]: 'python-sandbox' },
    HostConfig: {
      NetworkMode: 'none',
      Memory: 256 * 1024 * 1024,
      MemorySwap: 256 * 1024 * 1024,
      NanoCpus: 1_000_000_000,
      PidsLimit: 64,
      ReadonlyRootfs: true,
      Tmpfs: {
        '/work': 'rw,nosuid,nodev,size=64m,mode=1777',
        '/tmp': 'rw,nosuid,nodev,size=16m,mode=1777',
      },
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges'],
      AutoRemove: false,
    },
  })
}

/**
 * Split Docker's multiplexed log stream (non-TTY): each frame is an 8-byte header — stream type in byte 0
 * (1 stdout, 2 stderr), payload length as big-endian uint32 in bytes 4..7 — then the payload.
 */
export function demuxDockerLogs(buf: Buffer): { stdout: string; stderr: string } {
  const out: Buffer[] = []
  const err: Buffer[] = []
  let i = 0
  while (i + 8 <= buf.length) {
    const type = buf[i]
    const size = buf.readUInt32BE(i + 4)
    const payload = buf.subarray(i + 8, i + 8 + size)
    if (type === 2) err.push(payload)
    else out.push(payload)
    i += 8 + size
  }
  return {
    stdout: Buffer.concat(out).toString('utf8'),
    stderr: Buffer.concat(err).toString('utf8'),
  }
}

async function ensureImage(docker: SandboxDocker, image: string): Promise<void> {
  try {
    await docker.getImage(image).inspect()
    return
  } catch {
    /* not present: pull below */
  }
  const stream = await docker.pull(image)
  await new Promise<void>((resolve, reject) =>
    docker.modem.followProgress(stream, (err) => (err ? reject(err) : resolve()))
  )
}

export type PythonRun = {
  exitCode: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

export function formatPythonResult(run: PythonRun, timeoutMs: number): ToolResult {
  const stdout = truncate(run.stdout, MAX_STDOUT)
  const stderr = truncate(run.stderr, MAX_STDERR)
  const ok = !run.timedOut && run.exitCode === 0
  const content = JSON.stringify({
    exit_code: run.exitCode,
    timed_out: run.timedOut,
    stdout,
    stderr,
    ...(run.timedOut ? { note: `Killed after ${Math.round(timeoutMs / 1000)} s.` } : {}),
    ...(ok && !stdout.trim()
      ? { note: 'The code printed nothing. Use print() to show results.' }
      : {}),
  })
  const summary = run.timedOut
    ? `timed out after ${Math.round(timeoutMs / 1000)} s`
    : `exit ${run.exitCode}${stdout.trim() ? `: ${truncate(stdout.trim().split('\n').slice(-1)[0], 100)}` : ''}`
  return { ok, content, summary }
}

export async function executePython(code: string, opts: PythonSandboxOptions): Promise<ToolResult> {
  const src = String(code ?? '')
  if (!src.trim())
    return {
      ok: false,
      content: 'Error: execute_python needs non-empty "code".',
      summary: 'no code',
    }
  if (src.length > MAX_CODE_CHARS) {
    return {
      ok: false,
      content: `Error: code is longer than ${MAX_CODE_CHARS} characters.`,
      summary: 'code too long',
    }
  }
  const docker = opts.docker
  if (!docker) {
    return {
      ok: false,
      content:
        'Error: the Python sandbox is unavailable (no Docker on this server). Tell the user code could not be run.',
      summary: 'sandbox unavailable (no Docker)',
    }
  }
  const image = opts.image || DEFAULT_SANDBOX_IMAGE
  const timeoutMs = opts.timeoutMs ?? sandboxLimits().pythonTimeoutMs

  try {
    await ensureImage(docker, image)
  } catch (err) {
    return {
      ok: false,
      content: `Error: the sandbox image ${image} is not on this server and could not be downloaded (${err instanceof Error ? err.message : err}). Tell the user code could not be run.`,
      summary: 'sandbox image missing',
    }
  }

  let container: SandboxContainer | null = null
  try {
    container = await docker.createContainer(sandboxContainerConfig(src, image))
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
    let timedOut = false
    let exitCode: number | null = null
    if (outcome === 'timeout') {
      timedOut = true
      await container.kill().catch(() => undefined)
    } else {
      exitCode = outcome.StatusCode
    }
    const raw = await container.logs({ stdout: true, stderr: true, follow: false })
    const { stdout, stderr } = demuxDockerLogs(Buffer.isBuffer(raw) ? raw : Buffer.from(raw as any))
    return formatPythonResult({ exitCode, stdout, stderr, timedOut }, timeoutMs)
  } catch (err) {
    return {
      ok: false,
      content: `Error: the Python sandbox failed to run (${err instanceof Error ? err.message : err}).`,
      summary: 'sandbox error',
    }
  } finally {
    if (container) await container.remove({ force: true }).catch(() => undefined)
  }
}
