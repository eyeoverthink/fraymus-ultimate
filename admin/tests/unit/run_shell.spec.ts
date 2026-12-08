/**
 * Fraymus Ultimate (stage 4): run_shell in a locked-down throwaway container, with sha256 receipts.
 * Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  RECEIPT_GENESIS,
  appendReceipt,
  runShell,
  sha256,
  shellContainerConfig,
  verifyReceipts,
} from '../../app/utils/agent_tools/run_shell.js'

const frame = (type: number, s: string) => {
  const p = Buffer.from(s)
  const h = Buffer.alloc(8)
  h[0] = type
  h.writeUInt32BE(p.length, 4)
  return Buffer.concat([h, p])
}

function fakeDocker(o: { exit?: number; hang?: boolean; noImage?: boolean } = {}) {
  const log: string[] = []
  let cfg: any
  const docker: any = {
    getImage: () => ({
      inspect: async () => (o.noImage ? Promise.reject(new Error('no such image')) : {}),
    }),
    pull: async () => {
      log.push('pull')
      throw new Error('must not pull')
    },
    modem: { followProgress: () => {} },
    createContainer: async (c: any) => {
      cfg = c
      log.push('create')
      return {
        id: 'x',
        start: async () => log.push('start'),
        wait: () => (o.hang ? new Promise(() => {}) : Promise.resolve({ StatusCode: o.exit ?? 0 })),
        kill: async () => log.push('kill'),
        remove: async () => log.push('remove'),
        logs: async () => Buffer.concat([frame(1, 'hello\n'), frame(2, 'warn\n')]),
      }
    },
  }
  return { docker, log, cfg: () => cfg }
}

async function withDir(fn: (d: string) => Promise<void>) {
  const d = await mkdtemp(join(tmpdir(), 'shell-'))
  try {
    await fn(d)
  } finally {
    await rm(d, { recursive: true, force: true })
  }
}

test('container config: no network, read-only root, caps dropped, nobody, cpu/mem/pids/file caps', () => {
  const c = shellContainerConfig('ls')
  assert.deepEqual(c.Cmd, ['/bin/sh', '-c', 'ls'])
  assert.equal(c.NetworkDisabled, true)
  assert.equal(c.HostConfig.NetworkMode, 'none')
  assert.equal(c.HostConfig.ReadonlyRootfs, true)
  assert.deepEqual(c.HostConfig.CapDrop, ['ALL'])
  assert.equal(c.User, '65534:65534')
  assert.equal(c.HostConfig.Memory, 256 * 1024 * 1024)
  assert.equal(c.HostConfig.PidsLimit, 64)
  assert.equal(c.HostConfig.NanoCpus, 1e9)
  assert.ok(c.HostConfig.Tmpfs['/work'])
  assert.ok(c.HostConfig.SecurityOpt.includes('no-new-privileges'))
  assert.equal(c.HostConfig.Binds, undefined) // no host folders
  assert.equal(c.HostConfig.Privileged, undefined)
})

test('runs, returns output and a receipt, removes the container', async () => {
  await withDir(async (dir) => {
    const f = fakeDocker()
    const r = await runShell('echo hello', { docker: f.docker, receiptsDir: dir })
    assert.equal(r.ok, true)
    const body = JSON.parse(r.content)
    assert.equal(body.stdout, 'hello\n')
    assert.equal(body.stderr, 'warn\n')
    assert.match(body.receipt, /^[a-f0-9]{64}$/)
    assert.deepEqual(f.log, ['create', 'start', 'remove'])
    const line = JSON.parse((await readFile(join(dir, 'receipts.jsonl'), 'utf8')).trim())
    assert.equal(line.command_sha256, sha256('echo hello'))
    assert.equal(line.stdout_sha256, sha256('hello\n'))
    assert.equal(line.prev, RECEIPT_GENESIS)
  })
})

test('timeout kills the container and is still receipted', async () => {
  await withDir(async (dir) => {
    const f = fakeDocker({ hang: true })
    const r = await runShell('sleep 99', { docker: f.docker, receiptsDir: dir, timeoutMs: 30 })
    assert.equal(r.ok, false)
    assert.equal(JSON.parse(r.content).timed_out, true)
    assert.ok(f.log.includes('kill') && f.log.includes('remove'))
    assert.equal(JSON.parse(await readFile(join(dir, 'receipts.jsonl'), 'utf8')).timed_out, true)
  })
})

test('no Docker, no image, empty command: refused without running (and never pulls)', async () => {
  assert.equal((await runShell('ls', { docker: null })).ok, false)
  const f = fakeDocker({ noImage: true })
  const r = await runShell('ls', { docker: f.docker })
  assert.match(r.content, /never downloaded/)
  assert.ok(!f.log.includes('pull') && !f.log.includes('create'))
  assert.equal((await runShell('  ', { docker: f.docker })).ok, false)
})

test('receipts chain: each links to the previous; an edited line is detected', async () => {
  await withDir(async (dir) => {
    const base = { exit_code: 0, timed_out: false, duration_ms: 1, stdout: 'o', stderr: '' }
    const a = await appendReceipt({ ...base, ts: 't1', command: 'a' }, dir)
    const b = await appendReceipt({ ...base, ts: 't2', command: 'b' }, dir)
    assert.equal(b.prev, a.receipt_sha256)
    const file = join(dir, 'receipts.jsonl')
    const lines = (await readFile(file, 'utf8')).trim().split('\n')
    assert.equal(verifyReceipts(lines), -1)
    await writeFile(file, [lines[0].replace('"command":"a"', '"command":"x"'), lines[1]].join('\n'))
    assert.equal(verifyReceipts((await readFile(file, 'utf8')).split('\n')), 0)
    assert.equal(verifyReceipts([lines[1]]), 0) // a removed first entry breaks the chain
  })
})
