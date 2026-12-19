#!/usr/bin/env node
/**
 * Host-side executor for Fraymus creation. Run this on the desktop, not in nomad_admin.
 *
 *   FRAYMUS_HOST_TOKEN=<16+ chars> node install/host-creation-runner.mjs /run/fraymus-host.sock
 *
 * Mount that socket into the admin container and set FRAYMUS_HOST_SOCKET to the same path
 * and FRAYMUS_HOST_TOKEN to the same value. The runner accepts only orca, grok, codex, agy
 * and /bin/sh, and it spawns them in this process's environment.
 */
import { timingSafeEqual } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, lstat, mkdtemp, open, readdir, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { spawn } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'

const socketPath = process.argv[2]
const token = process.env.FRAYMUS_HOST_TOKEN ?? ''
if (!socketPath || token.length < 16) {
  console.error('usage: FRAYMUS_HOST_TOKEN=<16+ chars> node install/host-creation-runner.mjs <socket-path>')
  process.exit(2)
}

const ALLOWED = new Set(['orca', 'grok', 'codex', 'agy', '/bin/sh'])
const ENV_KEYS = ['DISPLAY', 'BROWSER', 'KWNT_COMPUTER_MODE', 'CODEX_HOME', 'HOME', 'LANG', 'TERM']
const REQUEST_LIMIT = 60_000_000
const MEDIA_EXT = {
  png: { ext: 'png', kind: 'image' },
  jpg: { ext: 'jpg', kind: 'image' },
  jpeg: { ext: 'jpg', kind: 'image' },
  webp: { ext: 'webp', kind: 'image' },
  mp4: { ext: 'mp4', kind: 'video' },
}
const MEDIA_PATH = /(?:^|["'(\s])((?:\/|[A-Za-z]:[\\/])[^\s"'`)<>]+?\.(?:png|jpe?g|webp|mp4))/gi
const MEDIA_FILE = /\.(?:png|jpe?g|webp|mp4)$/i

function reply(socket, payload) {
  if (!socket.writableEnded) socket.end(`${JSON.stringify(payload)}\n`)
}

function sameToken(given) {
  if (typeof given !== 'string') return false
  const a = Buffer.from(given)
  const b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b)
}

function hasNul(value) {
  return typeof value === 'string' && value.includes('\0')
}

const CHILD_SECRET_KEYS = [
  'FRAYMUS_HOST_TOKEN',
  'FRAYMUS_MIRROR_ADMIN_TOKEN',
  'APP_KEY',
  'DB_PASSWORD',
  'CREATOR_PACKS_APP_KEY',
]

function childEnv(incoming) {
  const env = { ...process.env }
  for (const key of CHILD_SECRET_KEYS) delete env[key]
  const source = incoming && typeof incoming === 'object' && !Array.isArray(incoming) ? incoming : {}
  for (const key of ENV_KEYS) {
    if (typeof source[key] !== 'string' || hasNul(source[key])) continue
    env[key] = source[key]
  }
  return env
}

function rewriteArg(arg, from, to) {
  if (!from || !to) return arg
  if (arg === from) return to
  if (arg.startsWith(`${from}/`)) return `${to}${arg.slice(from.length)}`
  return arg
}

function codexGeneratedImages(env) {
  const home = (env.CODEX_HOME ?? '').trim() || join(homedir(), '.codex')
  return join(home, 'generated_images')
}

function absoluteMediaPath(value) {
  const trimmed = String(value ?? '').trim()
  if (!trimmed || trimmed.includes('\n') || trimmed.includes('\0')) return null
  if (!(trimmed.startsWith('/') || /^[A-Za-z]:[\\/]/.test(trimmed))) return null
  if (!MEDIA_FILE.test(trimmed)) return null
  return trimmed
}

function mediaRefsFromText(text) {
  const found = new Set()
  for (const match of String(text ?? '').matchAll(MEDIA_PATH)) found.add(match[1])
  for (const document of [text, ...String(text ?? '').split(/\r?\n/)]) {
    const trimmed = String(document ?? '').trim()
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) continue
    try {
      const walk = (value, depth = 0) => {
        if (depth > 8) return
        if (typeof value === 'string') {
          const whole = absoluteMediaPath(value)
          if (whole) found.add(whole)
          else for (const match of value.matchAll(MEDIA_PATH)) found.add(match[1])
        } else if (Array.isArray(value)) for (const item of value) walk(item, depth + 1)
        else if (value && typeof value === 'object') for (const item of Object.values(value)) walk(item, depth + 1)
      }
      walk(JSON.parse(trimmed))
    } catch {
      /* not a JSON document */
    }
  }
  return [...found]
}

