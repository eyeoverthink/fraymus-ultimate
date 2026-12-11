import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sandboxContainerConfig } from '../../app/utils/agent_tools/python_sandbox.js'
import { shellContainerConfig } from '../../app/utils/agent_tools/run_shell.js'
import { workspaceBind } from '../../app/utils/agent_tools/sandbox_env.js'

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
