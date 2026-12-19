/**
 * Runs a host plan on this computer. Paid credit APIs are never requested.
 * The command is spawned directly, or through the host runner when the admin process is a container.
 * The shell is not asked to interpret it, and Docker is not used.
 */
import { constants } from 'node:fs'
import { spawn } from 'node:child_process'
import { lstat, mkdtemp, open, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import type { ToolArtifact, ToolResult } from '../agent_tools/agent_loop.js'
import { mediaAsset, mediaDir, saveMedia, type MediaExt } from '../agent_media.js'

const CHILD_SECRET_KEYS = [
  'FRAYMUS_HOST_TOKEN',
  'FRAYMUS_MIRROR_ADMIN_TOKEN',
  'APP_KEY',
  'DB_PASSWORD',
  'CREATOR_PACKS_APP_KEY',
]

function childEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...extra }
  for (const key of CHILD_SECRET_KEYS) delete env[key]
  return env
}
import { hostSpawnMode } from './path.js'
import { planHostCall, type HostPlan } from './plan.js'

export type HostMediaStage = {
  kind: 'image' | 'video'
  sourceBase64?: string
  prompt?: string
}

export type HostSpawnResult = {
  code: number | null
  stdout: string
  stderr: string
  media?: { ext: MediaExt; data: string }
}

export type HostSpawn = (
  command: string,
  args: string[],
  opts: {
    cwd?: string
    env?: Record<string, string>
    signal?: AbortSignal
    stdin?: string
    media?: HostMediaStage
  }
) => Promise<HostSpawnResult>

export type HostFetch = (url: string, body: unknown, signal?: AbortSignal) => Promise<{ status: number; text: string }>

export type HostRuntime = {
  spawn?: HostSpawn
  fetch?: HostFetch
  env?: NodeJS.ProcessEnv
  signal?: AbortSignal
  /** Base64 image bytes attached to this chat message, in order. upload:1 is index 0. */
  uploads?: string[]
}

const CAPTURE_LIMIT = 2_000_000
const MODEL_LOG_LIMIT = 1_500

export function codexGeneratedImages(env: NodeJS.ProcessEnv = process.env): string {
  const home = (env.CODEX_HOME ?? '').trim() || join(homedir(), '.codex')
  return join(home, 'generated_images')
}

function abortError(): Error {
  const error = new Error('cancelled')
  error.name = 'AbortError'
  return error
}

function timeoutMs(env: NodeJS.ProcessEnv | undefined): number {
  const raw = Number((env?.FRAYMUS_HOST_TIMEOUT_MS ?? process.env.FRAYMUS_HOST_TIMEOUT_MS ?? '').trim())
  return Number.isFinite(raw) && raw > 0 ? raw : 180_000
}

