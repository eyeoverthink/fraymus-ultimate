/**
 * Fraymus Ultimate (agent tools): execute_python's Docker sandbox. Plain-node suite.
 * Uses a fake Docker; the live check against real Docker is recorded in CHANGES-OUTPOST.md.
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  demuxDockerLogs,
  executePython,
  sandboxContainerConfig,
  type SandboxDocker,
} from '../../app/utils/agent_tools/python_sandbox.js'

const frame = (type: number, text: string) => {
  const payload = Buffer.from(text)
  const h = Buffer.alloc(8)
  h[0] = type
  h.writeUInt32BE(payload.length, 4)
  return Buffer.concat([h, payload])
}

function fakeDocker(opts: {
  exit?: number
  stdout?: string
  stderr?: string
  hang?: boolean
  imageMissing?: boolean
  pullFails?: boolean
}) {
  const log: string[] = []
  let created: any
  const docker: SandboxDocker = {
    async createContainer(cfg) {
      created = cfg
      log.push('create')
      return {
        id: 'c1',
        start: async () => log.push('start'),
        wait: () =>
          opts.hang ? new Promise(() => {}) : Promise.resolve({ StatusCode: opts.exit ?? 0 }),
        kill: async () => log.push('kill'),
        remove: async () => log.push('remove'),
        logs: async () => Buffer.concat([frame(1, opts.stdout ?? ''), frame(2, opts.stderr ?? '')]),
      }
    },
    getImage: () => ({
      inspect: async () => (opts.imageMissing ? Promise.reject(new Error('no such image')) : {}),
    }),
    pull: async () => {
      log.push('pull')
      return {} as any
    },
    modem: { followProgress: (_s, done) => done(opts.pullFails ? new Error('offline') : null) },
  }
  return { docker, log, cfg: () => created }
}

test('the container is locked down: no network, read-only root, limits, nobody, no capabilities', () => {
  const c = sandboxContainerConfig('print(1)')
  assert.equal(c.Image, 'python:3-slim')
  assert.deepEqual(c.Cmd, ['python3', '-I', '-u', '-c', 'print(1)'])
  assert.equal(c.NetworkDisabled, true)
  assert.equal(c.HostConfig.NetworkMode, 'none')
  assert.equal(c.HostConfig.ReadonlyRootfs, true)
  assert.equal(c.HostConfig.Memory, 256 * 1024 * 1024)
  assert.equal(c.HostConfig.NanoCpus, 1e9)
  assert.equal(c.HostConfig.PidsLimit, 64)
  assert.deepEqual(c.HostConfig.CapDrop, ['ALL'])
  assert.deepEqual(c.HostConfig.SecurityOpt, ['no-new-privileges'])
  assert.match(c.HostConfig.Tmpfs['/work'], /size=64m/)
  assert.equal(c.User, '65534:65534')
  assert.equal(c.HostConfig.Binds, undefined, 'no host folders are mounted')
})

test('runs code and returns stdout, stderr and the exit code; the container is removed', async () => {
  const f = fakeDocker({ stdout: '12586269025\n', stderr: '' })
  const r = await executePython('print(12586269025)', { docker: f.docker })
  assert.equal(r.ok, true)
  const body = JSON.parse(r.content)
  assert.equal(body.exit_code, 0)
  assert.equal(body.stdout, '12586269025\n')
  assert.equal(r.summary, 'exit 0: 12586269025')
  assert.deepEqual(f.log, ['create', 'start', 'remove'])
})

test('a failing script reports its traceback and exit code', async () => {
  const f = fakeDocker({ exit: 1, stderr: 'Traceback...\nZeroDivisionError: division by zero\n' })
  const r = await executePython('1/0', { docker: f.docker })
  assert.equal(r.ok, false)
  const body = JSON.parse(r.content)
  assert.equal(body.exit_code, 1)
  assert.match(body.stderr, /ZeroDivisionError/)
})

test('a script that runs too long is killed at the timeout and still removed', async () => {
  const f = fakeDocker({ hang: true, stdout: 'partial' })
  const r = await executePython('while True: pass', { docker: f.docker, timeoutMs: 30 })
  assert.equal(r.ok, false)
  assert.equal(JSON.parse(r.content).timed_out, true)
  assert.deepEqual(f.log, ['create', 'start', 'kill', 'remove'])
})

test('output is truncated', async () => {
  const f = fakeDocker({ stdout: 'x'.repeat(20_000) })
  const r = await executePython('print("x"*20000)', { docker: f.docker })
  assert.ok(JSON.parse(r.content).stdout.length < 4200)
})

test('no Docker, missing image offline, empty or oversized code: clear errors, no run', async () => {
  assert.match((await executePython('print(1)', { docker: null })).summary, /no Docker/)
  const offline = fakeDocker({ imageMissing: true, pullFails: true })
  const r = await executePython('print(1)', { docker: offline.docker })
  assert.equal(r.summary, 'sandbox image missing')
  assert.deepEqual(offline.log, ['pull'])
  assert.equal((await executePython('   ', { docker: fakeDocker({}).docker })).ok, false)
  assert.equal(
    (await executePython('x'.repeat(20_001), { docker: fakeDocker({}).docker })).summary,
    'code too long'
  )
})

test('demuxDockerLogs splits stdout and stderr frames', () => {
  const buf = Buffer.concat([frame(1, 'a'), frame(2, 'err'), frame(1, 'b')])
  assert.deepEqual(demuxDockerLogs(buf), { stdout: 'ab', stderr: 'err' })
})