async function listFiles(dir) {
  const out = []
  let entries = []
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const file = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await listFiles(file)))
    else out.push(file)
  }
  return out
}

async function snapshotDir(dir) {
  const seen = new Map()
  for (const file of await listFiles(dir)) {
    try {
      const info = await lstat(file)
      if (info.isFile()) seen.set(resolve(file), info.mtimeMs)
    } catch {
      /* skip */
    }
  }
  return seen
}

async function readMediaFile(file, roots, startedAt, before) {
  const spec = MEDIA_EXT[file.split('.').pop()?.toLowerCase() ?? '']
  if (!spec || !isAbsolute(file)) return null
  const resolved = resolve(file)
  if (resolved.endsWith(`${sep}source.png`) || resolved.endsWith(`${sep}prompt.txt`) || resolved.endsWith(`${sep}.turn-start`)) return null
  let parentReal
  try {
    parentReal = await realpath(dirname(resolved))
  } catch {
    return null
  }
  const allowed = []
  for (const root of roots) {
    try {
      allowed.push(await realpath(root))
    } catch {
      /* root is not there */
    }
  }
  if (!allowed.some((root) => parentReal === root || parentReal.startsWith(`${root}${sep}`))) return null
  let handle
  try {
    handle = await open(resolved, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
  } catch {
    return null
  }
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size === 0 || info.size > 40_000_000) return null
    if (info.mtimeMs < startedAt) return null
    const previous = before.get(resolved)
    if (previous !== undefined && info.mtimeMs <= previous) return null
    return { ext: spec.ext, kind: spec.kind, data: (await handle.readFile()).toString('base64'), mtime: info.mtimeMs }
  } finally {
    await handle.close()
  }
}

async function publishTurnMedia(stage, kind, startedAt, before, refs, env) {
  const found = []
  for (const file of await listFiles(stage)) {
    const read = await readMediaFile(file, [stage], startedAt, before)
    if (read && read.kind === kind) found.push(read)
  }
  if (!found.length) {
    const roots = [stage, tmpdir(), codexGeneratedImages(env)].filter(Boolean)
    const seen = new Set()
    for (const file of refs) {
      if (!file || seen.has(file)) continue
      seen.add(file)
      const read = await readMediaFile(file, roots, startedAt, before)
      if (read && read.kind === kind) found.push(read)
    }
  }
  found.sort((a, b) => b.mtime - a.mtime)
  const pick = found[0]
  return pick ? { ext: pick.ext, data: pick.data } : null
}

try {
  const existing = await lstat(socketPath)
  if (!existing.isSocket()) {
    console.error('refusing to replace a path that is not a socket')
    process.exit(2)
  }
  await unlink(socketPath)
} catch (error) {
  if (!error || error.code !== 'ENOENT') throw error
}

const server = createServer((socket) => {
  socket.setEncoding('utf8')
  socket.closedByPeer = false
  socket.on('error', () => {
    /* EPIPE or ECONNRESET stays on this connection */
  })
  socket.on('close', () => {
    socket.closedByPeer = true
  })
  let buf = ''
  let started = false
  socket.on('data', (chunk) => {
    if (started) return
    buf += chunk
    if (buf.length > REQUEST_LIMIT) {
      started = true
      reply(socket, { code: null, stdout: '', stderr: 'request too large' })
      return
    }
    const nl = buf.indexOf('\n')
    if (nl === -1) return
    started = true
    void handleRequest(socket, buf.slice(0, nl)).catch((error) => {
      reply(socket, { code: null, stdout: '', stderr: error instanceof Error ? error.message : String(error) })
    })
  })
})