function head(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n… truncated`
}

export function defaultHostSpawn(
  command: string,
  args: string[],
  opts: { cwd?: string; env?: Record<string, string>; signal?: AbortSignal; stdin?: string }
): Promise<HostSpawnResult> {
  if (opts.signal?.aborted) return Promise.reject(abortError())
  if (command === 'docker' || args[0] === 'docker') {
    return Promise.reject(new Error('creation does not run in Docker'))
  }
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd: opts.cwd,
      env: childEnv(opts.env),
      shell: false,
      detached: true,
      stdio: [opts.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    })
    if (opts.stdin && child.stdin) {
      child.stdin.on('error', () => {
        /* EPIPE when the child exits before reading; the exit status reports the turn */
      })
      child.stdin.end(opts.stdin)
    }
    let stdout = ''
    let stderr = ''
    let carry = ''
    const refs = new Set<string>()
    const keepHead = (current: string, chunk: string, max: number) => {
      if (current.length >= max) return current
      return (current + chunk).slice(0, max)
    }
    const notePaths = (chunk: string) => {
      const window = carry + chunk
      for (const file of mediaRefsFromText(window)) refs.add(file)
      carry = window.slice(-400)
    }
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => {
      notePaths(chunk)
      stdout = keepHead(stdout, chunk, CAPTURE_LIMIT)
    })
    child.stderr?.on('data', (chunk) => {
      notePaths(chunk)
      stderr = keepHead(stderr, chunk, CAPTURE_LIMIT)
    })
    let timer: NodeJS.Timeout | undefined
    let timedOut = false
    let killed = false
    const stop = (signal: NodeJS.Signals) => {
      if (!child.pid) return
      try {
        process.kill(-child.pid, signal)
      } catch {
        try {
          child.kill(signal)
        } catch {
          /* already exited */
        }
      }
    }
    const onAbort = () => {
      if (killed) return
      killed = true
      stop('SIGTERM')
      setTimeout(() => stop('SIGKILL'), 1000).unref()
    }
    timer = setTimeout(() => {
      timedOut = true
      onAbort()
    }, timeoutMs(opts.env))
    timer.unref?.()
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    child.on('error', (error) => {
      if (timer) clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      reject(error)
    })
    child.on('close', (code) => {
      if (timer) clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      const missing = [...refs].filter((file) => !stdout.includes(file) && !stderr.includes(file))
      if (missing.length) stdout = `${stdout}\n${missing.join('\n')}`
      if (opts.signal?.aborted) reject(abortError())
      else if (timedOut) reject(new Error('host command timed out'))
      else resolvePromise({ code, stdout, stderr })
    })
  })
}

function spawnOnHostSocket(
  socketPath: string,
  env: NodeJS.ProcessEnv,
  command: string,
  args: string[],
  opts: {
    cwd?: string
    env?: Record<string, string>
    signal?: AbortSignal
    stdin?: string
    media?: HostMediaStage
  }
): Promise<HostSpawnResult> {
  if (opts.signal?.aborted) return Promise.reject(abortError())
  return new Promise((resolvePromise, reject) => {
    const socket = connect(socketPath)
    socket.setEncoding('utf8')
    let buf = ''
    let settled = false
    const timer = setTimeout(() => {
      socket.destroy()
      finish(() => reject(new Error('host runner timed out')))
    }, timeoutMs(env))
    const onAbort = () => {
      socket.destroy()
      finish(() => reject(abortError()))
    }
    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      fn()
    }
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    socket.on('connect', () => {
      socket.write(
        `${JSON.stringify({
          token: env.FRAYMUS_HOST_TOKEN ?? '',
          command,
          args,
          cwd: opts.cwd,
          env: opts.env ?? {},
          stdin: opts.stdin,
          media: opts.media,
        })}\n`
      )
    })
    socket.on('data', (chunk) => {
      buf += chunk
    })
    socket.on('error', (error) => finish(() => reject(error)))
    socket.on('end', () => {
      try {
        const parsed = JSON.parse(buf) as {
          code?: number | null
          stdout?: string
          stderr?: string
          media?: { ext?: string; data?: string }
        }
        const ext = parsed.media?.ext
        const data = parsed.media?.data
        const media =
          data && (ext === 'png' || ext === 'jpg' || ext === 'webp' || ext === 'mp4')
            ? { ext: ext as MediaExt, data }
            : undefined
        finish(() =>
          resolvePromise({
            code: parsed.code ?? null,
            stdout: String(parsed.stdout ?? ''),
            stderr: String(parsed.stderr ?? ''),
            ...(media ? { media } : {}),
          })
        )
      } catch (error) {
        finish(() => reject(error instanceof Error ? error : new Error(String(error))))
      }
    })
  })
}

function spawnFor(env: NodeJS.ProcessEnv): HostSpawn {
  const mode = hostSpawnMode(env)
  if (mode === 'socket') {
    const socketPath = (env.FRAYMUS_HOST_SOCKET ?? '').trim()
    return (command, args, opts) => spawnOnHostSocket(socketPath, env, command, args, opts)
  }
  if (mode === 'wrapper') {
    const runner = (env.FRAYMUS_HOST_RUNNER ?? '').trim()
    return (command, args, opts) => defaultHostSpawn(runner, [command, ...args], opts)
  }
  return defaultHostSpawn
}

export async function defaultHostFetch(
  url: string,
  body: unknown,
  signal?: AbortSignal
): Promise<{ status: number; text: string }> {
  const timeout = AbortSignal.timeout(timeoutMs(undefined))
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: combined,
    })
    return { status: response.status, text: await response.text() }
  } catch (error) {
    if (signal?.aborted) throw abortError()
    if (timeout.aborted) throw new Error('Kwant request timed out')
    throw error
  }
}

const MEDIA_EXT: Record<string, { ext: MediaExt; kind: 'image' | 'video' }> = {
  png: { ext: 'png', kind: 'image' },
  jpg: { ext: 'jpg', kind: 'image' },
  jpeg: { ext: 'jpg', kind: 'image' },
  webp: { ext: 'webp', kind: 'image' },
  mp4: { ext: 'mp4', kind: 'video' },
}

const MEDIA_PATH = /(?:^|["'(\s])((?:\/|[A-Za-z]:[\\/])[^\s"'`)<>]+?\.(?:png|jpe?g|webp|mp4))/gi
const MEDIA_FILE = /\.(?:png|jpe?g|webp|mp4)$/i

