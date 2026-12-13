/**
 * Fraymus Ultimate (agent tools): auto-chain, a generic "provider dependency" layer for tools.
 *
 * Problem it solves: small models (hermes3:8b, qwen3-abliterated:14b ...) plan a two-step job ("first I will generate an
 * image, then render the video"), stop after the first tool result, or call the second tool with a URL they made up.
 * Instead of coaching the model with ever longer prompts, a tool declares which of its input fields another tool can
 * provide. Before the tool runs, the runtime fills those fields itself, one provider call at a time, so one model call
 * is enough.
 *
 * A tool declares a ChainSpec (see render_video.ts: videoChain). Each ChainRule says: in every item of args[items]
 * (or in args itself when items is ''), if item[field] is not valid(), build a prompt from item[from] (or derive()),
 * call the provider tool with providerArgs(), and store pick(result) in item[field]. A value that is already valid is
 * never replaced. Identical prompts are generated once. At most rule.max provider calls run per tool call; more is a
 * clear error, never a silent skip. A failed provider call stops the chain and its message is returned as the tool result.
 *
 * Kill switch: AGENT_AUTOCHAIN=0 turns the whole layer off (tools then run exactly as the model called them).
 * Adding a consumer: export a ChainSpec from the tool's file and list it in CHAIN_SPECS in registry.ts. See the
 * tool-chaining skill in install/sandbox/workspace/skills.
 */
import type { ToolHandler, ToolResult } from './agent_loop.js'

export type ChainItem = Record<string, unknown>

export type ChainRule = {
  /** Field of args that holds the array of items; '' means args itself is the single item. */
  items: string
  /** Field inside each item the provider fills (for example 'image'). */
  field: string
  /** True when the item's current value is already usable and must be kept. */
  valid: (value: unknown) => boolean
  /** Field inside the item that may carry a prompt the model wrote (for example 'prompt'). */
  from: string
  /** Prompt to use when the item has none; return undefined to leave the item as it is. */
  derive?: (item: ChainItem, args: Record<string, unknown>) => string | undefined
  /** Name of the provider tool, for example 'generate_image'. */
  provider: string
  /** Arguments for the provider call. */
  providerArgs: (prompt: string, args: Record<string, unknown>) => Record<string, unknown>
  /** Reads the value out of the provider's result; undefined means the provider gave nothing usable. */
  pick: (result: ToolResult) => string | undefined
  /** Most provider calls one tool call may cause. */
  max: number
}

export type ChainSpec = {
  /** Optional shortcut expansion that runs first (for example a single prompt becomes one shot). */
  prepare?: (args: Record<string, unknown>, ctx: { request?: string }) => Record<string, unknown>
  rules: ChainRule[]
}

export const autoChainEnabled = (env: NodeJS.ProcessEnv = process.env) => env.AGENT_AUTOCHAIN !== '0'

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined)

function chainFailure(message: string): ToolResult {
  return { ok: false, content: JSON.stringify({ status: 'error', message }), summary: message }
}

/**
 * Fills the fields the rules describe. Returns the new args (the input is not modified) or a ToolResult that should be
 * handed to the model as the tool's answer.
 */
export async function resolveChains(
  input: Record<string, unknown>,
  spec: ChainSpec,
  providers: Record<string, ToolHandler | undefined>,
  ctx: { signal?: AbortSignal; request?: string } = {}
): Promise<{ args: Record<string, unknown> } | { failure: ToolResult }> {
  let args = structuredClone(spec.prepare ? spec.prepare(input, ctx) : input)
  for (const rule of spec.rules) {
    const provider = providers[rule.provider]
    if (!provider) continue
    const raw = rule.items ? args[rule.items] : [args]
    if (!Array.isArray(raw)) continue
    const todo: Array<{ item: ChainItem; prompt: string }> = []
    for (const item of raw as ChainItem[]) {
      if (!item || typeof item !== 'object' || rule.valid(item[rule.field])) continue
      const prompt = text(item[rule.from]) ?? text(rule.derive?.(item, args))
      if (prompt) todo.push({ item, prompt })
    }
    const distinct = [...new Set(todo.map((t) => t.prompt))]
    if (distinct.length > rule.max)
      return {
        failure: chainFailure(
          'At most ' + rule.max + ' different pictures can be made in one call; reuse a prompt for several shots or send fewer.'
        ),
      }
    const made = new Map<string, string>()
    for (const prompt of distinct) {
      ctx.signal?.throwIfAborted()
      const result = await provider(rule.providerArgs(prompt, args), ctx)
      const value = result.ok ? rule.pick(result) : undefined
      if (!value) return { failure: result.ok ? chainFailure(rule.provider + ' returned nothing usable') : result }
      made.set(prompt, value)
    }
    for (const t of todo) t.item[rule.field] = made.get(t.prompt)
  }
  return { args }
}

/** Wraps a tool so its chain runs first. Providers are looked up when the tool is called. */
export function withAutoChain(
  handler: ToolHandler,
  spec: ChainSpec,
  providers: Record<string, ToolHandler | undefined>,
  env: NodeJS.ProcessEnv = process.env
): ToolHandler {
  return async (args, ctx) => {
    if (!autoChainEnabled(env)) return handler(args, ctx)
    const r = await resolveChains(args, spec, providers, ctx)
    return 'failure' in r ? r.failure : handler(r.args, ctx)
  }
}

