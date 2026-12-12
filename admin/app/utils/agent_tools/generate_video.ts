import { execFile } from 'node:child_process'
import { createHash, randomInt } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { promisify } from 'node:util'
import { saveMedia } from '../agent_media.js'
import type { ToolResult } from './agent_loop.js'

export type MotionConfig = {
  baseUrl: string
  workflowFile: string
  unloadOllama?: () => Promise<unknown>
  fetchImpl?: typeof fetch
  pollMs?: number
  dir?: string
}

export const motionSchema = {
  type: 'function',
  function: {
    name: 'generate_video',
    description:
      'Generate a moving shot with the operator-configured ComfyUI video model. Describe subject action, scene, camera move and lighting. Returns an MP4, not editable stills.',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', maxLength: 2000 },
        seed: { type: 'integer', minimum: 0, maximum: 2147483647 },
      },
      required: ['prompt'],
    },
  },
}

// Substitute typed inputs, never interpolate JSON or accept a graph, paths or node IDs from the model.
export function motionGraph(template: string, prompt: string, seed: number) {
  const graph = JSON.parse(template)
  if (!graph || typeof graph !== 'object' || Array.isArray(graph))
    throw new Error('Not an API graph')
  let text = false
  let seeded = false
  for (const node of Object.values(graph) as {
    inputs: Record<string, unknown>
    class_type: string
  }[]) {
    if (!node.inputs || !node.class_type) throw new Error('Invalid node')
    if (node.inputs.text === '{{prompt}}') {
      node.inputs.text = prompt
      text = true
    }
    for (const field of ['seed', 'noise_seed']) {
      if (node.inputs[field] !== '{{seed}}') continue
      node.inputs[field] = seed
      seeded = true
    }
  }
  if (!text || !seeded) throw new Error('Missing video workflow placeholders')
  return graph
}

const fail = (message: string): ToolResult => ({
  ok: false,
  content: JSON.stringify({ status: 'error', message }),
  summary: message,
})

type OutputFile = { filename: string; subfolder?: string; type?: string }
type HistoryEntry = {
  status?: { status_str?: string; completed?: boolean }
  outputs?: Record<string, { videos?: OutputFile[]; gifs?: OutputFile[]; images?: OutputFile[] }>
}

export async function generateVideo(
  args: Record<string, unknown>,
  config: MotionConfig,
  abort?: AbortSignal
): Promise<ToolResult> {
  const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : ''
  const seed = args.seed ?? randomInt(2 ** 31)
  if (
    !prompt ||
    prompt.length > 2000 ||
    typeof seed !== 'number' ||
    !Number.isInteger(seed) ||
    seed < 0 ||
    seed >= 2 ** 31
  )
    return fail('Invalid video prompt or seed')
  const deadline = AbortSignal.timeout(900_000)
  const signal = abort ? AbortSignal.any([deadline, abort]) : deadline
  const base = config.baseUrl.replace(/\/+$/, '')
  const request = config.fetchImpl ?? fetch
  const call = async (path: string, body?: unknown) => {
    const response = await request(base + path, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
      redirect: 'error',
      ...(body
        ? {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    })
    if (!response.ok) throw new Error('ComfyUI request failed')
    return response
  }
  let graph
  try {
    graph = motionGraph(await readFile(config.workflowFile, 'utf8'), prompt, seed)
  } catch {
    return fail(
      'Video workflow unavailable: check the server API graph and prompt/seed placeholders.'
    )
  }
  let temp: string | undefined
  let completed = false
  try {
    const queueResponse = await call('/queue')
    const queue = (await queueResponse.json()) as {
      queue_running?: unknown[]
      queue_pending?: unknown[]
    }
    if (queue.queue_running?.length || queue.queue_pending?.length) return fail('ComfyUI GPU busy')
    await config.unloadOllama?.()
    const submitted = await call('/prompt', { prompt: graph })
    const { prompt_id: id } = (await submitted.json()) as {
      prompt_id?: string
    }
    if (typeof id !== 'string' || !id) return fail('ComfyUI rejected the video workflow')
    let entry: HistoryEntry | undefined
    do {
      await wait(config.pollMs ?? 2000, undefined, { signal })
      const response = await call(`/history/${encodeURIComponent(id)}`)
      const history = (await response.json()) as Record<string, HistoryEntry>
      entry = history[id]
      if (entry?.status?.status_str === 'error') return fail('ComfyUI failed to generate motion')
    } while (!entry?.status?.completed)
    completed = true
    const outputs = Object.values(entry.outputs ?? {})
    const video = outputs
      .flatMap((o) => [...(o.videos ?? []), ...(o.gifs ?? []), ...(o.images ?? [])])
      .find((v) => v.filename?.toLowerCase().endsWith('.mp4'))
    if (!video) return fail('Workflow finished without an MP4')
    const query = new URLSearchParams({
      filename: video.filename,
      subfolder: video.subfolder ?? '',
      type: video.type ?? 'output',
    })
    const view = await call(`/view?${query}`)
    const reader = view.body?.getReader()
    if (!reader) return fail('Missing video data')
    const chunks: Uint8Array[] = []
    let size = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 64 * 1024 * 1024) {
        await reader.cancel()
        return fail('Video exceeds 64 MiB')
      }
      chunks.push(value)
    }
    const bytes = Buffer.concat(chunks)
    if (bytes.toString('ascii', 4, 8) !== 'ftyp') return fail('Output is not MP4')
    temp = await mkdtemp(join(tmpdir(), 'duet-motion-'))
    const file = join(temp, 'motion.mp4')
    await writeFile(file, bytes)
    const { stdout } = await promisify(execFile)(
      'ffprobe',
      [
        '-v',
        'error',
        '-protocol_whitelist',
        'file',
        '-f',
        'mov',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=codec_name,width,height,duration,nb_frames',
        '-of',
        'json',
        file,
      ],
      { signal, timeout: 10000, windowsHide: true }
    )
    const [info] = JSON.parse(stdout).streams
    if (
      info?.codec_name !== 'h264' ||
      !(Number(info.nb_frames) > 1) ||
      !(Number(info.duration) > 0)
    )
      return fail('Workflow must export an H.264 MP4 with multiple frames')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    signal.throwIfAborted()
    const saved = await saveMedia(bytes, 'mp4', config.dir)
    return {
      ok: true,
      content: JSON.stringify({ status: 'ok', video_url: saved.url, seed, sha256, ...info }),
      summary: `Generated ${info.width}×${info.height} MP4 · seed ${seed} · SHA-256 ${sha256}`,
      artifact: { kind: 'video', url: saved.url, alt: 'Generated shot' },
    }
  } catch {
    return fail(
      signal.aborted
        ? 'Stopped waiting; ComfyUI may still finish its queued job.'
        : 'Video generation failed. Check ComfyUI workflow, output and ffprobe.'
    )
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true }).catch(() => {})
    if (completed)
      await request(`${base}/free`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ unload_models: true, free_memory: true }),
        signal: AbortSignal.timeout(10000),
      }).catch(() => {})
  }
}
