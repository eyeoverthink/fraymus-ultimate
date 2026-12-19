/**
 * Fraymus Ultimate (agent tools): the tools offered to the model, their handlers, and the system prompt that tells
 * the model about them.
 *
 * The prompt names only tools that are wired up here. Anything from the wider plan that is not built yet is listed
 * as not available, so the model never claims a search, a page, a run or an image it did not make.
 */
import type { ToolHandler } from './agent_loop.js'
import { webSearch, type WebSearchOptions } from './web_search.js'
import { executePython, type SandboxDocker } from './python_sandbox.js'
import { browseUrl } from './browse_url.js'
import { queryKnowledgeBase, type KnowledgeBaseDeps } from './knowledge_base.js'
import { generateImage, type GenerateImageDeps } from './generate_image.js'
import { synthesizeAudioTool } from './voice.js'
import { analyzeImage, type AnalyzeImageDeps } from './analyze_image.js'
import { renderVideo, videoSchema, videoChain } from './render_video.js'
import { withAutoChain, type ChainSpec } from './auto_chain.js'
import { generateVideo, motionSchema, type MotionConfig } from './generate_video.js'
import { runShell } from './run_shell.js'
import { describeSandbox, workspaceGuide } from './sandbox_env.js'
import { hardwareBridge, type BridgeDeps } from './hardware_bridge.js'
import {
  chatHostToolNames,
  creationPath,
  hostCreationHandlers,
  hostPromptLines,
  hostToolSchemas,
} from '../open_creation/index.js'
import {
  discoverMcp,
  loadMcpConfig,
  mcpToolHandlers,
  mcpToolSchemas,
  type McpDiscovery,
  type McpTool,
} from './mcp_client.js'

/** The four tools that need nothing but NOMAD's own containers (stages 1 and 2). */
export const AGENT_TOOL_NAMES = [
  'web_search',
  'browse_url',
  'query_knowledge_base',
  'execute_python',
] as const

/** Stage 3: tools that depend on something on this machine being there (ComfyUI, the voice service, a vision model). */
export const MEDIA_TOOL_NAMES = [
  'generate_image',
  'synthesize_audio',
  'analyze_image',
  'render_video',
  'generate_video',
] as const

/** Stage 4: the shell sandbox (off unless ai.runShell is on) and the hardware bridge (when HARDWARE_BRIDGE=1). */
export const SYSTEM_TOOL_NAMES = ['run_shell', 'hardware_bridge'] as const

export type AgentToolName =
  | (typeof AGENT_TOOL_NAMES)[number]
  | (typeof MEDIA_TOOL_NAMES)[number]
  | (typeof SYSTEM_TOOL_NAMES)[number]

