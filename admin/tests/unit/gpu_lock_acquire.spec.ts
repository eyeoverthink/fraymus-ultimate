/**
 * Fraymus Ultimate (stage 3): NOMAD takes the shared GPU lock (fraymus-video-studio's protocol) and never breaks one.
 * Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { chmod, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  OWN_HOLDERS,
  GpuLockTimeoutError,
  acquireGpuLock,
  waitForGpu,
} from '../../app/services/gpu_lock.js'

async function withDir(fn: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'gpu-acq-'))
  try {
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('acquire creates the lock (pid, holder line), release removes it', async () => {
  await withDir(async (dir) => {
    const p = join(dir, 'gpu.lock')
    const hold = await acquireGpuLock(p, { holder: 'nomad-chat', maxWaitMs: 1000, pid: 4242 })
    assert.equal(hold.held, true)
    const text = await readFile(p, 'utf8')
    const [pid, holder] = text.split('\n')
    assert.equal(pid, '4242')
    assert.match(holder, /^nomad-chat [a-z0-9]+$/)
    assert.ok(OWN_HOLDERS.has(holder))
    await hold.release()
    await assert.rejects(readFile(p, 'utf8'))
    assert.ok(!OWN_HOLDERS.has(holder))
    await hold.release() // twice is harmless
  })
})

test('contention: waits while the studio holds the lock, then takes it when released', async () => {
  await withDir(async (dir) => {
    const p = join(dir, 'gpu.lock')
    await writeFile(p, '999\nfraymus-video-studio\n')
    let t = 0
    const waits: string[] = []
    const hold = await acquireGpuLock(p, {
      holder: 'nomad-chat',
      maxWaitMs: 60_000,
      notifyEveryMs: 0,
      now: () => t,
      sleep: async (ms) => {
        t += ms
        if (t >= 3000) await rm(p, { force: true }) // the studio finishes after ~3 s
      },
      onWait: (s) => waits.push(s.holder ?? ''),
    })
    assert.equal(hold.held, true)
    assert.ok(waits.length >= 1 && waits[0] === 'fraymus-video-studio')
    assert.ok(hold.waitedMs >= 3000)
    await hold.release()
  })
})

test('contention: times out as GPU busy and leaves the other lock alone', async () => {
  await withDir(async (dir) => {
    const p = join(dir, 'gpu.lock')
    await writeFile(p, '999\nfraymus-video-studio\n')
    let t = 0
    await assert.rejects(
      acquireGpuLock(p, {
        holder: 'nomad',
        maxWaitMs: 5000,
        now: () => t,
        sleep: async (ms) => void (t += ms),
      }),
      (e: unknown) => e instanceof GpuLockTimeoutError && /fraymus-video-studio/.test(e.message)
    )
    assert.equal(await readFile(p, 'utf8'), '999\nfraymus-video-studio\n')
  })
})

test('a stale lock is reported, never broken', async () => {
  await withDir(async (dir) => {
    const p = join(dir, 'gpu.lock')
    await writeFile(p, '999\nold-job\n')
    const old = new Date(Date.now() - 3600_000)
    await utimes(p, old, old)
    await assert.rejects(
      acquireGpuLock(p, { holder: 'nomad', maxWaitMs: 0 }),
      (e: unknown) => e instanceof GpuLockTimeoutError && /does not break/.test(e.message)
    )
    assert.equal(await readFile(p, 'utf8'), '999\nold-job\n')
  })
})

test('an aborted request stops waiting', async () => {
  await withDir(async (dir) => {
    const p = join(dir, 'gpu.lock')
    await writeFile(p, '1\nstudio\n')
    const ac = new AbortController()
    ac.abort()
    await assert.rejects(
      acquireGpuLock(p, { holder: 'nomad', maxWaitMs: 60_000, signal: ac.signal }),
      GpuLockTimeoutError
    )
  })
})

test('release only removes our own lock, not one re-created by someone else', async () => {
  await withDir(async (dir) => {
    const p = join(dir, 'gpu.lock')
    const hold = await acquireGpuLock(p, { holder: 'nomad', maxWaitMs: 0 })
    await writeFile(p, '777\nfraymus-video-studio\n') // e.g. a person cleared ours and the studio took it
    await hold.release()
    assert.equal(await readFile(p, 'utf8'), '777\nfraymus-video-studio\n')
  })
})

test("NOMAD's own chat calls do not wait on NOMAD's own hold", async () => {
  await withDir(async (dir) => {
    const p = join(dir, 'gpu.lock')
    const hold = await acquireGpuLock(p, { holder: 'nomad-chat', maxWaitMs: 0 })
    const r = await waitForGpu(p, { maxWaitMs: 0 })
    assert.equal(r.timedOut, false)
    await hold.release()
  })
})

test('a second NOMAD job waits for the first (serialized, not concurrent)', async () => {
  await withDir(async (dir) => {
    const p = join(dir, 'gpu.lock')
    const first = await acquireGpuLock(p, { holder: 'nomad-chat', maxWaitMs: 0 })
    await assert.rejects(
      acquireGpuLock(p, { holder: 'nomad-chat', maxWaitMs: 0 }),
      GpuLockTimeoutError
    )
    await first.release()
    const second = await acquireGpuLock(p, { holder: 'nomad-chat', maxWaitMs: 0 })
    assert.equal(second.held, true)
    await second.release()
  })
})

test('an unwritable lock folder: the job runs unlocked and says why', async () => {
  if (process.getuid?.() === 0) return // root can write anywhere
  await withDir(async (dir) => {
    await chmod(dir, 0o555)
    let why = ''
    const hold = await acquireGpuLock(join(dir, 'gpu.lock'), {
      holder: 'nomad',
      maxWaitMs: 0,
      onUnwritable: (e) => (why = e),
    })
    await chmod(dir, 0o755)
    assert.equal(hold.held, false)
    assert.ok(why.length > 0)
  })
})