function absoluteMediaPath(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed || trimmed.includes('\n') || trimmed.includes('\0')) return null
  if (!(trimmed.startsWith('/') || /^[A-Za-z]:[\\/]/.test(trimmed))) return null
  if (!MEDIA_FILE.test(trimmed)) return null
  return trimmed
}

function pathsInString(value: string): string[] {
  const whole = absoluteMediaPath(value)
  if (whole) return [whole]
  return [...value.matchAll(MEDIA_PATH)].map((match) => match[1])
}

function collectStrings(value: unknown, out: string[], depth = 0): void {
  if (depth > 8) return
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, out, depth + 1)
  else if (value && typeof value === 'object') for (const item of Object.values(value)) collectStrings(item, out, depth + 1)
}

/** Paths from plain text, Markdown links, and JSON/NDJSON string values. */
export function mediaRefsFromText(text: string): string[] {
  const found = new Set<string>(pathsInString(text))
  const documents = [text, ...text.split(/\r?\n/)]
  for (const document of documents) {
    const trimmed = document.trim()
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) continue
    try {
      const strings: string[] = []
      collectStrings(JSON.parse(trimmed), strings)
      for (const value of strings) for (const path of pathsInString(value)) found.add(path)
    } catch {
      /* not a JSON document */
    }
  }
  return [...found]
}

function wantedKind(kind: HostPlan['kind']): 'image' | 'video' | null {
  if (kind === 'video') return 'video'
  if (kind === 'image' || kind === 'avatar') return 'image'
  return null
}

async function readInsideRoots(
  file: string,
  roots: string[],
  startedAt: number
): Promise<{ bytes: Buffer; spec: { ext: MediaExt; kind: 'image' | 'video' } } | null> {
  const spec = MEDIA_EXT[file.split('.').pop()?.toLowerCase() ?? '']
  if (!spec || !isAbsolute(file)) return null
  const resolved = resolve(file)
  if (resolved.endsWith(`${sep}source.png`) || resolved.endsWith(`${sep}prompt.txt`) || resolved.endsWith(`${sep}.turn-start`)) return null
  try {
    const link = await lstat(resolved)
    if (link.isSymbolicLink() || !link.isFile()) return null
    if (link.mtimeMs < startedAt) return null
  } catch {
    return null
  }
  let parentReal: string
  try {
    parentReal = await realpath(dirname(resolved))
  } catch {
    return null
  }
  const allowed: string[] = []
  for (const root of roots) {
    try {
      allowed.push(await realpath(root))
    } catch {
      /* root is not there */
    }
  }
  if (!allowed.some((root) => parentReal === root || parentReal.startsWith(`${root}${sep}`))) return null
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0)
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(resolved, flags)
  } catch {
    return null
  }
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size === 0 || info.size > 40_000_000) return null
    if (info.mtimeMs < startedAt) return null
    return { bytes: Buffer.from(await handle.readFile()), spec }
  } finally {
    await handle.close()
  }
}

async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = []
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const file = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await listFiles(file)))
    else out.push(file)
  }
  return out
}

