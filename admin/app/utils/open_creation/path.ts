/**
 * Which creation path a chat uses.
 *
 * Outside a container, `host` is the default: Orca and Kwant run in this process.
 * Inside nomad_admin the process is not the desktop, so the Docker / ComfyUI sandbox stays
 * until FRAYMUS_HOST_SOCKET or FRAYMUS_HOST_RUNNER is set. `FRAYMUS_CREATION_PATH=sandbox`
 * always keeps the sandbox. `FRAYMUS_CREATION_PATH=host` selects the host path even in a
 * container, and dispatch then refuses to spawn until the runner is connected.
 */
import { existsSync } from 'node:fs'

export type CreationPath = 'host' | 'sandbox'
export type HostSpawnMode = 'direct' | 'socket' | 'wrapper' | 'unavailable'

export function hostSocket(env: NodeJS.ProcessEnv = process.env): string {
  return (env.FRAYMUS_HOST_SOCKET ?? '').trim()
}

export function hostRunner(env: NodeJS.ProcessEnv = process.env): string {
  return (env.FRAYMUS_HOST_RUNNER ?? '').trim()
}

/** True when this process is the admin container rather than the desktop host. */
export function inAdminContainer(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = (env.FRAYMUS_IN_CONTAINER ?? '').trim().toLowerCase()
  if (flag === '1' || flag === 'true') return true
  if (flag === '0' || flag === 'false') return false
  return existsSync('/.dockerenv')
}

export function hostRunnerConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(hostSocket(env) || hostRunner(env))
}

export function hostSpawnMode(env: NodeJS.ProcessEnv = process.env): HostSpawnMode {
  if (hostSocket(env)) return 'socket'
  if (hostRunner(env)) return 'wrapper'
  if (inAdminContainer(env)) return 'unavailable'
  return 'direct'
}

export function creationPath(env: NodeJS.ProcessEnv = process.env): CreationPath {
  const explicit = (env.FRAYMUS_CREATION_PATH ?? '').trim().toLowerCase()
  if (explicit === 'sandbox') return 'sandbox'
  if (explicit === 'host') return 'host'
  if (inAdminContainer(env) && !hostRunnerConfigured(env)) return 'sandbox'
  return 'host'
}
