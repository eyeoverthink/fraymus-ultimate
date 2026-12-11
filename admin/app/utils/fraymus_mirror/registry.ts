/**
 * FRAYMUS Mirror, Agent 1: Registry = Model Hub + inference (OpenAI-compatible, proxied to the local Ollama).
 * Honest: a model is only "runnable" when the local backend actually has it; with no backend the answer is
 * NOT CONNECTED, never a stub completion.
 */
import type { ReceiptChain } from './receipts.js'
import { textItem } from './receipts.js'
import type { Store } from './store.js'

export type Capability = 'run' | 'train'
export type CatalogModel = {
  id: string
  name: string
  kind: 'llm' | 'image' | 'video'
  capabilities: Capability[]
  /** Ollama tag prefixes that satisfy this entry when installed locally */
  match: string[]
}

export const CATALOG: CatalogModel[] = [
  { id: 'qwen4', name: 'Qwen4', kind: 'llm', capabilities: ['run', 'train'], match: ['qwen4'] },
  { id: 'qwen3.8-27b', name: 'Qwen3.8-27B', kind: 'llm', capabilities: ['run', 'train'], match: ['qwen3.8:27b', 'qwen3.8-27b'] },
  { id: 'gemma-4', name: 'Gemma 4', kind: 'llm', capabilities: ['run', 'train'], match: ['gemma4', 'gemma-4'] },
  { id: 'deepseek-v4', name: 'DeepSeek-V4', kind: 'llm', capabilities: ['run', 'train'], match: ['deepseek-v4'] },
  { id: 'kimi-k3', name: 'Kimi K3', kind: 'llm', capabilities: ['run', 'train'], match: ['kimi-k3'] },
  { id: 'glm-5.3', name: 'GLM-5.3', kind: 'llm', capabilities: ['run', 'train'], match: ['glm-5.3', 'glm5.3'] },
  { id: 'minimax-h3', name: 'MiniMax-H3', kind: 'llm', capabilities: ['run', 'train'], match: ['minimax-h3'] },
  { id: 'qwen-image-2.1', name: 'Qwen-Image-2.1', kind: 'image', capabilities: ['run', 'train'], match: ['qwen-image'] },
  { id: 'flux', name: 'FLUX', kind: 'image', capabilities: ['run', 'train'], match: ['flux'] },
  { id: 'z-image', name: 'Z-Image', kind: 'image', capabilities: ['run', 'train'], match: ['z-image', 'z_image'] },
  { id: 'wan', name: 'Wan', kind: 'video', capabilities: ['run', 'train'], match: ['wan'] },
]

export type FetchLike = (url: string, init?: any) => Promise<{ ok: boolean; status: number; json(): Promise<any>; body?: any; text(): Promise<string>; headers?: any }>
export type Backend = { status: 'CONNECTED'; url: string; models: string[] } | { status: 'NOT CONNECTED'; url: string; reason: string }

export class Registry {
  constructor(
    private store: Store,
    private chain: ReceiptChain,
    private fetchImpl: FetchLike = globalThis.fetch as any,
    readonly ollamaUrl = (process.env.FRAYMUS_MIRROR_OLLAMA_URL || process.env.OLLAMA_URL || 'http://nomad_ollama:11435').replace(/\/+$/, '')
  ) {}

  async backend(): Promise<Backend> {
    try {
      const r = await this.fetchImpl(`${this.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(3000) })
      if (!r.ok) return { status: 'NOT CONNECTED', url: this.ollamaUrl, reason: `HTTP ${r.status}` }
      const j = await r.json()
      return { status: 'CONNECTED', url: this.ollamaUrl, models: (j.models ?? []).map((m: any) => String(m.name)) }
    } catch (e) {
      return { status: 'NOT CONNECTED', url: this.ollamaUrl, reason: (e as Error).message }
    }
  }

  static installedTag(m: CatalogModel, tags: string[]): string | null {
    return tags.find((t) => m.match.some((p) => t.toLowerCase().startsWith(p))) ?? null
  }

  async catalog() {
    const b = await this.backend()
    const active = await this.store.get<{ id: string | null }>('active-model', { id: null })
    const tags = b.status === 'CONNECTED' ? b.models : []
    const known = CATALOG.map((m) => {
      const tag = Registry.installedTag(m, tags)
      return {
        ...m,
        installed: tag,
        runnable: m.kind === 'llm' && !!tag,
        active: active.id === m.id,
        state: tag ? 'installed' : b.status === 'CONNECTED' ? 'not installed locally' : 'NOT CONNECTED',
      }
    })
    const local = tags
      .filter((t) => !known.some((k) => k.installed === t))
      .map((t) => ({ id: t, name: t, kind: 'llm' as const, capabilities: ['run'] as Capability[], match: [t], installed: t, runnable: true, active: active.id === t, state: 'installed' }))
    return { backend: b, active: active.id, models: [...known, ...local] }
  }

  /** Set the Active Model (catalog id or an installed Ollama tag); logs a SHA-256 receipt. */
  async setActive(id: string) {
    const cat = await this.catalog()
    const m = cat.models.find((x) => x.id === id)
    if (!m) return { ok: false as const, error: `unknown model "${id}"` }
    await this.store.set('active-model', { id, at: new Date().toISOString() })
    const r = await this.chain.append('mirror:registry:set_active', [textItem(id)], [], `active model ${id}`, {
      installed: m.installed ?? 'no',
      backend: cat.backend.status,
    })
    return { ok: true as const, active: id, runnable: m.runnable, receipt: r.hash }
  }

  /** The Ollama tag a request for `model` (or the active model) resolves to, or null. */
  async resolve(model?: string): Promise<{ tag: string | null; backend: Backend }> {
    const cat = await this.catalog()
    const want = model || cat.active || ''
    const m = cat.models.find((x) => x.id === want || x.installed === want)
    return { tag: m?.runnable ? m.installed : null, backend: cat.backend }
  }

  /** GET /v1/models (OpenAI shape): only what can really run. */
  async openaiModels() {
    const cat = await this.catalog()
    if (cat.backend.status !== 'CONNECTED') return { status: 503, body: notConnected(cat.backend) }
    return {
      status: 200,
      body: {
        object: 'list',
        data: cat.models.filter((m) => m.runnable).map((m) => ({ id: m.id, object: 'model', created: 0, owned_by: 'fraymus-local', root: m.installed })),
      },
    }
  }

  /** POST /v1/chat/completions: proxied to Ollama's OpenAI-compatible endpoint. Returns the raw upstream response. */
  async chatCompletions(body: any) {
    const { tag, backend } = await this.resolve(body?.model)
    if (backend.status !== 'CONNECTED') return { status: 503, body: notConnected(backend) }
    if (!tag) return { status: 404, body: { error: { message: `model "${body?.model ?? '(active)'}" is not installed on the local backend`, type: 'model_not_found' } } }
    if (!Array.isArray(body?.messages) || !body.messages.length)
      return { status: 400, body: { error: { message: 'messages is required', type: 'invalid_request_error' } } }
    const upstream = await this.fetchImpl(`${this.ollamaUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, model: tag }),
    })
    const r = await this.chain.append('mirror:registry:chat_completion', [textItem(JSON.stringify(body.messages))], [], `model ${tag}`, {
      stream: !!body.stream,
      status: upstream.status,
    })
    return { status: upstream.status, upstream, receipt: r.hash }
  }
}

export const notConnected = (b: Backend) => ({
  error: { message: `NOT CONNECTED: no local inference backend reachable at ${b.url}${'reason' in b ? ` (${b.reason})` : ''}`, type: 'backend_not_connected' },
})