async function publishSpawnedMedia(
  text: string,
  opts: { cwd?: string; kind: HostPlan['kind']; env?: NodeJS.ProcessEnv; startedAt: number }
): Promise<{ url: string; kind: 'image' | 'video' } | null> {
  const want = wantedKind(opts.kind)
  if (!want) return null
  const roots = [opts.cwd, tmpdir(), codexGeneratedImages(opts.env)]
    .filter((dir): dir is string => Boolean(dir))
    .map((dir) => resolve(dir))
  const candidates: string[] = []
  const seen = new Set<string>()
  const add = (file: string) => {
    if (!file || seen.has(file)) return
    seen.add(file)
    candidates.push(file)
  }
  if (opts.cwd) {
    for (const file of await listFiles(opts.cwd)) add(file)
  }
  for (const file of mediaRefsFromText(text)) add(file)
  for (const file of candidates) {
    const read = await readInsideRoots(file, roots, opts.startedAt)
    if (!read || read.spec.kind !== want) continue
    const saved = await saveMedia(new Uint8Array(read.bytes), read.spec.ext)
    return { url: saved.url, kind: read.spec.kind }
  }
  return null
}

async function publishReturnedMedia(
  media: HostSpawnResult['media']
): Promise<{ url: string; kind: 'image' | 'video' } | null> {
  if (!media?.data) return null
  const bytes = Buffer.from(media.data, 'base64')
  if (!bytes.length || bytes.length > 40_000_000) return null
  const saved = await saveMedia(new Uint8Array(bytes), media.ext)
  const kind = media.ext === 'mp4' ? 'video' : 'image'
  return { url: saved.url, kind }
}

async function prepareCall(plan: HostPlan, outputDir?: string, writePrompt = true): Promise<{
  args: string[]
  cwd?: string
  stdin?: string
}> {
  const args = [...(plan.args ?? [])]
  const prompt = plan.env?.FRAYMUS_AVATAR_PROMPT
  const cwd = outputDir ?? plan.cwd
  let stdin: string | undefined
  if (prompt && plan.command === 'codex') stdin = prompt
  if (writePrompt && prompt && plan.command === 'grok' && args.includes('--prompt-file') && cwd) {
    await writeFile(join(cwd, 'prompt.txt'), prompt, 'utf8')
  }
  const rewritten = cwd
    ? args.map((arg, index, all) => {
        if (arg === 'prompt.txt' && all[index - 1] === '--prompt-file') return join(cwd, 'prompt.txt')
        if (arg === '.' && (all[index - 1] === '--cwd' || all[index - 1] === '-C')) return cwd
        return arg
      })
    : args
  return { args: rewritten, cwd, stdin }
}

async function sourceBytes(ref: string, uploads?: string[]): Promise<Buffer> {
  const upload = /^upload:(\d+)$/i.exec(ref.trim())
  let bytes: Buffer | null = null
  if (upload) {
    const encoded = uploads?.[Number(upload[1]) - 1]
    if (!encoded) throw new Error('that upload is not attached to this message')
    bytes = Buffer.from(encoded, 'base64')
  } else {
    const name = mediaAsset(ref.trim(), 'image')
    if (!name) throw new Error('source image must be upload:N or an /api/agent-media image')
    bytes = await readFile(join(mediaDir(), name))
  }
  if (!bytes?.length) throw new Error('the source image is empty')
  return bytes
}

async function materializeSource(ref: string, dir: string, uploads?: string[]): Promise<void> {
  await writeFile(join(dir, 'source.png'), await sourceBytes(ref, uploads), { flag: 'wx' })
}

function refuse(summary: string, message: string): ToolResult {
  return { ok: false, summary, content: JSON.stringify({ status: 'refused', message, confinement: 'host' }) }
}

function rpcFailure(parsed: unknown, requestId: unknown): string | null {
  if (!parsed || typeof parsed !== 'object') return 'Kwant did not return JSON-RPC'
  const body = parsed as {
    jsonrpc?: unknown
    id?: unknown
    error?: { message?: string }
    result?: { isError?: boolean; content?: unknown }
  }
  if (body.jsonrpc !== '2.0') return 'Kwant did not return JSON-RPC 2.0'
  if (body.id !== requestId) return 'Kwant returned a mismatched JSON-RPC id'
  if (body.error) return body.error.message || 'Kwant returned a JSON-RPC error'
  if (!('result' in body) || body.result === undefined) return 'Kwant returned no JSON-RPC result'
  if (body.result?.isError) return textFromContent(body.result.content) || 'Kwant reported a tool error'
  return null
}

function textFromContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((item) => (item && typeof item === 'object' && typeof (item as { text?: string }).text === 'string' ? (item as { text: string }).text : ''))
    .filter(Boolean)
    .join('\n')
}

