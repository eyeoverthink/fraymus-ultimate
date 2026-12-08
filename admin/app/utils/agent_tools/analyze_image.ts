/**
 * Fraymus Ultimate (agent tools, stage 3): analyze_image. Lets a text model (qwen3:14b by default) look at an image
 * by asking the installed vision model (qwen3-vl:8b) about it through Ollama's /api/chat `images` array. The image
 * is one the user attached to this message ("upload:1") or one a tool made in this chat (its /api/agent-media/ URL).
 * Runs inside the chat turn's GPU lock.
 */
import type { ToolResult } from './agent_loop.js'

export type AnalyzeImageDeps = {
  visionModel: string
  /** base64 (no data: prefix) of the images attached to this message, in order */
  uploads: string[]
  /** load a generated image by its /api/agent-media/ URL, as base64; null when unknown */
  loadMedia?: (url: string) => Promise<string | null>
  /** one non-streaming chat call to the vision model; returns its answer text */
  ask: (
    model: string,
    question: string,
    imagesB64: string[],
    signal?: AbortSignal
  ) => Promise<string>
  signal?: AbortSignal
}

export async function analyzeImage(
  args: { image?: unknown; question?: unknown },
  deps: AnalyzeImageDeps
): Promise<ToolResult> {
  const ref = typeof args.image === 'string' ? args.image.trim() : ''
  const question =
    typeof args.question === 'string' && args.question.trim()
      ? args.question.trim().slice(0, 1000)
      : 'Describe this image in detail.'
  let b64: string | null = null
  const m = /^upload:(\d+)$/i.exec(ref)
  if (m) {
    b64 = deps.uploads[Number(m[1]) - 1] ?? null
  } else if (ref.startsWith('/api/agent-media/') && deps.loadMedia) {
    b64 = await deps.loadMedia(ref).catch(() => null)
  } else if (!ref && deps.uploads.length === 1) {
    b64 = deps.uploads[0]
  }
  if (!b64) {
    const known = deps.uploads.map((_, i) => `upload:${i + 1}`)
    return {
      ok: false,
      content: JSON.stringify({
        status: 'error',
        message: known.length
          ? `No image "${ref}". Images attached to this message: ${known.join(', ')}.`
          : 'No image is attached to this message. Ask the user to attach one.',
      }),
      summary: 'no such image',
    }
  }
  try {
    const reply = await deps.ask(deps.visionModel, question, [b64], deps.signal)
    const answer = reply.trim()
    return {
      ok: true,
      content: JSON.stringify({ status: 'ok', model: deps.visionModel, answer }),
      summary: `${deps.visionModel} looked at ${ref || 'the image'}`,
    }
  } catch (e) {
    return {
      ok: false,
      content: JSON.stringify({
        status: 'error',
        message: `The vision model failed: ${(e as Error).message}. Say you could not look at the image.`,
      }),
      summary: 'vision model failed',
    }
  }
}