async function handleRequest(socket, line) {
  let request
  try {
    request = JSON.parse(line)
  } catch {
    reply(socket, { code: null, stdout: '', stderr: 'invalid request' })
    return
  }
  if (!request || typeof request !== 'object' || Array.isArray(request) || typeof request.token !== 'string') {
    reply(socket, { code: null, stdout: '', stderr: 'invalid request' })
    return
  }
  if (!sameToken(request.token)) {
    reply(socket, { code: null, stdout: '', stderr: 'host runner rejected the token' })
    return
  }
  const command = String(request.command ?? '')
  if (!ALLOWED.has(command)) {
    reply(socket, { code: null, stdout: '', stderr: 'command is not allowed' })
    return
  }
  const args = Array.isArray(request.args) ? request.args.map((arg) => String(arg)) : []
  if (args.some(hasNul) || hasNul(command) || hasNul(request.cwd) || hasNul(request.stdin)) {
    reply(socket, { code: null, stdout: '', stderr: 'request contains a NUL byte' })
    return
  }
  const env = childEnv(request.env)
  let cwd = typeof request.cwd === 'string' && request.cwd.startsWith('/') && !hasNul(request.cwd) ? request.cwd : undefined
  let stage = null
  const media = request.media && typeof request.media === 'object' && !Array.isArray(request.media) ? request.media : null
  const before = media ? await snapshotDir(codexGeneratedImages(env)) : new Map()
  let startedAt = Date.now()
  if (media) {
    stage = await mkdtemp(join(tmpdir(), 'fraymus-host-'))
    const marker = join(stage, '.turn-start')
    await writeFile(marker, '')
    startedAt = (await lstat(marker)).mtimeMs
    const clientCwd = cwd
    cwd = stage
    for (let i = 0; i < args.length; i++) args[i] = rewriteArg(args[i], clientCwd, stage)
    if (typeof media.sourceBase64 === 'string' && media.sourceBase64) {
      await writeFile(join(stage, 'source.png'), Buffer.from(media.sourceBase64, 'base64'), { flag: 'wx' })
    }
    if (typeof media.prompt === 'string' && media.prompt) {
      await writeFile(join(stage, 'prompt.txt'), media.prompt, 'utf8')
    }
  }
  if (socket.closedByPeer || socket.destroyed) {
    if (stage) await rm(stage, { recursive: true, force: true }).catch(() => {})
    return
  }
  let child
  try {
    child = spawn(command, args, {
      cwd,
      env,
      shell: false,
      detached: true,
      stdio: [request.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    })
  } catch (error) {
    if (stage) await rm(stage, { recursive: true, force: true }).catch(() => {})
    reply(socket, { code: null, stdout: '', stderr: error instanceof Error ? error.message : String(error) })
    return
  }
  const childPid = child.pid
  if (request.stdin && child.stdin) {
    child.stdin.on('error', () => {})
    child.stdin.end(String(request.stdin))
  }
  let stdout = ''
  let stderr = ''
  let carryOut = ''
  let carryErr = ''
  const refs = new Set()
  const cap = (current, piece, max) => {
    const next = current + piece
    return next.length <= max ? next : next.slice(0, max)
  }
  const notePaths = (carry, piece) => {
    const window = carry + piece
    for (const file of mediaRefsFromText(window)) refs.add(file)
    return window.slice(-400)
  }
  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  child.stdout?.on('data', (piece) => {
    carryOut = notePaths(carryOut, piece)
    stdout = cap(stdout, piece, 2_000_000)
  })
  child.stderr?.on('data', (piece) => {
    carryErr = notePaths(carryErr, piece)
    stderr = cap(stderr, piece, 64_000)
  })
  let finished = false
  let cancelled = false
  let killTimer
  const stopGroup = (signal) => {
    if (!childPid) return
    try {
      process.kill(-childPid, signal)
    } catch {
      try {
        child.kill(signal)
      } catch {
        /* already exited */
      }
    }
  }
  const onClose = () => {
    cancelled = true
    if (finished) {
      stopGroup('SIGKILL')
      return
    }
    stopGroup('SIGTERM')
    killTimer = setTimeout(() => stopGroup('SIGKILL'), 1000)
    killTimer.unref?.()
  }
  socket.on('close', onClose)
  if (socket.closedByPeer || socket.destroyed) onClose()
  child.on('error', (error) => {
    finished = true
    if (killTimer) clearTimeout(killTimer)
    if (cancelled) stopGroup('SIGKILL')
    if (stage) void rm(stage, { recursive: true, force: true })
    socket.off('close', onClose)
    reply(socket, { code: null, stdout, stderr: error.message })
  })
  child.on('close', (code) => {
    finished = true
    if (cancelled) stopGroup('SIGKILL')
    if (killTimer) clearTimeout(killTimer)
    void (async () => {
      let published = null
      try {
        if (stage && media && (media.kind === 'image' || media.kind === 'video')) {
          published = await publishTurnMedia(stage, media.kind, startedAt, before, [...refs], env)
        }
      } catch {
        published = null
      }
      if (stage) await rm(stage, { recursive: true, force: true }).catch(() => {})
      socket.off('close', onClose)
      reply(socket, { code, stdout, stderr, ...(published ? { media: published } : {}) })
    })()
  })
}

server.listen(socketPath, () => {
  chmod(socketPath, 0o600).catch(() => {})
})