function textFromRpc(parsed: unknown): string {
  if (!parsed || typeof parsed !== 'object') return ''
  const result = (parsed as { result?: { content?: unknown } }).result
  return textFromContent(result?.content)
}

function imageFromRpc(parsed: unknown): { bytes: Buffer; ext: MediaExt } | null {
  if (!parsed || typeof parsed !== 'object') return null
  const content = (parsed as { result?: { content?: unknown } }).result?.content
  if (!Array.isArray(content)) return null
  for (const item of content) {
    if (!item || typeof item !== 'object') continue
    const image = item as { type?: string; data?: string; mimeType?: string }
    if (image.type !== 'image' || typeof image.data !== 'string' || !image.data) continue
    const mime = (image.mimeType ?? '').toLowerCase()
    const ext: MediaExt = mime.includes('webp') ? 'webp' : mime.includes('png') ? 'png' : 'jpg'
    const bytes = Buffer.from(image.data, 'base64')
    if (bytes.length > 0 && bytes.length <= 40_000_000) return { bytes, ext }
  }
  return null
}

let injected: HostRuntime = {}

/** Tests inject a spawn and fetch. Production uses a direct host process or the host runner. */
export function setHostRuntime(next: HostRuntime | null): void {
  injected = next ?? {}
}

function mediaTurn(plan: HostPlan): boolean {
  return plan.kind === 'image' || plan.kind === 'video' || plan.kind === 'avatar'
}

function resultContent(fields: Record<string, unknown>): string {
  return JSON.stringify(fields)
}

