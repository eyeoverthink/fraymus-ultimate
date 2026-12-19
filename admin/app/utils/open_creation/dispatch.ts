/**
 * Runs a host plan on this computer. Paid credit APIs are never requested.
 * The command is spawned directly. The shell is not asked to interpret it, and Docker is not used.
 */
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolResult } from '../agent_tools/agent_loop.js'
import { planHostCall, type HostPlan } from './plan.js'

export type HostSpawn = (
  command: string,
  args: string[],
  opts: { cwd?: string; env?: Record<string, string>; signal?: AbortSignal; stdin?: string }
) => Promise<{ code: number | null; stdout: string; stderr: string }>

export type HostFetch = (url: string, body: unknown, signal?: AbortSignal) => Promise<{ status: number; text: string }>

export type HostRuntime = {
  spawn?: HostSpawn
  fetch?: HostFetch
  env?: NodeJS.ProcessEnv
  signal?: AbortSignal
}

export function defaultHostSpawn(
  command: string,
  args: string[],
  opts: { cwd?: string; env?: Record<string, string>; signal?: AbortSignal; stdin?: string }
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  if (command === 'docker' || args[0] === 'docker') {
    return Promise.reject(new Error('creation does not run in Docker'))
  }
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: opts.cwd,
      env: { ...process.env, ...opts.env },
      shell: false,
      stdio: [opts.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      signal: opts.signal,
    })
    if (opts.stdin) child.stdin?.end(opts.stdin)
    let stdout = ''
    let stderr = ''
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => {
      stdout = (stdout + chunk).slice(0, 8000)
    })
    child.stderr?.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(0, 3000)
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

export async function defaultHostFetch(
  url: string,
  body: unknown,
  signal?: AbortSignal
): Promise<{ status: number; text: string }> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  return { status: response.status, text: await response.text() }
}

async function prepareAvatar(plan: HostPlan): Promise<{
  args: string[]
  cwd?: string
  stdin?: string
  cleanup?: () => Promise<void>
}> {
  const args = plan.args ?? []
  const prompt = plan.env?.FRAYMUS_AVATAR_PROMPT
  if (!prompt) return { args, cwd: plan.cwd }
  if (plan.command === 'codex') return { args, cwd: plan.cwd, stdin: prompt }
  if (plan.command !== 'grok' || !args.includes('--prompt-file')) return { args, cwd: plan.cwd }
  const cwd = await mkdtemp(join(tmpdir(), 'fraymus-avatar-'))
  const file = join(cwd, 'prompt.txt')
  await writeFile(file, prompt, 'utf8')
  const rewritten = args.map((arg, index, all) => {
    if (arg === 'prompt.txt' && all[index - 1] === '--prompt-file') return file
    if (arg === '.' && all[index - 1] === '--cwd') return cwd
    return arg
  })
  return { args: rewritten, cwd, cleanup: () => rm(cwd, { recursive: true, force: true }) }
}

function refuse(summary: string, message: string): ToolResult {
  return { ok: false, summary, content: JSON.stringify({ status: 'refused', message, confinement: 'host' }) }
}

let injected: HostRuntime = {}

/** Tests inject a spawn and fetch. Production uses a direct host process. */
export function setHostRuntime(next: HostRuntime | null): void {
  injected = next ?? {}
}

export async function runHostPlan(plan: HostPlan, runtime: HostRuntime = {}): Promise<ToolResult> {
  runtime = { ...injected, ...runtime, env: runtime.env ?? injected.env }
  if (plan.confinement !== 'host' || plan.computerMode !== 'local') {
    return refuse('not the host path', 'Creation runs on this computer, not in a sandbox.')
  }
  if (plan.paid) {
    return refuse('paid API not called', plan.blocked || 'Paid credit APIs are opt-in and are not called.')
  }
  if (plan.blocked || plan.transport === 'none' || !plan.transport) {
    return refuse(plan.blocked || 'not sent', plan.blocked || 'The call was not sent.')
  }
  if (plan.transport === 'http' && plan.http) {
    const fetchImpl = runtime.fetch ?? defaultHostFetch
    const response = await fetchImpl(plan.http.url, plan.http.body, runtime.signal)
    const ok = response.status >= 200 && response.status < 300
    return {
      ok,
      summary: ok ? plan.tool : `${plan.tool} HTTP ${response.status}`,
      content: JSON.stringify({
        status: ok ? 'ok' : 'error',
        confinement: 'host',
        computerMode: 'local',
        url: plan.http.url,
        httpStatus: response.status,
        body: response.text.slice(0, 4000),
      }),
    }
  }
  if (!plan.command || !plan.args) return refuse('not sent', 'The host command was incomplete.')
  if (!['orca', 'grok', 'codex', 'agy', '/bin/sh'].includes(plan.command) || plan.args.includes('docker')) {
    return refuse('not the host path', 'Creation does not run in Docker.')
  }
  const spawnImpl = runtime.spawn ?? defaultHostSpawn
  const prepared = await prepareAvatar(plan)
  try {
    const result = await spawnImpl(plan.command, prepared.args, {
      cwd: prepared.cwd ?? plan.cwd,
      env: plan.env,
      signal: runtime.signal,
      stdin: prepared.stdin,
    })
    const ok = result.code === 0
    return {
      ok,
      summary: ok ? plan.tool : `${plan.tool} exited ${result.code}`,
      content: JSON.stringify({
        status: ok ? 'ok' : 'error',
        confinement: 'host',
        computerMode: 'local',
        command: plan.command,
        args: prepared.args,
        rpc: plan.rpc,
        leavesOn: plan.leavesOn,
        exit_code: result.code,
        stdout: result.stdout,
        stderr: result.stderr,
      }),
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return refuse('host command failed', message)
  } finally {
    await prepared.cleanup?.()
  }
}

export async function runHostTool(
  name: string,
  args: Record<string, unknown>,
  runtime: HostRuntime = {}
): Promise<ToolResult> {
  const plan = planHostCall(name, args, runtime.env)
  if (!plan) {
    return refuse('unknown tool', `${name} is not a host creation tool`)
  }
  return runHostPlan(plan, runtime)
}
