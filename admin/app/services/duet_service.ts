/**
 * Fraymus Ultimate (stage 5, Duet): wires the Duet engine to NOMAD — the local Ollama (through the shared GPU lock),
 * the agent tools, the knowledge base, Docker, MQTT, MCP and the settings — and runs the scheduler.
 * Watchers and proactive posts run only while the `duet.enabled` setting is on (checked on every tick); background
 * jobs the user asked for run either way.
 */
import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'
import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import KVStore from '#models/kv_store'
import { DockerService } from '#services/docker_service'
import { OllamaService } from '#services/ollama_service'
import { RagService } from '#services/rag_service'
import { LibrarySearchService } from '#services/library_search_service'
import { readGpuLock } from '#services/gpu_lock'
import type { KVStoreKey } from '../../types/kv_store.js'
import { RAG_DEFAULT_SCORE_THRESHOLD, RAG_DEFAULT_TOP_K } from '../../constants/ollama.js'
import { parseContextOverrides } from '../utils/context_window.js'
import { resolveMinFinalScore } from '../utils/rag_relevance.js'
import type { SandboxDocker } from '../utils/agent_tools/python_sandbox.js'
import {
  agentMcpSetup,
  agentSystemPrompt,
  agentToolSchemas,
  buildAgentTools,
  type AgentToolDeps,
  type AgentToolName,
} from '../utils/agent_tools/registry.js'
import { loadMcpConfig, mcpToolHandlers, qualifiedName } from '../utils/agent_tools/mcp_client.js'
import { hardwareBridge } from '../utils/agent_tools/hardware_bridge.js'
import { webSearch } from '../utils/agent_tools/web_search.js'
import { DuetEngine, type DuetToolkit } from '../utils/duet/engine.js'
import { DuetStore } from '../utils/duet/store.js'
import { pushNotification } from '../utils/duet/notify.js'
import type { WatchDeps } from '../utils/duet/watchers.js'

const TICK_MS = Number(process.env.DUET_TICK_MS) || 30_000

const DUET_PREFACE = [
  'You are Duet, the background side of this offline assistant. You work in an ongoing thread with the user and run',
  'multi-step jobs on your own. Some tools are high-stakes (shell commands, MQTT publishes, MCP tools that change things,',
  'anything that deletes or sends data off this machine): calling one pauses until the user approves it in the thread.',
  'If a call comes back denied or expired, do not retry it or try another way to do the same thing; say what you would',
  'have done. You cannot approve anything yourself. Keep thread replies short and plain.',
].join(' ')