/** Ollama native `tools` field (OpenAI function schema). */
export const AGENT_TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'web_search',
      description:
        'Search the live web through the local SearXNG search engine. Use it for anything current or recent: news, ' +
        "today's events, prices, releases, documentation, or facts you are unsure of. Returns titles, URLs and " +
        'snippets; open a result with browse_url to read it.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'The search query, as you would type it into a search engine.',
          },
          category: {
            type: 'string',
            enum: ['general', 'news', 'it', 'science'],
            description: "Optional. 'news' for news stories; default general.",
          },
          time_range: {
            type: 'string',
            enum: ['day', 'week', 'month', 'year'],
            description: 'Optional. Only results from this recent period.',
          },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browse_url',
      description:
        'Open one public web page (http or https) and get its main text as Markdown, with its title and final URL. ' +
        'Use it to read a search result or a page the user names. Private and local addresses are refused.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'The full URL, starting with http:// or https://.' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'query_knowledge_base',
      description:
        "Search this server's offline library (Wikipedia, reference and how-to books) and the user's own " +
        'knowledge base documents. Works with no internet. Use it for encyclopedic, medical, repair, survival or ' +
        "how-to questions and anything about the user's documents. Returns passages with their sources.",
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'What to look up, in a few specific words.' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'execute_python',
      description:
        'Run Python 3 code in a sandbox (no network, no files kept, 20 second limit, standard library only) and get ' +
        'its stdout, stderr and exit code. Use it for any calculation beyond simple mental arithmetic, data processing, ' +
        'or checking that code works. Always print() the result you need.',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string', description: 'Complete Python 3 source code to run.' },
        },
        required: ['code'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'generate_image',
      description:
        'Make a picture from a text description with the local image generator (Stable Diffusion XL on this machine). ' +
        'Works offline. The image is shown to the user under your answer. Write the prompt in English as a visual ' +
        'description: subject, setting, style, lighting.',
      parameters: {
        type: 'object',
        properties: {
          prompt: {
            type: 'string',
            description: 'What the picture shows, as a visual description.',
          },
          negative_prompt: {
            type: 'string',
            description: 'Optional. Things to avoid in the picture.',
          },
          width: { type: 'integer', description: 'Optional, 512 to 1344 (default 1024).' },
          height: { type: 'integer', description: 'Optional, 512 to 1344 (default 1024).' },
          seed: {
            type: 'integer',
            description: 'Reuse a seed to reproduce a shot with identical settings.',
          },
          steps: { type: 'integer', minimum: 10, maximum: 40 },
        },
        required: ['prompt'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'synthesize_audio',
      description:
        'Read a text aloud with the local text-to-speech voice (Kokoro, Piper as fallback). Works offline. A player ' +
        'is shown to the user under your answer. Use it when the user asks to hear something spoken.',
      parameters: {
        type: 'object',
        properties: {
          text: {
            type: 'string',
            description: 'The exact words to speak (up to about 2000 characters).',
          },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'analyze_image',
      description:
        'Look at an image with the local vision model and answer a question about it. image is "upload:1" for the ' +
        "first image the user attached to this message (upload:2 for the second), or a generated image's " +
        '/api/agent-media/ URL.',
      parameters: {
        type: 'object',
        properties: {
          image: {
            type: 'string',
            description: 'upload:N, or an /api/agent-media/ URL from this chat.',
          },
          question: { type: 'string', description: 'What to find out about the image.' },
        },
        required: ['image'],
      },
    },
  },
  videoSchema,
  motionSchema,
  {
    type: 'function',
    function: {
      name: 'run_shell',
      description:
        'Run a POSIX shell command in a throwaway sandbox container (Debian, Python 3, coreutils; no network, ' +
        "read-only system, empty /work scratch folder, 30 s limit). It cannot see the user's files or this server. " +
        'Every command is logged with a sha256 receipt.',
      parameters: {
        type: 'object',
        properties: { command: { type: 'string', description: 'The shell command (sh -c).' } },
        required: ['command'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'hardware_bridge',
      description:
        'Reach hardware on this network. action "detect" reports whether an MQTT broker and serial devices are ' +
        'present; "serial_list" lists serial ports; "mqtt_subscribe" listens on a topic for a few seconds; ' +
        '"mqtt_publish" sends a message (only to allowed topics). Call detect before claiming any device exists.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['detect', 'serial_list', 'mqtt_subscribe', 'mqtt_publish'],
          },
          topic: {
            type: 'string',
            description: 'MQTT topic (subscribe may use + and # wildcards).',
          },
          payload: { type: 'string', description: 'mqtt_publish: the message.' },
          wait_ms: {
            type: 'number',
            description: 'mqtt_subscribe: how long to listen, up to 10000.',
          },
        },
        required: ['action'],
      },
    },
  },
]

/** Stage 3: the schemas for exactly the tools offered in this chat. */
export function agentToolSchemas(names: readonly string[]) {
  const host = new Map(hostToolSchemas().map((schema) => [schema.function.name, schema]))
  const base = AGENT_TOOL_SCHEMAS.filter((schema) => names.includes(schema.function.name)).map(
    (schema) => host.get(schema.function.name) ?? schema
  )
  const have = new Set(base.map((schema) => schema.function.name))
  const extra = hostToolSchemas().filter(
    (schema) => names.includes(schema.function.name) && !have.has(schema.function.name)
  )
  return [...base, ...extra]
}

export type AgentToolDeps = {
  searxngUrl?: string
  fetchImpl?: WebSearchOptions['fetchImpl']
  docker: SandboxDocker | null
  sandboxImage?: string
  browseUrl?: string
  knowledgeBase?: KnowledgeBaseDeps
  /** Stage 3: each present only when its backend is there; absent means the tool is not offered. */
  image?: Omit<GenerateImageDeps, 'signal'>
  speech?: { baseUrl?: string; save: (wav: Uint8Array) => Promise<{ url: string }> }
  vision?: Omit<AnalyzeImageDeps, 'signal'>
  video?: boolean
  motion?: MotionConfig
  /** Stage 4: present only when the setting / env turns the tool on. */
  shell?: { image?: string; receiptsDir?: string }
  hardware?: BridgeDeps
  /** Duet's approval gate is present. Plain chats leave this off and do not see grant-required tools. */
  approvals?: boolean
  /** Base64 images attached to this message. upload:1 is the first. */
  uploads?: string[]
}

/** The tool names a chat gets with these dependencies. */
export function availableToolNames(
  deps: Pick<
    AgentToolDeps,
    'image' | 'speech' | 'vision' | 'video' | 'motion' | 'shell' | 'hardware' | 'approvals'
  >
): string[] {
  const host = creationPath() === 'host'
  const hostNames = host ? chatHostToolNames(process.env, Boolean(deps.approvals)) : []
  const hostCanDraw = hostNames.includes('generate_image')
  return [
    ...AGENT_TOOL_NAMES,
    ...hostNames,
    ...(!host && deps.image ? (['generate_image'] as const) : []),
    ...(deps.speech ? (['synthesize_audio'] as const) : []),
    ...(deps.vision ? (['analyze_image'] as const) : []),
    ...(deps.video && (!host || hostCanDraw) ? (['render_video'] as const) : []),
    ...(!host && deps.motion ? (['generate_video'] as const) : []),
    ...(deps.shell ? (['run_shell'] as const) : []),
    ...(deps.hardware ? (['hardware_bridge'] as const) : []),
  ]
}

export function buildAgentTools(deps: AgentToolDeps): Record<string, ToolHandler> {
  const tools: Record<string, ToolHandler> = {
    web_search: (args, ctx) =>
      webSearch(String(args.query ?? ''), {
        baseUrl: deps.searxngUrl,
        fetchImpl: deps.fetchImpl,
        signal: ctx.signal,
        category: typeof args.category === 'string' ? args.category : undefined,
        timeRange: typeof args.time_range === 'string' ? args.time_range : undefined,
      }),
    browse_url: (args, ctx) =>
      browseUrl(String(args.url ?? ''), {
        baseUrl: deps.browseUrl,
        fetchImpl: deps.fetchImpl as any,
        signal: ctx.signal,
      }),
    query_knowledge_base: (args) =>
      queryKnowledgeBase(String(args.query ?? ''), deps.knowledgeBase ?? {}),
    execute_python: (args, ctx) =>
      executePython(String(args.code ?? ''), {
        docker: deps.docker,
        image: deps.sandboxImage,
        signal: ctx.signal,
      }),
  }
  if (creationPath() === 'host') {
    Object.assign(
      tools,
      hostCreationHandlers(process.env, Boolean(deps.approvals), { uploads: deps.uploads ?? deps.vision?.uploads })
    )
  }
  else if (deps.image) {
    const image = deps.image
    tools.generate_image = (args, ctx) => generateImage(args, { ...image, signal: ctx.signal })
  }
  if (deps.speech) {
    const speech = deps.speech
    tools.synthesize_audio = (args, ctx) =>
      synthesizeAudioTool(args, { ...speech, signal: ctx.signal })
  }
  if (deps.vision) {
    const vision = deps.vision
    tools.analyze_image = (args, ctx) => analyzeImage(args, { ...vision, signal: ctx.signal })
  }
  if (deps.video && (creationPath() !== 'host' || Boolean(tools.generate_image))) {
    tools.render_video = (args, ctx) => renderVideo(args, ctx.signal)
  }
  const motion = deps.motion
  if (motion && creationPath() !== 'host') tools.generate_video = (args, ctx) => generateVideo(args, motion, ctx.signal)
  if (deps.shell) {
    const shell = deps.shell
    tools.run_shell = (args, ctx) =>
      runShell(String(args.command ?? ''), { docker: deps.docker, ...shell, signal: ctx.signal })
  }
  if (deps.hardware) {
    const hw = deps.hardware
    tools.hardware_bridge = (args) => hardwareBridge(args, hw)
  }
  // Tools that fetch their own missing inputs from a provider tool (AGENT_AUTOCHAIN=0 turns this off).
  for (const [name, spec] of Object.entries(CHAIN_SPECS)) {
    const handler = tools[name]
    if (handler) tools[name] = withAutoChain(handler, spec, tools)
  }
  return tools
}

/** Tools with auto-chain dependencies. To add one, export a ChainSpec from the tool's file and list it here. */
export const CHAIN_SPECS: Record<string, ChainSpec> = { render_video: videoChain }

export type PromptOptions = {
  /** the tools offered in this chat (default: the four base tools) */
  tools?: readonly string[]
  /** 'direct': the chosen model sees images itself; 'helper': analyze_image asks the vision model; 'none' */
  vision?: 'direct' | 'helper' | 'none'
  visionModel?: string
  /** images attached to this message */
  uploads?: number
  /** Stage 4: MCP tools offered in this chat, and configured servers that are down. */
  mcpTools?: Pick<McpTool, 'server' | 'name' | 'qualified' | 'description'>[]
  mcpDown?: Array<{ name: string; reason?: string }>
}

/**
 * The system prompt for a chat with tools on. Adapted from Vaughn's NOMAD.md draft. Lists exactly the tools offered
 * in this chat, and names everything else as not available, so the model never claims a search, a page, a run, an
 * image or a sound it did not make.
 */
export function agentSystemPrompt(now: Date = new Date(), opts: PromptOptions = {}): string {
  const today = now.toISOString().slice(0, 10)
  const tools = opts.tools ?? AGENT_TOOL_NAMES
  const vision = opts.vision ?? 'none'
  const lines: Record<string, string> = {
    web_search:
      'web_search(query, category?, time_range?): live web search through the local SearXNG engine. Use it whenever the answer depends on current or recent information (news, today, prices, versions, documentation) or on a fact you are not sure of. Do not say you lack real-time data; search instead.',
    browse_url:
      'browse_url(url): opens one public web page and returns its text as Markdown. Use it to read a search result or a page the user gives you before stating what it says.',
    query_knowledge_base:
      "query_knowledge_base(query): searches the offline library (Wikipedia and reference books) and the user's documents. Works with no internet; use it first for encyclopedic, medical, repair and how-to questions.",
    execute_python:
      'execute_python(code): runs Python 3 in a sandbox (no network, standard library, 20 s limit). Use it for calculations, data work and checking code. print() what you need.',
    generate_image:
      'generate_image(prompt, negative_prompt?, width?, height?): makes a picture with Stable Diffusion XL on this machine, offline. The picture appears under your answer by itself; do not paste its URL or invent what it looks like in detail.',
    synthesize_audio:
      'synthesize_audio(text): reads text aloud with the local voice (Kokoro, or Piper), offline. A player appears under your answer by itself.',
    render_video:
      'render_video(prompt?, text?, title?, seconds?, format?, shots?): makes the whole MP4 in one call and draws the pictures itself from your prompts (up to 4 different ones). title shows on the whole video, text is a caption. Do not call generate_image first and never make up image URLs. Leave audio out unless you have a synthesize_audio URL.',
    generate_video:
      'generate_video(prompt, seed?): create one moving shot with the configured ComfyUI workflow. Describe action, framing and camera movement. Return only verified results.',
    analyze_image: `analyze_image(image, question?): asks the local vision model (${opts.visionModel ?? 'vision model'}) about an image: "upload:1" for the first image attached to this message, or a generated image's /api/agent-media/ URL. Call it before saying anything about what an image shows.`,
  }
  lines.run_shell = workspaceGuide()
    ? `run_shell(command): runs a shell command in a sandbox container (${describeSandbox()}; Debian with Python, Playwright + Chromium, ffmpeg, Piper TTS, faster-whisper, Node + npm + vite, vercel, git, gh). It cannot see this server, its databases or Docker; each run gets a sha256 receipt you can quote.${workspaceGuide()}`
    : "run_shell(command): runs a shell command in a throwaway sandbox container (no network, empty /work, 30 s). It cannot see the user's files or this server; each run gets a sha256 receipt you can quote."
  if (workspaceGuide() && lines.execute_python)
    lines.execute_python = `execute_python(code): runs Python 3 in the same sandbox (${describeSandbox()}); packages you installed into /work/tools/pylibs import normally. print() what you need.`
  lines.hardware_bridge =
    'hardware_bridge(action, ...): MQTT and serial. Call action "detect" first; report exactly what it finds, including "nothing present".'
  if (creationPath() === 'host') Object.assign(lines, hostPromptLines())
  const mcpTools = opts.mcpTools ?? []
  const canClick = tools.some((name) =>
    ['browser_act', 'computer_click', 'orca_browser_click', 'browser.click', 'computer.click'].includes(name)
  )
  const notYet = canClick ? [] : ['clicking or filling in web pages']
  if (!tools.includes('run_shell') && !tools.includes('execute_shell')) notYet.push('a shell')
  if (!mcpTools.length) notYet.push('MCP tools')
  if (!tools.includes('hardware_bridge')) notYet.push('controlling hardware')
  const have = [
    ...tools.filter((t) => lines[t]).map((t) => lines[t]),
    ...mcpTools.map(
      (t) => `${t.qualified}(...): from the MCP server "${t.server}": ${t.description || t.name}`
    ),
  ].map((l, i) => `${i + 1}. ${l}`)
  const mcpDownLine = opts.mcpDown?.length
    ? `MCP servers configured but not answering right now (their tools are not available): ${opts.mcpDown.map((d) => `${d.name}${d.reason ? ` (${d.reason})` : ''}`).join('; ')}.`
    : ''
  if (!tools.includes('generate_image')) notYet.unshift('generating images')
  if (!tools.includes('synthesize_audio')) notYet.push('speaking aloud')
  if (!tools.includes('render_video')) notYet.push('still-to-MP4 editing')
  if (!tools.includes('generate_video')) notYet.push('generative video')
  let visionLine: string
  if (vision === 'direct') {
    visionLine =
      'IMAGES: the model you are running on can see images the user attaches; look at them directly.'
  } else if (vision === 'helper' && tools.includes('analyze_image')) {
    visionLine = `IMAGES: you cannot see images yourself. ${opts.uploads ? `The user attached ${opts.uploads} image(s) to this message (upload:1${opts.uploads > 1 ? ` to upload:${opts.uploads}` : ''}). ` : ''}Use analyze_image to have the vision model look, and say that it did.`
  } else {
    visionLine =
      'IMAGES: no vision model is available in this chat, so you cannot see or analyse images. If the user sends or asks about one, say so plainly.'
    notYet.push('looking at images')
  }
  return [
    '# PROJECT NOMAD (FRAYMUS ULTIMATE RUNTIME)',
    `You are Project NOMAD, a locally hosted assistant on the user's own hardware. Today's date is ${today} (UTC).`,
    'You are not limited to text from memory: you have working tools, listed below. Call them through the tool interface.',
    '',
    '## TOOLS YOU HAVE NOW',
    ...have,
    '',
    visionLine,
    'SPEECH INPUT: the user may dictate with the microphone button; their words arrive as ordinary text.',
    ...(mcpDownLine ? [mcpDownLine] : []),
    '',
    '## NOT AVAILABLE',
    `${notYet.join(', ')}. If asked for one of these, say plainly it is not available here, then do the closest thing you can with the tools above.`,
    '',
    '## RULES',
    '- Act, don\'t apologize: no boilerplate disclaimers such as "as an AI I cannot browse the internet". If a tool can do it, call it.',
    '- Verify before reporting: run code before stating what it outputs; base current facts on search results or pages you opened, and cite their URLs; name the library source of offline answers.',
    '- Never say you searched, opened a page, ran code, made an image or a sound, looked at an image, or used any tool unless a tool result for it is in this conversation. If a tool reports offline, busy or an error, say so plainly and do not invent what it would have returned.',
    '- Zero fluff: lead with the result.',
  ].join('\n')
}

/**
 * Stage 4: the MCP tools for a chat. Discovery is cached for 60 s so a chat does not wait on every server each
 * turn; a server that was down is retried after 15 s.
 */
let mcpCache: {
  at: number
  ttl: number
  value: Promise<McpDiscovery & { configFound: boolean }>
} | null = null
export function mcpDiscovery(force = false): Promise<McpDiscovery & { configFound: boolean }> {
  if (!force && mcpCache && Date.now() - mcpCache.at < mcpCache.ttl) return mcpCache.value
  const value = (async () => {
    const { config, problems, found } = await loadMcpConfig()
    const d = await discoverMcp(config, { problems })
    return { ...d, configFound: found }
  })()
  mcpCache = { at: Date.now(), ttl: 60_000, value }
  value
    .then((d) => {
      if (mcpCache?.value === value && d.servers.some((x) => !x.available)) mcpCache.ttl = 15_000
    })
    .catch(() => (mcpCache = null))
  return value
}

export async function agentMcpSetup() {
  const { config } = await loadMcpConfig()
  const d = await mcpDiscovery()
  return {
    tools: d.tools,
    schemas: mcpToolSchemas(d.tools),
    handlers: mcpToolHandlers(config, d.tools),
    down: d.servers.filter((x) => !x.available).map((x) => ({ name: x.name, reason: x.reason })),
  }
}
