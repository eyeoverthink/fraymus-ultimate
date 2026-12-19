/**
 * Fraymus Ultimate (stage 5, Duet): wires the Duet engine to NOMAD — the local Ollama (through the shared GPU lock),
 * the agent tools, the knowledge base, Docker, MQTT, MCP and the settings — and runs the scheduler.
 * Nothing runs unless the `duet.enabled` setting is on; it is checked on every tick.
 */
import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'
import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import KVStore from '#models/kv_store'
import { DockerService } from '#services/docker_service'
import { OllamaService } from '#services/ollama_service'
import { ContextWindowService } from '#services/context_window_service'
import { RagService } from '#services/rag_service'
import { LibrarySearchService } from '#services/library_search_service'
import { readGpuLock } from '#services/gpu_lock'
import { installedVisionModel, mediaTools } from '#services/agent_media_tools'
import type { KVStoreKey } from '../../types/kv_store.js'
import { RAG_DEFAULT_SCORE_THRESHOLD, RAG_DEFAULT_TOP_K } from '../../constants/ollama.js'
import { resolveMinFinalScore } from '../utils/rag_relevance.js'
import { estimateTokens } from '../utils/token_estimate.js'
import { creationPath } from '../utils/open_creation/path.js'
import type { SandboxDocker } from '../utils/agent_tools/python_sandbox.js'
import {
  agentMcpSetup,
  agentSystemPrompt,
  agentToolSchemas,
  availableToolNames,
  buildAgentTools,
  type AgentToolDeps,
} from '../utils/agent_tools/registry.js'
import { workspaceActive } from '../utils/agent_tools/sandbox_env.js'
import {
  buildMaestroContext,
  READ_SKILL_SCHEMA,
} from '../utils/agent_tools/maestro_skills.js'
import { LIST_CAPABILITIES_SCHEMA, addDiscoveryTools } from '../utils/agent_tools/skill_discovery.js'
import { gatewayChat, gatewayModel } from '../utils/duet/gateway.js'
import { permitsTool, type JobPolicy } from '../utils/duet/profiles.js'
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
    private rag: RagService,
    private windows: ContextWindowService
  ) {
    const duetContextWindow = (model: string) => this.windows.windowFor(model)
    this.engine = new DuetEngine({
      store: this.store,
      setting: (key) => KVStore.getValue(key as KVStoreKey),
      chatStream: async (req) =>
        req.gateway
          ? gatewayChat(req)
          : (this.ollama.chatStream({
              model: req.model,
              messages: req.messages as any,
              numCtx: req.numCtx,
              think: false,
              thinkingCapable: true,
              stream: true,
              signal: req.signal,
              ...(req.tools ? { tools: req.tools as any } : {}),
            }) as any),
      ask: async (model, prompt) => {
        const r = await this.ollama.chat({
          model,
          messages: [{ role: 'user', content: prompt }],
          think: false,
          thinkingCapable: true,
          // same window as the loaded model: a different num_ctx makes Ollama reload it, and a reload waits behind
          // every other client's requests on a shared Ollama (measured: >5 min queued vs 28 s)
          numCtx: await duetContextWindow(model),
          numPredict: 300,
          temperature: 0.2,
        } as any)
        return r.message.content ?? ''
      },
      // lock held only while a model call runs; never while waiting for an approval
      holdGpu: (holder) => this.ollama.holdGpu(holder),
      toolkit: (policy, model, prompt) => this.toolkit(policy, model, prompt),
      watchDeps: () => this.watchDeps(),
      notify: async (text) => {
        const topic = (await KVStore.getValue('duet.ntfyTopic')) as string | null
        return pushNotification(text, { url: process.env.NTFY_URL, topic })
      },
      numCtx: (model) => duetContextWindow(model),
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

  async toolkit(policy: JobPolicy, model: string, prompt: string): Promise<DuetToolkit> {
    if (policy.gatewayModel && gatewayModel(policy.profile) !== policy.gatewayModel)
      throw new Error('Gateway configuration changed. Submit a new job to confirm the model.')
    if ((await KVStore.getValue('ai.agentTools')) === false)
      return {
        tools: {},
        schemas: [],
        systemPrompt: 'Tools disabled. Answer from text only.',
        mcpReadOnly: {},
      }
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
          ? async (q) => {
              const hits = await library.search(q, 5)
              return hits.map((h) => h.title)
            }
          : undefined,
      },
    }
    if ((await KVStore.getValue('ai.runShell')) === true)
      deps.shell = { image: process.env.RUN_SHELL_IMAGE || undefined }
    deps.hardware = await this.hardwareDeps()
    const { config } = await loadMcpConfig()
    const mcpReadOnly = Object.fromEntries(
      Object.entries(config.servers).map(([k, v]) => [k, v.readOnly ?? []])
    )
    const allowed = (name: string) => permitsTool(policy, name, mcpReadOnly)
    if (allowed('generate_image')) {
      Object.assign(
        deps,
        mediaTools(
          this.ollama,
          policy.gatewayModel ? null : model,
          await installedVisionModel(this.ollama)
        )
      )
    }
    deps.approvals = true
    let names = availableToolNames(deps).filter(
      (name) => allowed(name) && (allowWeb || (name !== 'web_search' && name !== 'browse_url'))
    )
    if (creationPath() === 'host' && !policy.gatewayModel) {
      const numCtx = await this.windows.windowFor(model)
      const budget = numCtx - Math.min(2048, Math.floor(numCtx / 4))
      const fits = (kept: string[]) =>
        estimateTokens(`${DUET_PREFACE}\n\n${agentSystemPrompt(new Date(), { tools: kept })}`) +
          estimateTokens(JSON.stringify(agentToolSchemas(kept))) <=
        budget
      for (const drop of [
        (name: string) => name.startsWith('emulator_'),
        (name: string) => name.startsWith('browser_'),
        (name: string) => name.startsWith('orca_browser_'),
      ]) {
        if (fits(names)) break
        names = names.filter((name) => !drop(name))
      }
    }
    const all = buildAgentTools(deps)
    const tools = Object.fromEntries(names.map((n) => [n, all[n]]))
    for (const name of ['generate_image', 'analyze_image', 'generate_video']) {
      const run = tools[name]
      if (!run) continue
      tools[name] = async (args, ctx) => {
        const hold = await this.ollama.holdGpu('nomad-duet-media')
        try {
          return await run(args, ctx)
        } finally {
          await hold.release()
        }
      }
    }
    // Gateway jobs never receive thread history, workspace instructions, skill bodies or MCP catalogs automatically.
    const mcp =
      policy.mode === 'plan' || policy.profile === 'dot' || policy.gatewayModel
        ? null
        : await agentMcpSetup()
    const mcpTools = mcp?.tools.filter((t) => allowed(t.qualified)) ?? []
    for (const t of mcpTools) tools[t.qualified] = mcp!.handlers[t.qualified]
    const schemas: unknown[] = [
      ...agentToolSchemas(names),
      ...(mcp?.schemas.filter((s) => allowed(s.function.name)) ?? []),
    ]
    let context = ''
    if (workspaceActive()) {
      schemas.push(READ_SKILL_SCHEMA, LIST_CAPABILITIES_SCHEMA)
      addDiscoveryTools(tools, schemas)
      if (policy.gatewayModel)
        context =
          'Use read_skill for a user-requested @skill-name before acting. Each tool result requires human approval before execution.'
      else if (prompt) {
        const workspace = await buildMaestroContext(prompt, undefined, {
          tools: (schemas as any[]).map((x) => x?.function?.name).filter(Boolean),
        })
        context = workspace.system
      }
    }
    const systemPrompt = [
      DUET_PREFACE,
      agentSystemPrompt(new Date(), {
        tools: names,
        mcpTools,
        mcpDown: mcp?.down,
        vision: deps.vision ? 'helper' : 'none',
        visionModel: deps.vision?.visionModel,
      }),
      context,
    ].join('\n\n')
    return { tools, schemas, systemPrompt, mcpReadOnly }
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
      ollamaTags: async () => {
        const models = await this.ollama.getModels(false)
        return models.map((m) => m.name).sort()
      },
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
      await app.container.make(RagService),
      await app.container.make(ContextWindowService)
    ))()
  return instance
}
