/**
 * Fraymus Ultimate (agent tools, stage 2): keep a tool conversation inside the model's context window.
 *
 * Before each model call the whole message list (system prompts included) is estimated; when it would not leave
 * room for the answer, the oldest tool results are replaced by a one-line stub first, then the newest is cut, so
 * Ollama never silently drops the front of the prompt (where the system prompt and the question are).
 */
export type BudgetMessage = {
  role: string
  content: unknown
  tool_name?: string
  [k: string]: unknown
}

export const TRIMMED_MARKER = '[older tool result removed to fit the context window'

const text = (c: unknown) => (typeof c === 'string' ? c : JSON.stringify(c ?? ''))

export function fitToBudget<T extends BudgetMessage>(
  messages: T[],
  maxPromptTokens: number,
  estimate: (msgs: Array<{ role: string; content: string }>) => number
): { messages: T[]; trimmed: number; tokens: number } {
  const out = messages.map((m) => ({ ...m }))
  // tool calls the model made count too (their arguments are part of the prompt on the next call)
  const cost = () =>
    estimate(
      out.map((m) => ({
        role: m.role,
        content: text(m.content) + (m.tool_calls ? JSON.stringify(m.tool_calls) : ''),
      }))
    )
  let tokens = cost()
  let trimmed = 0
  if (tokens <= maxPromptTokens) return { messages: out, trimmed, tokens }

  const toolIdx = out.map((m, i) => (m.role === 'tool' ? i : -1)).filter((i) => i >= 0)
  // oldest first, keep the newest for the second pass
  for (const i of toolIdx.slice(0, -1)) {
    if (tokens <= maxPromptTokens) break
    const c = text(out[i].content)
    if (c.startsWith(TRIMMED_MARKER)) continue
    out[i].content =
      `${TRIMMED_MARKER}; it was ${c.length} characters from ${out[i].tool_name ?? 'a tool'}]`
    trimmed++
    tokens = cost()
  }
  const last = toolIdx.at(-1)
  if (tokens > maxPromptTokens && last !== undefined) {
    const c = text(out[last].content)
    // keep a head of the newest result, sized to what is left, but never less than its first 1,500 characters:
    // the status and the first findings come first, and a model told nothing tends to guess
    const over = tokens - maxPromptTokens
    const keepChars = Math.max(1500, c.length - over * 4 - 200)
    if (keepChars < c.length) {
      out[last].content = `${c.slice(0, keepChars)}\n...[cut to fit the context window]`
      trimmed++
      tokens = cost()
    }
  }
  return { messages: out, trimmed, tokens }
}
