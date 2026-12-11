import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandboxContainerConfig } from '../../app/utils/agent_tools/python_sandbox.js'
import { shellContainerConfig } from '../../app/utils/agent_tools/run_shell.js'
import { sandboxLimits, workspaceBind } from '../../app/utils/agent_tools/sandbox_env.js'

function withEnv(vars: Record<string, string | undefined>, fn: () => void) {
  const saved: Record<string, string | undefined> = {}
  for (const k of Object.keys(vars)) {
    saved[k] = process.env[k]
    if (vars[k] === undefined) delete process.env[k]
    else process.env[k] = vars[k]
  }
  try {
    fn()
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  }
}

test('workspace: unset means the original throwaway /work tmpfs and no binds', () => {
  withEnv({ FRAYMUS_WORKSPACE: undefined }, () => {
    for (const c of [sandboxContainerConfig('1'), shellContainerConfig('ls')]) {
      assert.equal(c.HostConfig.Binds, undefined)
      assert.match(c.HostConfig.Tmpfs['/work'], /size=64m/)
    }
  })
})

test('workspace: FRAYMUS_WORKSPACE bind-mounts the host folder at /work and drops the /work tmpfs', () => {
  withEnv(
    { FRAYMUS_WORKSPACE: '/home/vaughn/fraymus-workspace/', FRAYMUS_WORKSPACE_MODE: undefined },
    () => {
      for (const c of [sandboxContainerConfig('1'), shellContainerConfig('ls')]) {
        assert.deepEqual(c.HostConfig.Binds, ['/home/vaughn/fraymus-workspace:/work:rw'])
        assert.equal(c.HostConfig.Tmpfs['/work'], undefined)
        assert.ok(c.HostConfig.Tmpfs['/tmp'], '/tmp stays a tmpfs')
        assert.equal(c.HostConfig.ReadonlyRootfs, true)
        assert.deepEqual(c.HostConfig.CapDrop, ['ALL'])
        assert.equal(c.User, '65534:65534')
      }
    }
  )
})

test('workspace: ro mode, and unsafe values are refused instead of ignored', () => {
  assert.equal(
    workspaceBind({ FRAYMUS_WORKSPACE: '/srv/w', FRAYMUS_WORKSPACE_MODE: 'ro' }),
    '/srv/w:/work:ro'
  )
  for (const bad of [
    'relative/dir',
    '/',
    '/etc',
    '/var/run/docker.sock',
    '/a/../etc',
    '/a:b',
    '/proc/1',
  ]) {
    assert.throws(() => workspaceBind({ FRAYMUS_WORKSPACE: bad }), /FRAYMUS_WORKSPACE/, bad)
  }
  assert.throws(() => workspaceBind({ FRAYMUS_WORKSPACE: '/srv/w', FRAYMUS_WORKSPACE_MODE: 'x' }))
})

test('limits: with nothing set the original values hold (none, 256 MB, 1 CPU, 64 pids, 20 s / 30 s)', () => {
  const l = sandboxLimits({})
  assert.deepEqual(l, {
    network: 'none',
    memoryMb: 256,
    cpus: 1,
    pythonTimeoutMs: 20_000,
    shellTimeoutMs: 30_000,
    pids: 64,
    fsizeMb: 32,
  })
})

test('limits: env overrides network, memory, cpus, pids and timeouts in both container configs', () => {
  const vars = {
    AGENT_SANDBOX_NETWORK: 'fraymus_agent',
    AGENT_SANDBOX_MEMORY_MB: '1024',
    AGENT_SANDBOX_CPUS: '2',
    AGENT_SANDBOX_PIDS: '256',
  }
  withEnv({ ...vars, FRAYMUS_WORKSPACE: undefined }, () => {
    for (const c of [sandboxContainerConfig('1'), shellContainerConfig('ls')]) {
      assert.equal(c.HostConfig.NetworkMode, 'fraymus_agent')
      assert.equal(c.NetworkDisabled, false)
      assert.equal(c.HostConfig.Memory, 1024 * 1024 * 1024)
      assert.equal(c.HostConfig.MemorySwap, 1024 * 1024 * 1024)
      assert.equal(c.HostConfig.NanoCpus, 2e9)
      assert.equal(c.HostConfig.PidsLimit, 256)
      assert.deepEqual(c.HostConfig.CapDrop, ['ALL']) // the rest of the lockdown is untouched
      assert.equal(c.HostConfig.ReadonlyRootfs, true)
    }
  })
  const t = sandboxLimits({ AGENT_PYTHON_TIMEOUT_MS: '120000', AGENT_SHELL_TIMEOUT_MS: '300000' })
  assert.equal(t.pythonTimeoutMs, 120_000)
  assert.equal(t.shellTimeoutMs, 300_000)
})

test('limits: bad, out-of-range and dangerous values fall back to the defaults', () => {
  assert.equal(sandboxLimits({ AGENT_SANDBOX_NETWORK: 'host' }).network, 'none')
  assert.equal(sandboxLimits({ AGENT_SANDBOX_NETWORK: 'container:nomad_admin' }).network, 'none')
  assert.equal(sandboxLimits({ AGENT_SANDBOX_NETWORK: 'bridge' }).network, 'bridge')
  assert.equal(sandboxLimits({ AGENT_SANDBOX_MEMORY_MB: '-5' }).memoryMb, 256)
  assert.equal(sandboxLimits({ AGENT_SANDBOX_MEMORY_MB: '999999' }).memoryMb, 256)
  assert.equal(sandboxLimits({ AGENT_SANDBOX_MEMORY_MB: 'lots' }).memoryMb, 256)
  assert.equal(sandboxLimits({ AGENT_PYTHON_TIMEOUT_MS: '0' }).pythonTimeoutMs, 20_000)
})

test('workspace: tools Maestro installs in /work/tools are on PATH, and no secret is put in the env', () => {
  withEnv(
    { FRAYMUS_WORKSPACE: '/home/vaughn/fraymus-workspace', FRAYMUS_WORKSPACE_MODE: undefined },
    () => {
      for (const c of [sandboxContainerConfig('1'), shellContainerConfig('ls')]) {
        const env: string[] = c.Env
        const path = env.filter((e) => e.startsWith('PATH='))
        assert.equal(path.length, 1, 'exactly one PATH')
        assert.match(path[0], /^PATH=\/work\/tools\/bin:/)
        assert.ok(env.includes('PYTHONPATH=/work/tools/pylibs'))
        assert.ok(env.includes('TMPDIR=/work/.tmp'))
        assert.ok(!env.some((e) => /TOKEN|SECRET|PASSWORD/.test(e.split('=')[0])))
      }
    }
  )
  withEnv({ FRAYMUS_WORKSPACE: undefined }, () => {
    const env: string[] = shellContainerConfig('ls').Env
    assert.ok(!env.some((e) => e.startsWith('PYTHONPATH=')), 'unchanged without a workspace')
  })
})
