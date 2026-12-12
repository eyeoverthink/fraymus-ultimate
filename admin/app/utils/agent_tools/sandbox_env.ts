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
  for (const [k, v] of Object.entries(workspaceEnv(bind.endsWith(':rw')))) setEnv(cfg, k, v)
  return cfg
}

/**
 * Tools Maestro installs itself live in the persistent workspace, so they survive the throwaway containers:
 * /work/tools/bin (own scripts and binaries), /work/tools/pylibs (pip --target), /work/tools/npm-global (npm -g),
 * /work/tools/venv. The sandbox image's .pth file adds /work/tools/pylibs for execute_python too (python -I ignores
 * PYTHONPATH). No secret is ever put in the environment here: gh / vercel read /work/.secrets themselves.
 */
export const WORKSPACE_PATH =
  '/work/tools/bin:/work/tools/npm-global/bin:/usr/local/bin:/usr/bin:/bin:/work/tools/venv/bin'

export function workspaceEnv(writable: boolean): Record<string, string> {
  return {
    PATH: WORKSPACE_PATH,
    PYTHONPATH: '/work/tools/pylibs',
    NPM_CONFIG_PREFIX: '/work/tools/npm-global',
    NPM_CONFIG_UPDATE_NOTIFIER: 'false',
    FRAYMUS_SKILLS: '/work/skills',
    FRAYMUS_RECEIPTS: '/work/receipts/chain.jsonl',
    XDG_CACHE_HOME: '/work/.cache',
    // /tmp is a 16 MB noexec tmpfs; Chromium, npm and ffmpeg need more room
    ...(writable ? { TMPDIR: '/work/.tmp' } : {}),
  }
}

function setEnv(cfg: ContainerConfig, key: string, value: string): void {
  const env: string[] = Array.isArray(cfg.Env) ? cfg.Env : []
  cfg.Env = [...env.filter((e) => !e.startsWith(key + '=')), `${key}=${value}`]
}

/** Text for the model's tool context: where its skills, tools and receipts live (only when /work persists). */
export function workspaceGuide(env: NodeJS.ProcessEnv = process.env): string {
  if (!workspaceActive(env)) return ''
  return (
    ' /work is PERSISTENT (also at /workspace). Start by reading /work/skills/README.md: your skills ' +
    '(/work/skills/<name>/SKILL.md, YAML frontmatter name + description; load one with `python3 /work/tools/skill.py ' +
    'load <name>`) for video, websites, GitHub and more. Tools you install yourself go in ' +
    '/work/tools (bin, pylibs, npm-global) and stay on PATH; create new skills with /work/skills/skill-authoring. ' +
    'Log what you make with `python3 /work/tools/receipts.py log ...` (SHA-256 chain in /work/receipts/chain.jsonl); ' +
    'schedule recurring jobs with /work/tools/scheduler.py.'
  )
}

/** True when a valid FRAYMUS_WORKSPACE is set (never throws; for status text only). */
export function workspaceActive(env: NodeJS.ProcessEnv = process.env): boolean {
  try {
    return workspaceBind(env) !== null
  } catch {
    return false
  }
}

export type SandboxLimits = {
  /** 'none' (default), 'bridge', or the name of a Docker network the sandbox joins */
  network: string
  memoryMb: number
  cpus: number
  pids: number
  pythonTimeoutMs: number
  shellTimeoutMs: number
  /** largest file a sandbox process may write (fsize ulimit), MB */
  fsizeMb: number
}

export const DEFAULT_LIMITS: SandboxLimits = {
  network: 'none',
  memoryMb: 256,
  cpus: 1,
  pids: 64,
  pythonTimeoutMs: 20_000,
  shellTimeoutMs: 30_000,
  fsizeMb: 32,
}

function num(v: string | undefined, def: number, min: number, max: number): number {
  const n = Number(v)
  return v !== undefined && v.trim() !== '' && Number.isFinite(n) && n >= min && n <= max ? n : def
}

/**
 * AGENT_SANDBOX_NETWORK       none | bridge | <docker network name>   (default none; "host" and "container:*" are refused)
 * AGENT_SANDBOX_MEMORY_MB     32..16384    (default 256; swap is set equal so the cap is real)
 * AGENT_SANDBOX_CPUS          0.1..16      (default 1)
 * AGENT_SANDBOX_PIDS          16..4096     (default 64)
 * AGENT_PYTHON_TIMEOUT_MS     1000..600000 (default 20000)
 * AGENT_SHELL_TIMEOUT_MS      1000..600000 (default 30000)
 * AGENT_SANDBOX_FSIZE_MB      1..16384     (default 32; npm's registry cache and videos need more)
 * An unset, malformed or out-of-range value falls back to the default.
 */
export function sandboxLimits(env: NodeJS.ProcessEnv = process.env): SandboxLimits {
  const d = DEFAULT_LIMITS
  const net = (env.AGENT_SANDBOX_NETWORK ?? '').trim()
  const netOk = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(net) && net !== 'host'
  return {
    network: netOk ? net : d.network,
    memoryMb: num(env.AGENT_SANDBOX_MEMORY_MB, d.memoryMb, 32, 16_384),
    cpus: num(env.AGENT_SANDBOX_CPUS, d.cpus, 0.1, 16),
    pids: num(env.AGENT_SANDBOX_PIDS, d.pids, 16, 4096),
    pythonTimeoutMs: num(env.AGENT_PYTHON_TIMEOUT_MS, d.pythonTimeoutMs, 1000, 600_000),
    shellTimeoutMs: num(env.AGENT_SHELL_TIMEOUT_MS, d.shellTimeoutMs, 1000, 600_000),
    fsizeMb: num(env.AGENT_SANDBOX_FSIZE_MB, d.fsizeMb, 1, 16_384),
  }
}

/** Apply network, memory, CPU and process limits to a sandbox container config. */
export function applyLimits(
  cfg: ContainerConfig,
  env: NodeJS.ProcessEnv = process.env
): ContainerConfig {
  const l = sandboxLimits(env)
  const hc = cfg.HostConfig
  hc.NetworkMode = l.network
  cfg.NetworkDisabled = l.network === 'none'
  hc.Memory = Math.round(l.memoryMb * 1024 * 1024)
  hc.MemorySwap = hc.Memory
  hc.NanoCpus = Math.round(l.cpus * 1e9)
  hc.PidsLimit = l.pids
  const fsize = Math.round(l.fsizeMb * 1024 * 1024)
  hc.Ulimits = [
    ...(Array.isArray(hc.Ulimits) ? hc.Ulimits.filter((u: any) => u?.Name !== 'fsize') : []),
    { Name: 'fsize', Soft: fsize, Hard: fsize },
  ]
  return cfg
}

/** One line for tool results, so the model reports the limits it really has. */
export function describeSandbox(env: NodeJS.ProcessEnv = process.env): string {
  const l = sandboxLimits(env)
  const net = l.network === 'none' ? 'no network' : `network "${l.network}"`
  const work = workspaceActive(env) ? 'persistent /work' : '/work scratch'
  return `throwaway container: ${net}, read-only root, ${work}, ${l.memoryMb} MB, ${l.cpus} CPU, ${l.pids} processes, ${Math.round(l.shellTimeoutMs / 1000)} s`
}

/** What both container builders call: the persistent workspace, then the network and resource limits. */
export function applySandboxEnv(
  cfg: ContainerConfig,
  env: NodeJS.ProcessEnv = process.env
): ContainerConfig {
  return applyLimits(applyWorkspace(cfg, env), env)
}