export async function runHostPlan(plan: HostPlan, runtime: HostRuntime = {}): Promise<ToolResult> {
  runtime = { ...injected, ...runtime, env: runtime.env ?? injected.env }
  const env = runtime.env ?? process.env
  if (plan.confinement !== 'host' || plan.computerMode !== 'local') {
    return refuse('not the host path', 'Creation runs on this computer, not in a sandbox.')
  }
  if (plan.paid) {
    return refuse('paid API not called', plan.blocked || 'Paid credit APIs are opt-in and are not called.')
  }
  if (plan.blocked || plan.transport === 'none' || !plan.transport) {
    return refuse(plan.blocked || 'not sent', plan.blocked || 'The call was not sent.')
  }
  if (plan.transport === 'http' && plan.http) {
    const fetchImpl = runtime.fetch ?? defaultHostFetch
    let response: { status: number; text: string }
    try {
      response = await fetchImpl(plan.http.url, plan.http.body, runtime.signal)
    } catch (error) {
      if ((error instanceof Error && error.name === 'AbortError') || runtime.signal?.aborted) {
        return { ok: false, summary: 'cancelled', content: JSON.stringify({ status: 'cancelled', message: 'cancelled', confinement: 'host' }) }
      }
      const message = error instanceof Error ? error.message : String(error)
      return refuse('host command failed', message)
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(response.text)
    } catch {
      parsed = undefined
    }
    const requestId =
      plan.http.body && typeof plan.http.body === 'object' ? (plan.http.body as { id?: unknown }).id : 1
    const failure = rpcFailure(parsed, requestId)
    const ok = response.status >= 200 && response.status < 300 && !failure
    let media: { url: string; kind: 'image' } | null = null
    if (ok) {
      const image = imageFromRpc(parsed)
      if (image) {
        const saved = await saveMedia(new Uint8Array(image.bytes), image.ext)
        media = { url: saved.url, kind: 'image' }
      }
    }
    const diagnostic = failure || textFromRpc(parsed) || response.text
    return {
      ok,
      summary: ok ? plan.tool : failure ? plan.tool : `${plan.tool} HTTP ${response.status}`,
      content: resultContent({
        status: ok ? 'ok' : 'error',
        ...(media ? { image_url: media.url } : {}),
        confinement: 'host',
        computerMode: 'local',
        url: plan.http.url,
        httpStatus: response.status,
        body: head(diagnostic, MODEL_LOG_LIMIT),
      }),
      ...(media ? { artifact: { kind: 'image' as const, url: media.url, alt: plan.tool } satisfies ToolArtifact } : {}),
    }
  }
  if (!plan.command || !plan.args) return refuse('not sent', 'The host command was incomplete.')
  if (!['orca', 'grok', 'codex', 'agy', '/bin/sh'].includes(plan.command)) {
    return refuse('not the host path', 'Creation does not run in Docker.')
  }
  if (!runtime.spawn && hostSpawnMode(env) === 'unavailable') {
    return refuse(
      'host runner is not connected',
      'This admin process is in a container. Start install/host-creation-runner.mjs on the computer and set FRAYMUS_HOST_SOCKET. Nothing was spawned.'
    )
  }
  const spawnImpl = runtime.spawn ?? spawnFor(env)
  const socketMedia = mediaTurn(plan) && !runtime.spawn && hostSpawnMode(env) === 'socket'
  const outputDir = mediaTurn(plan) && !socketMedia ? await mkdtemp(join(tmpdir(), 'fraymus-host-')) : undefined
  let startedAt = Date.now()
  try {
    if (outputDir) {
      const marker = join(outputDir, '.turn-start')
      await writeFile(marker, '')
      startedAt = (await lstat(marker)).mtimeMs
    }
    if (outputDir && plan.sourceImage) await materializeSource(plan.sourceImage, outputDir, runtime.uploads)
    const stageCwd = socketMedia ? '/fraymus-host-turn' : outputDir
    const prepared = await prepareCall(plan, stageCwd, !socketMedia)
    const mediaStage: HostMediaStage | undefined = socketMedia
      ? {
          kind: plan.kind === 'video' ? 'video' : 'image',
          sourceBase64: plan.sourceImage ? (await sourceBytes(plan.sourceImage, runtime.uploads)).toString('base64') : undefined,
          prompt: plan.env?.FRAYMUS_AVATAR_PROMPT,
        }
      : undefined
    const result = await spawnImpl(plan.command, prepared.args, {
      cwd: prepared.cwd ?? plan.cwd,
      env: plan.env,
      signal: runtime.signal,
      stdin: prepared.stdin,
      media: mediaStage,
    })
    const ok = result.code === 0
    const captured = `${result.stdout}\n${result.stderr}`
    const media = ok && mediaTurn(plan)
      ? result.media
        ? await publishReturnedMedia(result.media)
        : socketMedia
          ? null
          : await publishSpawnedMedia(captured, { cwd: prepared.cwd, kind: plan.kind, env, startedAt })
      : null
    if (ok && mediaTurn(plan) && !media) {
      return {
        ok: false,
        summary: 'no media file',
        content: resultContent({
          status: 'no-asset',
          message: 'The host turn finished without an image or video file to publish.',
          confinement: 'host',
          computerMode: 'local',
          command: plan.command,
          leavesOn: plan.leavesOn,
          stdout: head(result.stdout, MODEL_LOG_LIMIT),
          args: prepared.args,
        }),
      }
    }
    const mediaFields = media
      ? media.kind === 'image'
        ? { image_url: media.url }
        : { video_url: media.url }
      : {}
    return {
      ok,
      summary: ok ? plan.tool : `${plan.tool} exited ${result.code}`,
      content: resultContent({
        status: ok ? 'ok' : 'error',
        ...mediaFields,
        confinement: 'host',
        computerMode: 'local',
        leavesOn: plan.leavesOn,
        exit_code: result.code,
        command: plan.command,
        stdout: head(result.stdout, MODEL_LOG_LIMIT),
        stderr: head(result.stderr, MODEL_LOG_LIMIT),
        args: prepared.args,
        rpc: plan.rpc,
      }),
      ...(media ? { artifact: { kind: media.kind, url: media.url, alt: plan.tool } satisfies ToolArtifact } : {}),
    }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return { ok: false, summary: 'cancelled', content: JSON.stringify({ status: 'cancelled', message: 'cancelled', confinement: 'host' }) }
    }
    const message = error instanceof Error ? error.message : String(error)
    return refuse('host command failed', message)
  } finally {
    if (outputDir) await rm(outputDir, { recursive: true, force: true })
  }
}

export async function runHostTool(
  name: string,
  args: Record<string, unknown>,
  runtime: HostRuntime = {}
): Promise<ToolResult> {
  const plan = planHostCall(name, args, runtime.env)
  if (!plan) {
    return refuse('unknown tool', `${name} is not a host creation tool`)
  }
  return runHostPlan(plan, runtime)
}
