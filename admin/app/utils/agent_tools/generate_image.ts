/**
 * Fraymus Ultimate (agent tools, stage 3): generate_image through the ComfyUI that already runs on this machine
 * (OhGee's, Windows loopback port 8188, reached through the fraymus_comfy_relay container).
 *
 * Read-and-call only: NOMAD queues an SDXL text-to-image workflow over ComfyUI's HTTP API using a checkpoint that is
 * already installed (sd_xl_base_1.0), takes the result from ComfyUI's temp folder (a PreviewImage node, so nothing
 * lands in ComfyUI's output folder), and stores it in NOMAD's own storage. It never installs, moves or deletes a
 * model, and never touches ComfyUI's settings or custom nodes.
 *
 * GPU sharing: the chat turn that calls this tool already holds the shared GPU lock. Before queueing, the Ollama
 * models NOMAD loaded are unloaded (so SDXL gets the card), NOMAD waits for ComfyUI's own queue to be empty (as the
 * studio does), and afterwards asks ComfyUI to free its memory so the next chat model fits again.
 */
import { randomUUID } from 'node:crypto'
import type { ToolResult } from './agent_loop.js'

export const DEFAULT_COMFY_URL = 'http://fraymus_comfy_relay:8188'
export const DEFAULT_CHECKPOINT = 'sd_xl_base_1.0.safetensors'

type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }
) => Promise<{
  ok: boolean
  status: number
  json: () => Promise<any>
  arrayBuffer: () => Promise<ArrayBuffer>
}>

export type GenerateImageDeps = {
  baseUrl?: string
  checkpoint?: string
  fetchImpl?: FetchLike
  /** Store the PNG; returns the URL the chat shows. */
  save: (png: Uint8Array) => Promise<{ url: string }>
  /** Unload NOMAD's Ollama models first so SDXL has the card. Errors are ignored. */
  unloadOllama?: () => Promise<unknown>
  timeoutMs?: number
  queueWaitMs?: number
  pollMs?: number
  signal?: AbortSignal
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

export type ImageArgs = {
  prompt?: unknown
  negative_prompt?: unknown
  width?: unknown
  height?: unknown
  steps?: unknown
  seed?: unknown
}

const clampSize = (v: unknown, dflt: number) => {
  const n = Number(v)
  if (!Number.isFinite(n)) return dflt
  return Math.min(1344, Math.max(512, Math.round(n / 64) * 64))
}

/** The ComfyUI API-format workflow: SDXL base, text to image, result to the temp folder. */
export function sdxlWorkflow(o: {
  checkpoint: string
  prompt: string
  negative: string
  width: number
  height: number
  steps: number
  seed: number
}) {
  return {
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: o.checkpoint } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: o.prompt, clip: ['4', 1] } },
    '7': { class_type: 'CLIPTextEncode', inputs: { text: o.negative, clip: ['4', 1] } },
    '5': {
      class_type: 'EmptyLatentImage',
      inputs: { width: o.width, height: o.height, batch_size: 1 },
    },
    '3': {
      class_type: 'KSampler',
      inputs: {
        seed: o.seed,
        steps: o.steps,
        cfg: 7,
        sampler_name: 'dpmpp_2m',
        scheduler: 'karras',
        denoise: 1,
        model: ['4', 0],
        positive: ['6', 0],
        negative: ['7', 0],
        latent_image: ['5', 0],
      },
    },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    '9': { class_type: 'PreviewImage', inputs: { images: ['8', 0] } },
  }
}

const fail = (status: string, message: string, summary = status): ToolResult => ({
  ok: false,
  content: JSON.stringify({ status, message }),
  summary,
})

