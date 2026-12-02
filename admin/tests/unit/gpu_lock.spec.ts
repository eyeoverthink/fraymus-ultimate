/**
 * Fraymus Ultimate: chats wait for a shared graphics card's lock file instead of loading a model mid-render.
 * Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  STALE_AFTER_S,
  busyMessage,
  interpretLock,
  maxWaitSeconds,
  readGpuLock,
  waitForGpu,
  waitingMessage,
} from '../../app/services/gpu_lock.js'
import { validateSettingValue } from '../../app/validators/settings.js'

async function withDir(fn: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'gpu-lock-'))
  try {
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('a lock file means: pid on line 1, holder on line 2, stale after 900 s', () => {
  const live = interpretLock('4242\nchandra-worker stills job-7\n', 30)
  assert.deepEqual(live, {
    held: true,
    holder: 'chandra-worker stills job-7',
    pid: 4242,
    ageS: 30,
    stale: false,
  })
  // the studio's own lock writes only the pid
  assert.equal(interpretLock('901\n', 5).holder, 'process 901')
  // a holder that died cannot remove its file; past the stale age the card counts as free
  const stale = interpretLock('901\n', STALE_AFTER_S + 1)
  assert.equal(stale.stale, true)
  assert.equal(stale.held, false)
  // the holder line is another program's text shown in the chat: printable and short only
  const odd = interpretLock('1\n\u001b[31mbad\u0007' + 'x'.repeat(200), 1)
  assert.match(odd.holder!, /^\[31mbadx+$/)
  assert.ok(odd.holder!.length <= 80)
})

test('reading a real lock file, a missing one, and one that cannot be read', async () => {
  await withDir(async (dir) => {
    const lock = join(dir, 'gpu.lock')
    assert.equal((await readGpuLock(lock)).held, false, 'no file: free')
    await writeFile(lock, '777\nstudio render\n')
    const held = await readGpuLock(lock)
    assert.equal(held.held, true)
    assert.equal(held.holder, 'studio render')
    // an old file (holder died) is stale
    const old = new Date(Date.now() - (STALE_AFTER_S + 60) * 1000)
    await utimes(lock, old, old)
    assert.equal((await readGpuLock(lock)).held, false)
    // a directory where the file should be: report it, never block chats on a lock we cannot read
    const unreadable = await readGpuLock(dir)
    assert.equal(unreadable.held, false)
    assert.ok(unreadable.error)
  })
})

test('waiting: returns when the lock goes, gives up at the limit, reports while it waits', async () => {
  await withDir(async (dir) => {
    const lock = join(dir, 'gpu.lock')
    await writeFile(lock, '5\nchandra-worker stills\n')
    let clock = 0
    const notes: number[] = []
    const now = () => clock
    // the holder finishes after 7 s of fake time
    const sleep = async (ms: number) => {
      clock += ms
      if (clock >= 7000) await rm(lock, { force: true })
    }
    const done = await waitForGpu(lock, {
      maxWaitMs: 60_000,
      now,
      sleep,
      onWait: (_s, w) => notes.push(w),
    })
    assert.equal(done.timedOut, false)
    assert.equal(done.waitedMs, 7000)
    assert.deepEqual(notes, [0, 5], 'told at once, then every 5 s')

    await writeFile(lock, '5\nchandra-worker stills\n')
    clock = 0
    const tooLong = await waitForGpu(lock, {
      maxWaitMs: 3000,
      now,
      sleep: async (ms) => {
        clock += ms
      },
    })
    assert.equal(tooLong.timedOut, true)
    assert.equal(tooLong.waitedMs, 3000)
    assert.match(busyMessage(tooLong.state, 3), /busy \(chandra-worker stills\)\. Waited 3 s/)
    assert.match(waitingMessage(tooLong.state, 3), /in use by chandra-worker stills, 3 s so far/)

    // a client that went away stops the wait at once
    const ac = new AbortController()
    ac.abort()
    clock = 0
    const aborted = await waitForGpu(lock, {
      maxWaitMs: 60_000,
      signal: ac.signal,
      now,
      sleep: async (ms) => {
        clock += ms
      },
    })
    assert.equal(aborted.timedOut, true)
    assert.equal(aborted.waitedMs, 0)
  })
})

test('settings: wait is clamped, and only a .lock file may be named', () => {
  assert.equal(maxWaitSeconds(undefined), 120)
  assert.equal(maxWaitSeconds('45'), 45)
  assert.equal(maxWaitSeconds('5000'), 900)
  assert.equal(maxWaitSeconds('-3'), 0)
  assert.equal(validateSettingValue('ai.gpuLockPath', '/gpu-lock/gpu.lock'), null)
  assert.equal(validateSettingValue('ai.gpuLockPath', ''), null, 'empty turns waiting off')
  // the second line of the file is shown in the chat, so a secrets file must not be nameable
  assert.ok(validateSettingValue('ai.gpuLockPath', '/app/.env'))
  assert.ok(validateSettingValue('ai.gpuLockPath', 'gpu.lock'), 'relative path refused')
  assert.ok(validateSettingValue('ai.gpuLockPath', '/gpu-lock/../app/x.lock'))
  assert.equal(validateSettingValue('ai.gpuLockMaxWait', '120'), null)
  assert.ok(validateSettingValue('ai.gpuLockMaxWait', '901'))
  assert.ok(validateSettingValue('ai.gpuLockMaxWait', '1.5'))
})
