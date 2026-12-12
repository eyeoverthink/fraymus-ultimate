/**
 * Fraymus Ultimate (agent tools): tool budgets for small local models and a progressive (hot/cold) tool catalog.
 *
 * Clean-room Fraymus code. Small local models (llama3.2:3b, llama3.1:8b, the fraymus-reflex aliases) get worse at
 * picking tools as the catalog grows, and every schema costs prompt tokens. applyToolBudget enforces two caps at once,
 * a tool count and a total schema size (JSON characters), keeping core tools first; frontier models get everything.
 * ProgressiveToolCatalog keeps a small hot set loaded and exposes discover_tools, a pager over the cold tools, so the
 * model can pull a schema in when it needs one.
 */

export type ToolSchema = {
  type?: string
  name?: string
  description?: string
  parameters?: unknown
  function?: { name: string; description?: string; parameters?: unknown }
  [k: string]: unknown
}

export type BudgetProfile = {
  id: 'reflex' | 'local' | 'frontier' | string
  maxTools: number
  maxSchemaChars: number
}

export const BUDGET_PROFILES: Record<'reflex' | 'local' | 'frontier', BudgetProfile> = {
  reflex: { id: 'reflex', maxTools: 6, maxSchemaChars: 6_000 },
  local: { id: 'local', maxTools: 12, maxSchemaChars: 14_000 },
  frontier: { id: 'frontier', maxTools: Number.POSITIVE_INFINITY, maxSchemaChars: Number.POSITIVE_INFINITY },
}

export const toolName = (t: ToolSchema): string => t.function?.name ?? t.name ?? ''
export const toolDescription = (t: ToolSchema): string => t.function?.description ?? t.description ?? ''
export const schemaChars = (t: ToolSchema): number => JSON.stringify(t).length

/** Pick a budget profile from a model or alias name. Unknown names are treated as frontier. */
export function profileForModel(model: string): BudgetProfile {
  const m = (model || '').toLowerCase().replace(/^ollama(_chat)?\//, '')
  if (/^fraymus-reflex/.test(m)) return BUDGET_PROFILES.reflex
  if (/^fraymus-(local|offline)/.test(m)) return BUDGET_PROFILES.local
  const size = m.match(/[:\-_](\d+(?:\.\d+)?)b\b/)
  if (size) {
    const b = Number.parseFloat(size[1])
    if (b <= 4) return BUDGET_PROFILES.reflex
    if (b <= 14) return BUDGET_PROFILES.local
    return BUDGET_PROFILES.frontier
  }
  if (/^(llama3\.2|phi|gemma.?2b|qwen.*:0\.5b|tinyllama)/.test(m)) return BUDGET_PROFILES.reflex
  if (/^(llama3(\.1)?|mistral|hermes3|qwen2\.5|qwen3)(:latest)?$/.test(m)) return BUDGET_PROFILES.local
  return BUDGET_PROFILES.frontier
}

export type BudgetResult<T extends ToolSchema> = {
  tools: T[]
  dropped: string[]
  schemaChars: number
  profile: string
}

/**
 * Keep tools within both caps. Core tools (in the order given) are considered first, then the rest in catalog order;
 * a tool that would break either cap is dropped (and a smaller later one may still fit).
 */
export function applyToolBudget<T extends ToolSchema>(
  tools: T[],
  profile: BudgetProfile | string,
  core: string[] = []
): BudgetResult<T> {
  const p = typeof profile === 'string' ? profileForModel(profile) : profile
  const byName = new Map<string, T>()
  for (const t of tools) if (toolName(t) && !byName.has(toolName(t))) byName.set(toolName(t), t)
  const order = [...core.filter((n) => byName.has(n)), ...[...byName.keys()].filter((n) => !core.includes(n))]
  const kept: T[] = []
  const dropped: string[] = []
  let chars = 0
  for (const n of order) {
    const t = byName.get(n)!
    const c = schemaChars(t)
    if (kept.length < p.maxTools && chars + c <= p.maxSchemaChars) {
      kept.push(t)
      chars += c
    } else dropped.push(n)
  }
  return { tools: kept, dropped, schemaChars: chars, profile: p.id }
}

export const DISCOVER_TOOLS_NAME = 'discover_tools'

export const DISCOVER_TOOLS_SCHEMA: ToolSchema = {
  type: 'function',
  function: {
    name: DISCOVER_TOOLS_NAME,
    description:
      'Find more tools. Returns a page of tools matching the query with their schemas; matching tools are loaded for ' +
      'your next turn. Use it when none of your current tools fits.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What you want to do, a few words' },
        page: { type: 'integer', minimum: 1 },
        page_size: { type: 'integer', minimum: 1, maximum: 20 },
      },
      required: ['query'],
    },
  },
}