const list = (v?: string) =>
  (v ?? '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean)

export class DuetService {
  readonly store = new DuetStore()
  readonly engine: DuetEngine
  private timer: NodeJS.Timeout | null = null

  constructor(
    private ollama: OllamaService,
    private docker: DockerService,
    private rag: RagService
  ) {
    this.engine = new DuetEngine({
      store: this.store,
      setting: (key) => KVStore.getValue(key as KVStoreKey),
      chatStream: (req) =>
        this.ollama.chatStream({
          model: req.model,
          messages: req.messages as any,
          numCtx: req.numCtx,
          think: false,
          thinkingCapable: true,
          stream: true,
          signal: req.signal,
          ...(req.tools ? { tools: req.tools as any } : {}),
        }) as any,
      ask: async (model, prompt) => {
        const r = await this.ollama.chat({
          model,
          messages: [{ role: 'user', content: prompt }],
          think: false,
          thinkingCapable: true,
          // same window as the loaded model: a different num_ctx makes Ollama reload it, and a reload waits behind
          // every other client's requests on a shared Ollama (measured: >5 min queued vs 28 s)
          numCtx: parseContextOverrides(process.env.NOMAD_CONTEXT_OVERRIDES)[model] ?? 8192,
          numPredict: 300,
          temperature: 0.2,
        } as any)
        return r.message.content ?? ''
      },
      // lock held only while a model call runs; never while waiting for an approval
      holdGpu: (holder) => this.ollama.holdGpu(holder),
      toolkit: () => this.toolkit(),
      watchDeps: () => this.watchDeps(),
      notify: async (text) => {
        const topic = (await KVStore.getValue('duet.ntfyTopic')) as string | null
        return pushNotification(text, { url: process.env.NTFY_URL, topic })
      },
      numCtx: (model) => parseContextOverrides(process.env.NOMAD_CONTEXT_OVERRIDES)[model] ?? 8192,
      log: (m) => logger.info(`[Duet] ${m}`),
    })
  }

  private async hardwareDeps() {
    if (process.env.HARDWARE_BRIDGE !== '1') return undefined
    return {
      mqttUrl: process.env.MQTT_URL || undefined,
      publishPrefixes: list(process.env.MQTT_PUBLISH_PREFIXES),
      serialDevices: list(process.env.SERIAL_DEVICES),
    }
  }

  async toolkit(): Promise<DuetToolkit> {
    const allowWeb = (await KVStore.getValue('duet.allowWeb')) === true
    const ragOn = ((await KVStore.getValue('rag.enabled')) ?? true) !== false
    const libraryOn = ((await KVStore.getValue('library.groundAnswers')) ?? true) !== false
    const library = new LibrarySearchService()
    const deps: AgentToolDeps = {
      searxngUrl: process.env.SEARXNG_URL,
      browseUrl: process.env.BROWSE_URL,
      sandboxImage: process.env.PYTHON_SANDBOX_IMAGE,
      docker: (this.docker.docker as unknown as SandboxDocker) ?? null,
      knowledgeBase: {
        timeoutMs: 10_000,
        searchDocuments: ragOn
          ? async (q) =>
              this.rag.searchSimilarDocuments(
                q,
                RAG_DEFAULT_TOP_K,
                RAG_DEFAULT_SCORE_THRESHOLD,
                undefined,
                undefined,
                await resolveMinFinalScore()
              )
          : undefined,
        libraryPage: libraryOn ? (q) => library.ground(q) : undefined,
        libraryTitles: libraryOn
          ? async (q) => (await library.search(q, 5)).map((h) => h.title)
          : undefined,
      },
    }
    if ((await KVStore.getValue('ai.runShell')) === true)
      deps.shell = { image: process.env.RUN_SHELL_IMAGE || undefined }
    deps.hardware = await this.hardwareDeps()
    const names: AgentToolName[] = [
      'query_knowledge_base',
      'execute_python',
      ...(allowWeb ? (['web_search', 'browse_url'] as const) : []),
      ...(deps.shell ? (['run_shell'] as const) : []),
      ...(deps.hardware ? (['hardware_bridge'] as const) : []),
    ]
    const all = buildAgentTools(deps)
    const tools = Object.fromEntries(names.map((n) => [n, all[n]]))
    const mcp = await agentMcpSetup()
    Object.assign(tools, mcp.handlers)
    const { config } = await loadMcpConfig()
    const mcpReadOnly = Object.fromEntries(
      Object.entries(config.servers).map(([k, v]) => [k, v.readOnly ?? []])
    )
    const systemPrompt = `${DUET_PREFACE}\n\n${agentSystemPrompt(new Date(), {
      tools: names,
      mcpTools: mcp.tools,
      mcpDown: mcp.down,
    } as any)}`
    return {
      tools,
      schemas: [...agentToolSchemas(names), ...mcp.schemas],
      systemPrompt,
      mcpReadOnly,
    }
  }

  async watchDeps(): Promise<WatchDeps> {
    const kbDir = path.resolve(process.cwd(), RagService.UPLOADS_STORAGE_PATH)
    const lockPath = ((await KVStore.getValue('ai.gpuLockPath')) as string | null)?.trim()
    const allowWeb = (await KVStore.getValue('duet.allowWeb')) === true
    const saved = ((await KVStore.getValue('duet.savedQueries')) as string | null) ?? ''
    const hw = await this.hardwareDeps()
    return {
      // list only; the watcher never changes the knowledge base
      listKb: async () => {
        const names = await readdir(kbDir).catch(() => [] as string[])
        const out = []
        for (const n of names.slice(0, 500)) {
          const s = await stat(path.join(kbDir, n)).catch(() => null)
          if (s?.isFile()) out.push({ name: n, size: s.size })
        }
        return out
      },
      ollamaTags: async () => (await this.ollama.getModels(false)).map((m) => m.name).sort(),
      gpuLock: lockPath
        ? async () => {
            const s = await readGpuLock(lockPath)
            return { held: !!s.held, stale: !!(s as any).stale, holder: (s as any).holder ?? null }
          }
        : undefined,
      containers: async () => {
        const all = await this.docker.docker.listContainers({ all: true })
        return all
          .map((c: any) => ({
            name: String(c.Names?.[0] ?? '').replace(/^\//, ''),
            state: String(c.State ?? ''),
            health:
              /\((healthy|unhealthy|health: starting)\)/.exec(String(c.Status ?? ''))?.[1] ?? '',
          }))
          .filter((c) => /^(nomad|fraymus)_/.test(c.name))
          .sort((a, b) => a.name.localeCompare(b.name))
      },
      savedQueries: allowWeb
        ? saved
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean)
        : [],
      search: allowWeb
        ? async (q) => {
            const r = await webSearch(q, { baseUrl: process.env.SEARXNG_URL })
            if (r.status !== 'ok') throw new Error(r.status)
            return (JSON.parse(r.content).results ?? []).map((x: any) => String(x.url))
          }
        : undefined,
      mcpReadOnlyCalls: async () => {
        const { config } = await loadMcpConfig()
        const out: Array<{ key: string; text: string }> = []
        const servers = Object.entries(config.servers).filter(([, v]) => v.readOnly?.length)
        if (!servers.length) return out
        const mcp = await agentMcpSetup()
        const handlers = mcpToolHandlers(config, mcp.tools)
        for (const [srv, v] of servers) {
          for (const tool of v.readOnly ?? []) {
            const h = handlers[qualifiedName(srv, tool)]
            if (!h) {
              out.push({ key: `${srv}.${tool}`, text: 'not available' })
              continue
            }
            const r = await h({}, { signal: AbortSignal.timeout(15_000) })
            out.push({ key: `${srv}.${tool}`, text: r.ok ? r.content : `error: ${r.summary}` })
          }
        }
        return out
      },
      mqttMessages: hw
        ? async () => {
            const r = await hardwareBridge(
              { action: 'mqtt_subscribe', topic: 'nomad/#', wait_ms: 3000, max_messages: 20 },
              hw
            )
            const body = JSON.parse(r.content)
            if (body.status === 'unavailable') return { available: false, messages: [] }
            if (!r.ok) return null
            return { available: true, messages: body.messages ?? [] }
          }
        : undefined,
    }
  }

  async start() {
    if (this.timer) return
    try {
      const n = await this.engine.recover()
      if (n) logger.info(`[Duet] resuming ${n} job(s) after restart`)
    } catch (e) {
      logger.warn(`[Duet] recovery failed: ${(e as Error).message}`)
    }
    const tick = async () => {
      try {
        await this.engine.tick()
      } catch (e) {
        logger.warn(`[Duet] tick failed: ${(e as Error).message}`)
      }
    }
    this.timer = setInterval(tick, TICK_MS)
    this.timer.unref?.()
    setTimeout(tick, 5000).unref?.()
  }
}

let instance: Promise<DuetService> | null = null
export function duetService(): Promise<DuetService> {
  instance ??= (async () =>
    new DuetService(
      await app.container.make(OllamaService),
      await app.container.make(DockerService),
      await app.container.make(RagService)
    ))()
  return instance
}
