/**
 * FRAYMUS Mirror: the SVA Gate's executor. Same locked-down container as run_shell (fraymus-sandbox:tools, read-only
 * root, nobody, no capabilities, no Docker socket), with the handoff's permissions applied ON THE CONTAINER:
 * network false -> no network at all; write false -> workspace mounted read-only; read false -> no workspace.
 */
import { demuxDockerLogs, type SandboxContainer, type SandboxDocker } from '../agent_tools/python_sandbox.js'
import { shellContainerConfig } from '../agent_tools/run_shell.js'
import { sandboxLimits } from '../agent_tools/sandbox_env.js'
import type { ExecResult, Permissions } from './sva_gate.js'

export function permissionConfig(cmd: string, perms: Permissions, image: string): Record<string, any> {
  const cfg = shellContainerConfig(cmd, image)
  const hc = cfg.HostConfig
  if (!perms.network) {
    hc.NetworkMode = 'none'
    cfg.NetworkDisabled = true
  }
  const binds: string[] = Array.isArray(hc.Binds) ? hc.Binds : []
  if (!perms.read) {
    delete hc.Binds
    hc.Tmpfs = { ...hc.Tmpfs, '/work': 'rw,nosuid,nodev,size=64m,mode=1777' }
    cfg.Env = (cfg.Env as string[]).filter((e) => !e.startsWith('TMPDIR=')).concat('TMPDIR=/tmp')
  } else if (!perms.write) {
    hc.Binds = binds.map((b) => b.replace(/:rw$/, ':ro'))
    cfg.Env = (cfg.Env as string[]).filter((e) => !e.startsWith('TMPDIR=')).concat('TMPDIR=/tmp')
  }
  cfg.Labels = { ...(cfg.Labels ?? {}), 'fraymus.mirror': 'sva-gate' }
  return cfg
}

export function dockerExecutor(docker: SandboxDocker | null, image = process.env.RUN_SHELL_IMAGE || 'fraymus-sandbox:tools') {
  return async (cmd: string, perms: Permissions): Promise<ExecResult> => {
    if (!docker) return { stdout: '', stderr: 'NOT CONNECTED: no Docker for the sandbox', exit: null, timedOut: false }
    const timeoutMs = sandboxLimits().shellTimeoutMs
    let c: SandboxContainer | null = null
    try {
      c = await docker.createContainer(permissionConfig(cmd, perms, image))
      await c.start()
      let timer: NodeJS.Timeout | undefined
      const outcome = await Promise.race([c.wait(), new Promise<'timeout'>((r) => (timer = setTimeout(() => r('timeout'), timeoutMs)))])
      clearTimeout(timer)
      if (outcome === 'timeout') await c.kill().catch(() => undefined)
      const raw = await c.logs({ stdout: true, stderr: true, follow: false })
      const { stdout, stderr } = demuxDockerLogs(Buffer.isBuffer(raw) ? raw : Buffer.from(raw as any))
      return { stdout, stderr, exit: outcome === 'timeout' ? null : outcome.StatusCode, timedOut: outcome === 'timeout' }
    } catch (e) {
      return { stdout: '', stderr: `sandbox error: ${(e as Error).message}`, exit: null, timedOut: false }
    } finally {
      if (c) await c.remove({ force: true }).catch(() => undefined)
    }
  }
}