export type DiscoverPage<T extends ToolSchema> = {
  query: string
  page: number
  pageSize: number
  total: number
  totalPages: number
  hasMore: boolean
  results: { name: string; description: string; schema: T }[]
}

export const DEFAULT_PAGE_SIZE = 3
export const MAX_PAGE_SIZE = 20

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1)

export class ProgressiveToolCatalog<T extends ToolSchema> {
  private readonly all = new Map<string, T>()
  private readonly core: string[]
  private loaded: string[] = [] // cold tools pulled in, oldest first
  readonly profile: BudgetProfile

  constructor(tools: T[], opts: { core: string[]; profile: BudgetProfile | string }) {
    for (const t of tools) if (toolName(t)) this.all.set(toolName(t), t)
    this.core = opts.core.filter((n) => this.all.has(n))
    this.profile = typeof opts.profile === 'string' ? profileForModel(opts.profile) : opts.profile
  }

  /** Tools to send with the next model call: core + loaded within budget, plus discover_tools when anything is cold. */
  hot(): ToolSchema[] {
    const reserve = { ...this.profile }
    const hasCold = this.coldNames().length > 0
    if (hasCold) {
      reserve.maxTools -= 1
      reserve.maxSchemaChars -= schemaChars(DISCOVER_TOOLS_SCHEMA)
    }
    const names = [...this.core, ...this.loaded]
    const r = applyToolBudget(names.map((n) => this.all.get(n)!), reserve, this.core)
    const out: ToolSchema[] = [...r.tools]
    if (hasCold) out.push(DISCOVER_TOOLS_SCHEMA)
    return out
  }

  hotNames(): string[] {
    return this.hot().map(toolName)
  }

  coldNames(): string[] {
    const hot = new Set([...this.core, ...this.loaded])
    return [...this.all.keys()].filter((n) => !hot.has(n))
  }

  /** Page through cold tools matching the query (empty query = all cold tools by name). */
  discoverTools(query = '', page = 1, pageSize = DEFAULT_PAGE_SIZE): DiscoverPage<T> {
    const size = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(Number(pageSize) || DEFAULT_PAGE_SIZE)))
    const pg = Math.max(1, Math.floor(Number(page) || 1))
    const q = words(String(query ?? ''))
    const scored = this.coldNames()
      .map((n) => {
        const t = this.all.get(n)!
        const nameW = words(n)
        const descW = words(toolDescription(t))
        const score = q.length === 0 ? 1 : q.reduce((s, w) => s + (nameW.includes(w) ? 3 : 0) + (descW.includes(w) ? 1 : 0), 0)
        return { n, t, score }
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.n.localeCompare(b.n))
    const total = scored.length
    const totalPages = Math.max(1, Math.ceil(total / size))
    const slice = scored.slice((pg - 1) * size, pg * size)
    return {
      query: String(query ?? ''),
      page: pg,
      pageSize: size,
      total,
      totalPages,
      hasMore: pg * size < total,
      results: slice.map((x) => ({ name: x.n, description: toolDescription(x.t), schema: x.t })),
    }
  }

  /** Move cold tools into the hot set; the oldest loaded (never core) tools are evicted to stay within budget. */
  load(names: string[]): { loaded: string[]; unknown: string[]; evicted: string[] } {
    const loaded: string[] = []
    const unknown: string[] = []
    for (const n of names) {
      if (!this.all.has(n)) unknown.push(n)
      else if (!this.core.includes(n) && !this.loaded.includes(n)) {
        this.loaded.push(n)
        loaded.push(n)
      }
    }
    const evicted: string[] = []
    while (this.loaded.length > 0) {
      const hot = new Set(this.hotNames())
      const missing = loaded.filter((n) => this.loaded.includes(n) && !hot.has(n))
      if (missing.length === 0) break
      const victim = this.loaded.find((n) => !loaded.includes(n)) ?? null
      if (!victim) break
      this.loaded = this.loaded.filter((n) => n !== victim)
      evicted.push(victim)
    }
    return { loaded: loaded.filter((n) => this.hotNames().includes(n)), unknown, evicted }
  }
}
