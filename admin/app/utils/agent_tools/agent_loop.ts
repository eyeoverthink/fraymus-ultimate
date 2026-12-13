/**
 * Fraymus Ultimate (agent tools, stage 1): the tool-calling loop.
 *
 * model -> tool_calls -> run each tool -> feed the results back -> model again, until the model answers without
 * calling a tool. At most MAX_TOOL_ROUNDS rounds may call tools; after that the model is asked once more with no
 * tools offered, so a model that keeps calling tools still ends with an answer instead of looping.
 *
 * Pure: the model call and the tools are passed in, so tests drive it with fakes and the controller drives it with
 * OllamaService.chatStream. Yields the model's own stream chunks (so the existing client keeps working) plus
 * `toolEvent` records the client shows as activity.
 */

import { fitToBudget } from './context_budget.js'
import {
  extractTextToolCalls,
  healToolArguments,
  healToolName,
  type ToolSchema,
} from './tool_healing.js'

export const MAX_TOOL_ROUNDS = 6
/** A tool result longer than this is cut, so six rounds of results cannot crowd the question out of the window. */
export const MAX_TOOL_RESULT_CHARS = 4000

export type ToolCall = {
  function: { name: string; arguments?: Record<string, unknown> | string }
}

export type LoopMessage = {
  role: string
  content: string
  tool_calls?: ToolCall[]
  tool_name?: string
  [key: string]: unknown
}

export type LoopChunk = {
  message: { content: string; thinking?: string; tool_calls?: ToolCall[] }
  done: boolean
  usage?: unknown
  done_reason?: string
  rethink?: boolean
}

export type ToolResult = {
  /** false when the tool failed, refused or is offline; the model still gets `content` and is told to say so. */
  ok: boolean
  /** What the model reads. */
  content: string
  /** One line for the user, shown in the activity panel. */
  summary: string
  /** Stage 3: a file the tool made (an image, a sound) that the chat shows under the answer. */
  artifact?: ToolArtifact
}

export type ToolArtifact = { kind: 'image' | 'audio' | 'video'; url: string; alt?: string }

export type ToolHandler = (
  args: Record<string, unknown>,
  /** request: the latest user message, for tools that read intent from it (render_video's caption fallback). */
  ctx: { signal?: AbortSignal; request?: string }
) => Promise<ToolResult>

/** The text of the latest user message, if any. */
export function latestUserText(messages: LoopMessage[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--)
    if (messages[i].role === 'user' && typeof messages[i].content === 'string') return messages[i].content
  return undefined
}

export type ToolEvent = {
  toolEvent: {
    phase: 'call' | 'result' | 'note'
    round: number
    name: string
    summary: string
    ok?: boolean
    artifact?: ToolArtifact
  }
}

export type AgentLoopOptions = {
  messages: LoopMessage[]
  /** One model call. `withTools` false means: do not offer tools this time (the forced final answer). */
  callModel: (messages: LoopMessage[], withTools: boolean) => Promise<AsyncIterable<LoopChunk>>
  tools: Record<string, ToolHandler>
  maxToolRounds?: number
  signal?: AbortSignal
  /** Stage 2: keep every model call inside the context window (system prompts and tool results counted). */
  budget?: {
    maxPromptTokens: number
    estimate: (msgs: Array<{ role: string; content: string }>) => number
  }
  /** Stage 5 (Duet): called after each finished tool round, so a background job can resume from there. */
  onCheckpoint?: (messages: LoopMessage[], round: number) => Promise<void> | void
  /** Maestro: the offered tool schemas, so tool_healing can repair arguments against them. */
  toolSchemas?: ToolSchema[]
}

