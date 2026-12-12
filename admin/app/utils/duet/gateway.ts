import type OpenAI from 'openai'
import type { LoopChunk, LoopMessage } from '../agent_tools/agent_loop.js'
import type { Profile } from './profiles.js'

/** Only operator-configured routes. Never infer a provider or send a job to a default public endpoint. */
export function gatewayModel(profile: Profile, env = process.env) {
  if (profile === 'duet' || !env.DUET_GATEWAY_URL?.trim() || !env.DUET_GATEWAY_KEY?.trim()) return
  return env[`DUET_${profile.toUpperCase()}_MODEL`]?.trim() || undefined
}

// Ollama matches results by name/order, OpenAI-compatible gateways require matching call IDs.
export function gatewayMessages(messages: LoopMessage[]): OpenAI.ChatCompletionMessageParam[] {
  const pending: string[] = []
  let seq = 0
  return messages.map((m) => {
    if (m.role === 'tool') {
      const id = pending.shift()
      if (!id) throw new Error('Missing tool call in Duet checkpoint')
      return { role: 'tool', tool_call_id: id, content: m.content }
    }
    if (m.role === 'assistant' && m.tool_calls?.length) {
      const toolCalls = m.tool_calls.map(({ function: fn }) => {
        const id = `call_${++seq}`
        pending.push(id)
        return {
          type: 'function' as const,
          id,
          function: {
            name: fn.name,
            arguments: JSON.stringify(fn.arguments ?? {}),
          },
        }
      })
      return { role: 'assistant', content: m.content || null, tool_calls: toolCalls }
    }
    if (m.role !== 'user' && m.role !== 'system' && m.role !== 'assistant') {
      throw new Error('Unsupported Duet message role')
    }
    return { role: m.role, content: m.content }
  })
}

export async function* gatewayChat(req: {
  model: string
  messages: LoopMessage[]
  tools?: unknown[]
  signal?: AbortSignal
}): AsyncGenerator<LoopChunk> {
  const baseURL = process.env.DUET_GATEWAY_URL?.trim()
  const apiKey = process.env.DUET_GATEWAY_KEY?.trim()
  if (!baseURL || !apiKey) throw new Error('Duet gateway unavailable')
  const { default: Client } = await import('openai')
  const client = new Client({ baseURL, apiKey, maxRetries: 0, timeout: 120_000 })
  const result = await client.chat.completions
    .create(
      {
        model: req.model,
        messages: gatewayMessages(req.messages),
        ...(req.tools?.length ? { tools: req.tools as OpenAI.ChatCompletionTool[] } : {}),
        stream: false,
      },
      { signal: req.signal }
    )
    .catch((error: unknown) => {
      const status = error instanceof Client.APIError ? error.status : undefined
      throw new Error(`Duet gateway request failed${status ? ` (HTTP ${status})` : ''}`)
    })
  const choice = result.choices[0]
  if (!choice || !['stop', 'tool_calls'].includes(choice.finish_reason)) {
    throw new Error(`Gateway did not complete the turn (${choice?.finish_reason ?? 'empty'})`)
  }
  const calls = choice.message.tool_calls?.map((call) => {
    if (call.type !== 'function') throw new Error('Unsupported gateway tool call')
    return { function: { name: call.function.name, arguments: call.function.arguments } }
  })
  yield { message: { content: choice.message.content ?? '', tool_calls: calls }, done: true }
}