export async function generateImage(args: ImageArgs, deps: GenerateImageDeps): Promise<ToolResult> {
  const base = (deps.baseUrl || DEFAULT_COMFY_URL).replace(/\/+$/, '')
  const f: FetchLike = deps.fetchImpl ?? (globalThis.fetch as unknown as FetchLike)
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = deps.now ?? Date.now
  const checkpoint = deps.checkpoint || DEFAULT_CHECKPOINT
  const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : ''
  if (!prompt) return fail('error', 'prompt is required')
  const width = clampSize(args.width, 1024)
  const height = clampSize(args.height, 1024)
  const steps = Math.min(40, Math.max(10, Math.round(Number(args.steps) || 25)))
  const seed = Number.isSafeInteger(Number(args.seed))
    ? Math.abs(Number(args.seed))
    : Math.floor(Math.random() * 2 ** 31)
  const negative =
    typeof args.negative_prompt === 'string' && args.negative_prompt.trim()
      ? args.negative_prompt.trim()
      : 'blurry, low quality, distorted, watermark, text'
  const get = async (p: string, timeout = 10_000) => {
    const r = await f(`${base}${p}`, { signal: AbortSignal.timeout(timeout) })
    if (!r.ok) throw new Error(`ComfyUI ${p} answered HTTP ${r.status}`)
    return r
  }
  const started = now()

  // 1. ComfyUI reachable, checkpoint installed
  try {
    await get('/system_stats', 5000)
  } catch {
    return fail(
      'unavailable',
      'The image generator (ComfyUI on this machine) is not reachable right now. Tell the user image generation is unavailable; do not describe an image as if you made one.',
      'image generator unavailable'
    )
  }
  try {
    const r = await get('/models/checkpoints')
    const list = (await r.json()) as string[]
    if (Array.isArray(list) && !list.includes(checkpoint)) {
      return fail('unavailable', `The checkpoint ${checkpoint} is not installed in ComfyUI.`)
    }
  } catch {
    // older ComfyUI without /models: let the queue report a missing checkpoint
  }

  // 2. ComfyUI's own queue empty (another program may be rendering through it)
  const queueDeadline = now() + (deps.queueWaitMs ?? 120_000)
  while (true) {
    try {
      const r = await get('/queue')
      const q = await r.json()
      if (!(q?.queue_running?.length || q?.queue_pending?.length)) break
    } catch {
      break
    }
    if (now() > queueDeadline || deps.signal?.aborted) {
      return fail(
        'busy',
        'GPU busy: ComfyUI is working on another job. Try again in a few minutes.',
        'GPU busy'
      )
    }
    await sleep(deps.pollMs ?? 1000)
  }

  // 3. room on the card, then queue
  await deps.unloadOllama?.().catch(() => undefined)
  let promptId: string
  try {
    const r = await f(`${base}/prompt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        prompt: sdxlWorkflow({ checkpoint, prompt, negative, width, height, steps, seed }),
        client_id: `nomad-${randomUUID()}`,
      }),
      signal: AbortSignal.timeout(15_000),
    })
    const body = await r.json().catch(() => ({}))
    if (!r.ok || !body?.prompt_id) {
      return fail('error', `ComfyUI refused the workflow (HTTP ${r.status}).`, 'image failed')
    }
    promptId = body.prompt_id
  } catch (e) {
    return fail('error', `Could not queue the image: ${(e as Error).message}`, 'image failed')
  }

  // 4. wait for the result
  const deadline = started + (deps.timeoutMs ?? 300_000)
  let image: { filename: string; subfolder: string; type: string } | undefined
  try {
    while (!image) {
      if (now() > deadline || deps.signal?.aborted) {
        return fail('timeout', 'The image took too long and was abandoned.', 'image timed out')
      }
      await sleep(deps.pollMs ?? 1000)
      const r = await get(`/history/${encodeURIComponent(promptId)}`)
      const h = await r.json()
      const entry = h?.[promptId]
      if (!entry) continue
      if (entry.status?.status_str === 'error') {
        return fail(
          'error',
          'ComfyUI reported an error while generating the image.',
          'image failed'
        )
      }
      const outs = Object.values(entry.outputs ?? {}) as any[]
      image = outs.flatMap((o) => o?.images ?? [])[0]
      if (!image && entry.status?.completed) {
        return fail('error', 'ComfyUI finished without an image.', 'image failed')
      }
    }
    const qs = new URLSearchParams({
      filename: image.filename,
      subfolder: image.subfolder ?? '',
      type: image.type ?? 'temp',
    })
    const viewRes = await get(`/view?${qs}`, 30_000)
    const png = new Uint8Array(await viewRes.arrayBuffer())
    const saved = await deps.save(png)
    const seconds = Math.round((now() - started) / 100) / 10
    return {
      ok: true,
      content: JSON.stringify({
        status: 'ok',
        image_url: saved.url,
        width,
        height,
        steps,
        seed,
        seconds,
        note: 'The image is shown to the user under your answer automatically: do not paste it, its URL or any markdown image into your answer. Describe briefly what you asked for; you cannot see the image yourself unless you call analyze_image on it. If the user wants a video, do not stop here: call render_video next with this exact image_url as the shot image (add title and text if asked).',
      }),
      summary: `image ${width}×${height} in ${seconds} s`,
      artifact: { kind: 'image', url: saved.url, alt: prompt.slice(0, 120) },
    }
  } catch (e) {
    return fail('error', `Image generation failed: ${(e as Error).message}`, 'image failed')
  } finally {
    // give the card back to the chat model (ComfyUI keeps SDXL loaded otherwise)
    f(`${base}/free`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ unload_models: true, free_memory: true }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined)
  }
}
