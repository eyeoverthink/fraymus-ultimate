/**
 * Fraymus Ultimate (agent tools): operator-controlled sandbox settings, read from the admin container's environment.
 *
 * Every setting defaults to the original locked-down value, so with nothing set the sandbox behaves exactly as before.
 * Loosen one at a time in compose.agent-tools.yml (or a .env file next to it).
 */

/** The sandbox container config both execute_python and run_shell build. */
type ContainerConfig = Record<string, any>

const BLOCKED_PREFIXES = [
  '/etc',
  '/proc',
  '/sys',
  '/dev',
  '/boot',
  '/run',
  '/var/run',
  '/var/lib/docker',
]

/**
 * FRAYMUS_WORKSPACE: an absolute HOST path (the admin talks to the host's Docker daemon through the socket, so this is
 * a path on the host, not inside nomad_admin). Mounted at /work in place of the throwaway tmpfs.
 * FRAYMUS_WORKSPACE_MODE: rw (default) or ro.
 * Returns null when unset. Throws on an unsafe value, so the tool reports the problem instead of silently falling back.
 */
export function workspaceBind(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = (env.FRAYMUS_WORKSPACE ?? '').trim()
  if (!raw) return null
  const mode = (env.FRAYMUS_WORKSPACE_MODE ?? 'rw').trim().toLowerCase()
  if (mode !== 'rw' && mode !== 'ro') throw new Error('FRAYMUS_WORKSPACE_MODE must be rw or ro')
  if (!raw.startsWith('/') || raw.includes(':') || raw.split('/').includes('..'))
    throw new Error('FRAYMUS_WORKSPACE must be an absolute host path with no ":" or ".."')
  const clean = raw.replace(/\/+$/, '') || '/'
  if (
    clean === '/' ||
    BLOCKED_PREFIXES.some((p) => clean === p || clean.startsWith(p + '/')) ||
    clean.endsWith('docker.sock')
  )
    throw new Error(`FRAYMUS_WORKSPACE may not be ${clean}`)
  return `${clean}:/work:${mode}`
}

/** Mount the persistent workspace at /work (replacing the /work tmpfs) when FRAYMUS_WORKSPACE is set. */
export function applyWorkspace(
  cfg: ContainerConfig,
  env: NodeJS.ProcessEnv = process.env
): ContainerConfig {
  const bind = workspaceBind(env)
  if (!bind) return cfg
  cfg.HostConfig.Binds = [bind]
  delete cfg.HostConfig.Tmpfs['/work']
  return cfg
}

/** True when a valid FRAYMUS_WORKSPACE is set (never throws; for status text only). */
export function workspaceActive(env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    return workspaceBind(env) !== null
  } catch {
    return false
  }
}
