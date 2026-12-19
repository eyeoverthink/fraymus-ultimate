/**
 * Which creation path a chat uses.
 *
 * `host` (the default) runs Orca and Kwant computer control, image generation and video
 * generation on this computer. `sandbox` keeps the older Docker / ComfyUI path. The sandbox
 * modules stay in the tree either way.
 */
export type CreationPath = 'host' | 'sandbox'

export function creationPath(env: NodeJS.ProcessEnv = process.env): CreationPath {
  return (env.FRAYMUS_CREATION_PATH ?? '').trim().toLowerCase() === 'sandbox' ? 'sandbox' : 'host'
}
