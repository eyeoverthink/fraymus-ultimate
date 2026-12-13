/**
 * Fraymus Ultimate (Maestro): keep the admin chat's tool list small enough for a small context window.
 *
 * Every MCP tool schema is sent to the model on every turn. On this machine the Hindsight server alone is 11 tools
 * (about 12 KB), which does not fit an 8K window next to the instructions. Two env settings, both off when unset:
 *   AGENT_MCP_TRIM     "server=tool+tool;server2=none"  offer only those tools of that server in the admin chat
 *                      (a server not listed is untouched; "off" or empty turns trimming off). Duet is not affected.
 *   AGENT_MCP_COMPACT  "1"  shorten the descriptions in the MCP schemas that are still offered
 * Nothing is removed from the servers or their config; unset the variables to get every tool back.
 */
export type McpTrimRule = { server: string; keep: Set<string> | 'none' }

export function parseMcpTrim(raw: string | undefined): McpTrimRule[] {
  const v = String(raw ?? '').trim()
  if (!v || /^(off|0|false|none)$/i.test(v)) return []
  const rules: McpTrimRule[] = []
  for (const part of v.split(';')) {
    const at = part.indexOf('=')
    if (at <= 0) continue
    const server = part.slice(0, at).trim()
    const rest = part.slice(at + 1).trim()
    if (!server) continue
    if (!rest || rest.toLowerCase() === 'none') rules.push({ server, keep: 'none' })
    else rules.push({ server, keep: new Set(rest.split(/[+,]/).map((s) => s.trim()).filter(Boolean)) })
  }
  return rules
}

const cut = (s: unknown, max: number) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  const m = /^(.+?[.!?])(\s|$)/.exec(t)
  const one = m && m[1].length >= 20 ? m[1] : t
  return one.length > max ? one.slice(0, max - 1).trimEnd() + '…' : one
}

/** A copy of a tool schema with short descriptions and no schema noise; names, types and required stay as they are. */
export function compactSchema<T extends { function: { name: string; description?: string; parameters?: any } }>(schema: T): T {
  const slim = (p: any, top: boolean): any => {
    if (!p || typeof p !== 'object') return p
    if (Array.isArray(p)) return p.map((x) => slim(x, false))
    const out: any = {}
    for (const [k, v] of Object.entries(p)) {
      if (k === 'title' || k === '$schema' || k === 'additionalProperties' || k === 'default' || k === 'examples') continue
      if (k === 'description') out[k] = cut(v, top ? 110 : 70)
      else if (k === 'properties' && v && typeof v === 'object')
        out[k] = Object.fromEntries(Object.entries(v as object).map(([n, s]) => [n, slim(s, false)]))
      else out[k] = slim(v, false)
    }
    return out
  }
  return {
    ...schema,
    function: {
      ...schema.function,
      description: cut(schema.function.description, 160),
      parameters: slim(schema.function.parameters, true),
    },
  }
}

export type McpSetupLike = {
  tools: Array<{ server: string; name: string; qualified: string }>
  schemas: Array<{ function: { name: string; description?: string; parameters?: any } }>
  handlers: Record<string, unknown>
  down: Array<{ name: string; reason?: string }>
}

/** Apply AGENT_MCP_TRIM / AGENT_MCP_COMPACT to a chat's MCP setup. Returns the input unchanged when both are unset. */
export function trimMcpSetup<T extends McpSetupLike>(mcp: T, env: NodeJS.ProcessEnv = process.env): T {
  const rules = parseMcpTrim(env.AGENT_MCP_TRIM)
  const compact = /^(1|true|yes|on)$/i.test(String(env.AGENT_MCP_COMPACT ?? '').trim())
  if (!rules.length && !compact) return mcp
  const byName = new Map(mcp.tools.map((t) => [t.qualified, t]))
  const keep = (qualified: string) => {
    const t = byName.get(qualified)
    if (!t) return true
    const r = rules.find((x) => x.server === t.server)
    if (!r) return true
    return r.keep !== 'none' && r.keep.has(t.name)
  }
  const tools = mcp.tools.filter((t) => keep(t.qualified))
  const schemas = mcp.schemas.filter((s) => keep(s.function.name)).map((s) => (compact ? compactSchema(s) : s))
  const handlers = Object.fromEntries(Object.entries(mcp.handlers).filter(([k]) => keep(k)))
  return { ...mcp, tools, schemas, handlers }
}
