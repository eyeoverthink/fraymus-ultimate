import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { OllamaService } from '#services/ollama_service'
import { mediaAsset, mediaDir, saveMedia } from '../utils/agent_media.js'
import type { AgentToolDeps } from '../utils/agent_tools/registry.js'

export async function installedVisionModel(ollama: OllamaService): Promise<string | null> {
  const name = (process.env.AGENT_VISION_MODEL ?? 'qwen3-vl:8b').trim()
  if (!name) return null
  try {
    const installed = await ollama.getModels()
    if (!installed.some((m) => m.name === name)) return null
    const caps = await ollama.getModelCapabilities(name)
    return caps.vision === 'supported' ? name : null
  } catch {
    return null
  }
}

export function mediaTools(
  ollama: OllamaService,
  chatModel: string | null,
  visionModel: string | null,
  uploads: string[] = []
): Pick<AgentToolDeps, 'image' | 'speech' | 'vision' | 'video' | 'motion' | 'uploads'> {
  const deps: ReturnType<typeof mediaTools> = { video: process.env.AGENT_VIDEO === '1', uploads }
  if (process.env.COMFY_URL) {
    deps.image = {
      baseUrl: process.env.COMFY_URL,
      checkpoint: process.env.COMFY_CHECKPOINT || undefined,
      save: (png) => saveMedia(png, 'png'),
      unloadOllama: chatModel ? () => ollama.unloadModel(chatModel) : undefined,
    }
    if (deps.video && process.env.COMFY_VIDEO_WORKFLOW) {
      deps.motion = {
        baseUrl: process.env.COMFY_URL,
        workflowFile: process.env.COMFY_VIDEO_WORKFLOW,
        unloadOllama: deps.image.unloadOllama,
      }
    }
  }
  if (process.env.VOICE_URL)
    deps.speech = { baseUrl: process.env.VOICE_URL, save: (wav) => saveMedia(wav, 'wav') }
  if (visionModel) {
    deps.vision = {
      visionModel,
      uploads,
      loadMedia: async (url) => {
        const name = mediaAsset(url, 'image')
        return name ? readFile(join(mediaDir(), name), 'base64') : null
      },
      ask: async (model, question, imagesB64, signal) => {
        const r = await ollama.chat({
          model,
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: question },
                ...imagesB64.map((b) => ({
                  type: 'image_url' as const,
                  image_url: { url: `data:image/png;base64,${b}` },
                })),
              ],
            },
          ],
          think: false,
          thinkingCapable: true,
          numCtx: 8192,
          numPredict: 1024,
          signal,
        })
        return r.message.content
      },
    }
  }
  return deps
}
