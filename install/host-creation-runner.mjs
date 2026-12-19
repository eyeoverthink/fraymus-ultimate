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
import { chmod, unlink } from 'node:fs/promises'
import { createServer } from 'node:net'
import { spawn } from 'node:child_process'

const socketPath = process.argv[2]
const token = process.env.FRAYMUS_HOST_TOKEN ?? ''
if (!socketPath || token.length < 16) {
  console.error('usage: FRAYMUS_HOST_TOKEN=<16+ chars> node install/host-creation-runner.mjs <socket-path>')
  process.exit(2)
}

const ALLOWED = new Set(['orca', 'grok', 'codex', 'agy', '/bin/sh'])
const ENV_KEYS = ['DISPLAY', 'BROWSER', 'KWNT_COMPUTER_MODE', 'CODEX_HOME', 'HOME', 'LANG', 'TERM']

function reply(socket, payload) {
  if (!socket.writableEnded) socket.end(`${JSON.stringify(payload)}\n`)
}

function sameToken(given) {
  const a = Buffer.from(String(given ?? ''))
  const b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b)
}

await unlink(socketPath).catch(() => {})

const server = createServer((socket) => {
  let buf = ''
  let started = false
  socket.on('data', (chunk) => {
    if (started) return
    buf += chunk.toString('utf8')
    const nl = buf.indexOf('\n')
    if (nl === -1) {
      if (buf.length > 1_000_000) reply(socket, { code: null, stdout: '', stderr: 'request too large' })
      return
    }
    started = true
    let request
    try {
      request = JSON.parse(buf.slice(0, nl))
    } catch {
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
    const env = { ...process.env }
    const incoming = request.env && typeof request.env === 'object' ? request.env : {}
    for (const key of ENV_KEYS) {
      if (typeof incoming[key] === 'string') env[key] = incoming[key]
    }
    const child = spawn(command, args, {
      cwd: typeof request.cwd === 'string' && request.cwd.startsWith('/') ? request.cwd : undefined,
      env,
      shell: false,
      detached: true,
      stdio: [request.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    })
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
    const stop = (signal) => {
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
    socket.on('close', () => stop('SIGTERM'))
    child.on('error', (error) => reply(socket, { code: null, stdout, stderr: error.message }))
    child.on('close', (code) => reply(socket, { code, stdout, stderr }))
  })
})

server.listen(socketPath, () => {
  chmod(socketPath, 0o600).catch(() => {})
})
