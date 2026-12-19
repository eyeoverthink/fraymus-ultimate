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
import { chmod, lstat, mkdtemp, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { spawn } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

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

function childEnv(incoming) {
  const env = { ...process.env }
  delete env.FRAYMUS_HOST_TOKEN
  delete env.FRAYMUS_MIRROR_ADMIN_TOKEN
  const source = incoming && typeof incoming === 'object' && !Array.isArray(incoming) ? incoming : {}
  for (const key of ENV_KEYS) {
    if (typeof source[key] !== 'string' || hasNul(source[key])) continue
    if (key === 'DISPLAY' && source[key] === '') continue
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

async function newestMedia(dirs, kind, startedAt) {
  const found = []
  for (const dir of dirs) {
    let names = []
    try {
      names = await readdir(dir)
    } catch {
      continue
    }
    for (const name of names) {
      if (name === 'source.png' || name === 'prompt.txt') continue
      const spec = MEDIA_EXT[name.split('.').pop()?.toLowerCase() ?? '']
      if (!spec || spec.kind !== kind) continue
      const file = join(dir, name)
      try {
        const info = await lstat(file)
        if (info.isSymbolicLink() || !info.isFile() || info.size === 0 || info.size > 40_000_000) continue
        if (info.mtimeMs + 1000 < startedAt) continue
        found.push({ file, spec, mtime: info.mtimeMs })
      } catch {
        /* skip unreadable entries */
      }
    }
  }
  found.sort((a, b) => b.mtime - a.mtime)
  const pick = found[0]
  if (!pick) return null
  const bytes = await readFile(pick.file)
  return { ext: pick.spec.ext, data: bytes.toString('base64') }
}

await unlink(socketPath).catch(() => {})

const server = createServer((socket) => {
  socket.setEncoding('utf8')
  socket.on('error', () => {
    /* EPIPE or ECONNRESET stays on this connection */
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
  const startedAt = Date.now()
  if (media) {
    stage = await mkdtemp(join(tmpdir(), 'fraymus-host-'))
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
  if (request.stdin && child.stdin) {
    child.stdin.on('error', () => {})
    child.stdin.end(String(request.stdin))
  }
  let stdout = ''
  let stderr = ''
  const cap = (current, piece, max) => {
    const next = current + piece
    return next.length <= max ? next : next.slice(0, max)
  }
  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  child.stdout?.on('data', (piece) => {
    stdout = cap(stdout, piece, 2_000_000)
  })
  child.stderr?.on('data', (piece) => {
    stderr = cap(stderr, piece, 64_000)
  })
  let finished = false
  let killTimer
  const stop = (signal) => {
    if (finished || !child.pid) return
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
  const onClose = () => {
    if (finished) return
    stop('SIGTERM')
    killTimer = setTimeout(() => stop('SIGKILL'), 1000)
    killTimer.unref?.()
  }
  socket.on('close', onClose)
  child.on('error', (error) => {
    finished = true
    if (killTimer) clearTimeout(killTimer)
    if (stage) void rm(stage, { recursive: true, force: true })
    reply(socket, { code: null, stdout, stderr: error.message })
  })
  child.on('close', (code) => {
    finished = true
    if (killTimer) clearTimeout(killTimer)
    void (async () => {
      let published = null
      try {
        if (stage && media && (media.kind === 'image' || media.kind === 'video')) {
          published = await newestMedia([stage, codexGeneratedImages(env)], media.kind, startedAt)
        }
      } catch {
        published = null
      }
      if (stage) await rm(stage, { recursive: true, force: true }).catch(() => {})
      reply(socket, { code, stdout, stderr, ...(published ? { media: published } : {}) })
    })()
  })
}

server.listen(socketPath, () => {
  chmod(socketPath, 0o600).catch(() => {})
})