/** Ollama sends arguments as an object; some backends send a JSON string. Anything else becomes {}. */
export function parseToolArguments(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch {
      /* fall through */
    }
  }
  return {}
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, max)}\n...[truncated ${text.length - max} characters]`
}

const describeArgs = (args: Record<string, unknown>): string => {
  if (typeof args.query === 'string') return `"${truncate(args.query, 120)}"`
  if (typeof args.url === 'string') return truncate(args.url, 120)
  if (typeof args.code === 'string') {
    const lines = args.code.split('\n').length
    return `${lines} line${lines === 1 ? '' : 's'} of Python`
  }
  return truncate(JSON.stringify(args), 120)
}

async function runTool(
  tools: Record<string, ToolHandler>,
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
  request?: string
): Promise<ToolResult> {
  const handler = Object.prototype.hasOwnProperty.call(tools, name) ? tools[name] : undefined
  if (!handler) {
    return {
      ok: false,
      content: `Error: there is no tool named "${name}". Available tools: ${Object.keys(tools).join(', ')}.`,
      summary: `unknown tool ${name}`,
    }
  }
  try {
    return await handler(args, { signal, request })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      content: `Error: the ${name} tool failed: ${message}`,
      summary: `${name} failed: ${truncate(message, 160)}`,
    }
  }
}

export async function* runAgentLoop(opts: AgentLoopOptions): AsyncGenerator<LoopChunk | ToolEvent> {
  const maxToolRounds = opts.maxToolRounds ?? MAX_TOOL_ROUNDS
  let messages = [...opts.messages]

  for (let round = 0; round <= maxToolRounds; round++) {
    if (opts.signal?.aborted) return
    const withTools = round < maxToolRounds
    if (opts.budget && round > 0) {
      const fit = fitToBudget(messages, opts.budget.maxPromptTokens, opts.budget.estimate)
      // kept, so later rounds send the same (already trimmed) prefix
      messages = fit.messages
      if (fit.trimmed > 0) {
        yield {
          toolEvent: {
            phase: 'note',
            round,
            name: 'context',
            summary: `shortened ${fit.trimmed} tool result${fit.trimmed === 1 ? '' : 's'} to fit the context window (${opts.budget.maxPromptTokens} tokens for the prompt)`,
          },
        }
      }
    }
    const stream = await opts.callModel(messages, withTools)

    let content = ''
    const calls: ToolCall[] = []
    for await (const chunk of stream) {
      if (chunk.rethink) content = ''
      content += chunk.message?.content ?? ''
      if (withTools && Array.isArray(chunk.message?.tool_calls))
        calls.push(...chunk.message.tool_calls)

      const { tool_calls: _calls, ...message } = chunk.message ?? { content: '' }
      const out: LoopChunk = { ...chunk, message: { ...message, content: message.content ?? '' } }
      // Only the first call's token counts match the prompt the estimator priced; later rounds carry tool output.
      if (round > 0) delete out.usage
      // A round that ends in tool calls is not the end of the answer.
      if (chunk.done && calls.length > 0) {
        out.done = false
        delete out.done_reason
      }
      if (
        out.message.content ||
        out.message.thinking ||
        out.done ||
        out.usage ||
        out.done_reason ||
        out.rethink
      ) {
        yield out
      }
    }

    // Maestro tool_healing: a local model that wrote its tool call as text still gets it run
    if (calls.length === 0 && withTools) {
      const promoted = extractTextToolCalls(content, Object.keys(opts.tools))
      if (promoted.length) {
        calls.push(...promoted.map((c) => ({ function: { name: c.name, arguments: c.arguments as any } })))
        yield {
          toolEvent: {
            phase: 'note',
            round: round + 1,
            name: 'tool_healing',
            summary: `healed: ran ${promoted.map((c) => c.name).join(', ')} the model wrote as text`,
          },
        }
      }
    }
    if (calls.length === 0) return

    messages.push({ role: 'assistant', content, tool_calls: calls })
    for (const call of calls) {
      if (opts.signal?.aborted) return
      const rawName = String(call.function?.name ?? '')
      const name = healToolName(rawName, Object.keys(opts.tools)) ?? rawName
      const schema = opts.toolSchemas?.find((t) => t.function?.name === name)
      const { args, fixes } = healToolArguments(call.function?.arguments, schema)
      if (name !== rawName) fixes.unshift(`tool name "${rawName}" -> "${name}"`)
      call.function = { ...call.function, name, arguments: args }
      if (fixes.length && fixes.some((f) => f !== 'parsed string arguments'))
        yield {
          toolEvent: { phase: 'note', round: round + 1, name: 'tool_healing', summary: `healed ${name}: ${fixes.join('; ')}` },
        }
      yield {
        toolEvent: {
          phase: 'call',
          round: round + 1,
          name,
          summary: `${name}(${describeArgs(args)})`,
        },
      }
      const result = await runTool(opts.tools, name, args, opts.signal, latestUserText(messages))
      yield {
        toolEvent: {
          phase: 'result',
          round: round + 1,
          name,
          ok: result.ok,
          summary: result.summary,
          ...(result.artifact ? { artifact: result.artifact } : {}),
        },
      }
      messages.push({
        role: 'tool',
        tool_name: name,
        content: truncate(result.content, MAX_TOOL_RESULT_CHARS),
      })
    }
    if (opts.onCheckpoint) await opts.onCheckpoint([...messages], round + 1)
  }
}
