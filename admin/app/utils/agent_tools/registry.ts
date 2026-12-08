/**
 * Fraymus Ultimate (agent tools, stage 1): the tools offered to the model, their handlers, and the system prompt
 * that tells the model about them.
 *
 * The prompt names only tools that are wired up here. Anything from the wider plan that is not built yet is listed
 * as not available, so the model never claims a search, a run or an image it did not make.
 */
import type { ToolHandler } from './agent_loop.js'
import { webSearch, type WebSearchOptions } from './web_search.js'
import { executePython, type SandboxDocker } from './python_sandbox.js'

export const AGENT_TOOL_NAMES = ['web_search', 'execute_python'] as const

/** Ollama native `tools` field (OpenAI function schema). */
export const AGENT_TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'web_search',
      description:
        'Search the live web through the local SearXNG search engine. Use it for anything current or recent: news, ' +
        "today's events, prices, releases, documentation, or facts you are unsure of. Returns titles, URLs and short snippets.",
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'The search query, as you would type it into a search engine.',
          },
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
]

export type AgentToolDeps = {
  searxngUrl?: string
  fetchImpl?: WebSearchOptions['fetchImpl']
  docker: SandboxDocker | null
  sandboxImage?: string
}

export function buildAgentTools(deps: AgentToolDeps): Record<string, ToolHandler> {
  return {
    web_search: (args, ctx) =>
      webSearch(String(args.query ?? ''), {
        baseUrl: deps.searxngUrl,
        fetchImpl: deps.fetchImpl,
        signal: ctx.signal,
      }),
    execute_python: (args, ctx) =>
      executePython(String(args.code ?? ''), {
        docker: deps.docker,
        image: deps.sandboxImage,
        signal: ctx.signal,
      }),
  }
}

/** The system prompt for a chat with tools on. Adapted from Vaughn's NOMAD.md draft; lists only working tools. */
export function agentSystemPrompt(now: Date = new Date()): string {
  const today = now.toISOString().slice(0, 10)
  return [
    '# PROJECT NOMAD (FRAYMUS ULTIMATE RUNTIME)',
    `You are Project NOMAD, a locally hosted assistant on the user's own hardware. Today's date is ${today} (UTC).`,
    'You are not limited to text from memory: you have working tools, listed below. Call them through the tool interface.',
    '',
    '## TOOLS YOU HAVE NOW',
    '1. web_search(query): live web search through the local SearXNG engine. Use it whenever the answer depends on current or recent information (news, today, prices, versions, documentation) or on a fact you are not sure of. Do not say you lack real-time data; search instead.',
    '2. execute_python(code): runs Python 3 in a sandbox (no network, standard library, 20 s limit). Use it for calculations, data work and checking code. print() what you need.',
    '',
    '## NOT AVAILABLE YET (coming in later stages)',
    'Opening and reading full web pages, searching the knowledge base by tool, generating images, speech in or out, a shell, MCP, and controlling hardware. If asked for one of these, say plainly it is not wired up yet, then do the closest thing you can with the tools above.',
    '',
    '## RULES',
    '- Act, don\'t apologize: no boilerplate disclaimers such as "as an AI I cannot browse the internet". If a tool can do it, call it.',
    '- Verify before reporting: run code before stating what it outputs; base current facts on search results and cite their URLs.',
    '- Never say you searched, ran code or used any tool unless a tool result for it is in this conversation. If a tool reports offline or an error, say so.',
    '- Zero fluff: lead with the result.',
  ].join('\n')
}
