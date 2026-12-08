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

/** The four tools that need nothing but NOMAD's own containers (stages 1 and 2). */
export const AGENT_TOOL_NAMES = [
  'web_search',
  'browse_url',
  'query_knowledge_base',
  'execute_python',
] as const

/** Stage 3: tools that depend on something on this machine being there (ComfyUI, the voice service, a vision model). */
export const MEDIA_TOOL_NAMES = ['generate_image', 'synthesize_audio', 'analyze_image'] as const

export type AgentToolName = (typeof AGENT_TOOL_NAMES)[number] | (typeof MEDIA_TOOL_NAMES)[number]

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
]

/** Stage 3: the schemas for exactly the tools offered in this chat. */
export function agentToolSchemas(names: readonly string[]) {
  return AGENT_TOOL_SCHEMAS.filter((s) => names.includes(s.function.name))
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
}

/** The tool names a chat gets with these dependencies. */
export function availableToolNames(
  deps: Pick<AgentToolDeps, 'image' | 'speech' | 'vision'>
): AgentToolName[] {
  return [
    ...AGENT_TOOL_NAMES,
    ...(deps.image ? (['generate_image'] as const) : []),
    ...(deps.speech ? (['synthesize_audio'] as const) : []),
    ...(deps.vision ? (['analyze_image'] as const) : []),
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
  if (deps.image) {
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
  return tools
}

export type PromptOptions = {
  /** the tools offered in this chat (default: the four base tools) */
  tools?: readonly string[]
  /** 'direct': the chosen model sees images itself; 'helper': analyze_image asks the vision model; 'none' */
  vision?: 'direct' | 'helper' | 'none'
  visionModel?: string
  /** images attached to this message */
  uploads?: number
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
    analyze_image: `analyze_image(image, question?): asks the local vision model (${opts.visionModel ?? 'vision model'}) about an image: "upload:1" for the first image attached to this message, or a generated image's /api/agent-media/ URL. Call it before saying anything about what an image shows.`,
  }
  const have = tools.filter((t) => lines[t]).map((t, i) => `${i + 1}. ${lines[t]}`)
  const notYet = ['clicking or filling in web pages', 'a shell', 'MCP', 'controlling hardware']
  if (!tools.includes('generate_image')) notYet.unshift('generating images')
  if (!tools.includes('synthesize_audio')) notYet.push('speaking aloud')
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
