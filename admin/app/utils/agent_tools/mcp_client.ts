/**
 * Fraymus Ultimate (agent tools, stage 4): a small MCP client for the agent loop.
 *
 * Servers come from a NOMAD-owned config file (MCP_CONFIG, default /app/storage/mcp/servers.json), never from
 * another program's MCP settings. Only the Streamable HTTP transport is supported: a stdio server would run inside
 * the admin container, which holds the Docker socket, so stdio servers must be put behind an HTTP bridge of their own.
 *
 * Each server's tools are offered to the model as mcp__<server>__<tool>, and only the tools on that server's
 * allowlist ("allow": [...], required; "*" is not accepted). A server that is down, times out or answers badly is
 * reported as unavailable with the reason, and its tools are not offered; a call that fails says so.
 *
 * Config example:
 *   { "servers": { "mender": { "url": "http://127.0.0.1:8816/mcp", "allow": ["status"], "timeoutMs": 5000 } } }
 */
import { readFile } from 'node:fs/promises'
import type { ToolHandler, ToolResult } from './agent_loop.js'
import { truncate } from './agent_loop.js'

export const DEFAULT_MCP_CONFIG = '/app/storage/mcp/servers.json'
export const MCP_PROTOCOL_VERSION = '2025-06-18'
const MAX_RESULT_CHARS = 6000
const MAX_TOOLS_PER_SERVER = 24

export type McpServerConfig = {
  url: string
  allow: string[]
  /** Stage 5 (Duet): allowed tools that only read. Duet runs these without asking; every other MCP tool needs approval. */
  readOnly?: string[]
  enabled?: boolean
  timeoutMs?: number
  headers?: Record<string, string>
  description?: string
}

export type McpConfig = { servers: Record<string, McpServerConfig> }

type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }
) => Promise<{
  ok: boolean
  status: number
  headers: { get: (k: string) => string | null }
  text: () => Promise<string>
}>

export type McpTool = {
  server: string
  name: string
  /** The name the model sees. */
  qualified: string
  description: string
  inputSchema: Record<string, unknown>
}

export type McpServerStatus = {
  name: string
  available: boolean
  reason?: string
  tools: string[]
  /** tools the server has that are not on the allowlist (not offered) */
  hidden?: number
  ms?: number
}

const NAME_RE = /^[A-Za-z0-9_-]{1,32}$/

/** Pure: validate a parsed config. Bad entries are dropped with a reason, never guessed at. */
export function parseMcpConfig(raw: unknown): { config: McpConfig; problems: string[] } {
  const problems: string[] = []
  const servers: Record<string, McpServerConfig> = {}
  const src = (raw as any)?.servers
  if (!src || typeof src !== 'object')
    return { config: { servers }, problems: ['no "servers" object'] }
  for (const [name, v] of Object.entries<any>(src)) {
    if (!NAME_RE.test(name)) {
      problems.push(`${name}: name must be letters, digits, _ or - (max 32)`)
      continue
    }
    if (v?.enabled === false) continue
    if (v?.command || v?.transport === 'stdio') {
      problems.push(
        `${name}: stdio servers are not run inside NOMAD (it holds the Docker socket); use an HTTP bridge`
      )
      continue
    }
    let url: URL
    try {
      url = new URL(String(v?.url ?? ''))
      if (!/^https?:$/.test(url.protocol)) throw new Error('scheme')
    } catch {
      problems.push(`${name}: "url" must be an http(s) URL`)
      continue
    }
    const allow = Array.isArray(v?.allow)
      ? v.allow.filter((t: unknown) => typeof t === 'string' && t && t !== '*')
      : []
    if (allow.length === 0) {
      problems.push(`${name}: "allow" must list the tools the assistant may call`)
      continue
    }
    servers[name] = {
      url: url.toString(),
      allow,
      readOnly: Array.isArray(v?.readOnly)
        ? v.readOnly.filter((t: unknown) => typeof t === 'string' && allow.includes(t))
        : [],
      timeoutMs: Math.min(60_000, Math.max(500, Number(v?.timeoutMs) || 8000)),
      headers: v?.headers && typeof v.headers === 'object' ? v.headers : undefined,
      description: typeof v?.description === 'string' ? v.description.slice(0, 200) : undefined,
    }
  }
  return { config: { servers }, problems }
}

export async function loadMcpConfig(
  path = process.env.MCP_CONFIG || DEFAULT_MCP_CONFIG
): Promise<{ config: McpConfig; problems: string[]; found: boolean }> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch {
    return { config: { servers: {} }, problems: [], found: false }
  }
  try {
    return { ...parseMcpConfig(JSON.parse(text)), found: true }
  } catch (e) {
    return {
      config: { servers: {} },
      problems: [`config is not valid JSON: ${(e as Error).message}`],
      found: true,
    }
  }
}

export function qualifiedName(server: string, tool: string): string {
  return `mcp__${server}__${tool}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)
}

/** Pure: a JSON-RPC response out of a JSON or text/event-stream body. */
export function parseRpcBody(text: string, contentType: string | null, id: number): any {
  if ((contentType ?? '').includes('text/event-stream')) {
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue
      try {
        const msg = JSON.parse(line.slice(5).trim())
        if (msg?.id === id) return msg
      } catch {
        /* skip */
      }
    }
    throw new Error('no response in the event stream')
  }
  const msg = JSON.parse(text)
  if (Array.isArray(msg)) return msg.find((m) => m?.id === id)
  return msg
}

/** One MCP session over Streamable HTTP. */
export class McpHttpSession {
  private nextId = 1
  private sessionId: string | null = null
  constructor(
    private readonly cfg: McpServerConfig,
    private readonly fetchImpl: FetchLike = globalThis.fetch as unknown as FetchLike
  ) {}

  private headers(): Record<string, string> {
    return {
      'content-type': 'application/json',
      'accept': 'application/json, text/event-stream',
      'mcp-protocol-version': MCP_PROTOCOL_VERSION,
      ...(this.sessionId ? { 'mcp-session-id': this.sessionId } : {}),
      ...(this.cfg.headers ?? {}),
    }
  }

  private timeout(signal?: AbortSignal) {
    const t = AbortSignal.timeout(this.cfg.timeoutMs ?? 8000)
    return signal ? AbortSignal.any([signal, t]) : t
  }

  async request(method: string, params: unknown, signal?: AbortSignal): Promise<any> {
    const id = this.nextId++
    const r = await this.fetchImpl(this.cfg.url, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      signal: this.timeout(signal),
    })
    const sid = r.headers.get('mcp-session-id')
    if (sid) this.sessionId = sid
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const msg = parseRpcBody(await r.text(), r.headers.get('content-type'), id)
    if (!msg) throw new Error('empty response')
    if (msg.error) throw new Error(`${msg.error.message ?? 'error'} (${msg.error.code ?? '?'})`)
    return msg.result
  }

  async notify(method: string, signal?: AbortSignal): Promise<void> {
    await this.fetchImpl(this.cfg.url, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ jsonrpc: '2.0', method }),
      signal: this.timeout(signal),
    }).catch(() => undefined)
  }

  async initialize(signal?: AbortSignal): Promise<void> {
    await this.request(
      'initialize',
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'project-nomad', version: 'stage4' },
      },
      signal
    )
    await this.notify('notifications/initialized', signal)
  }
}

export type McpDiscovery = { servers: McpServerStatus[]; tools: McpTool[]; problems: string[] }

/** Connect to every configured server, list its tools, keep the allowed ones. Never throws. */
export async function discoverMcp(
  config: McpConfig,
  opts: { fetchImpl?: FetchLike; problems?: string[]; signal?: AbortSignal } = {}
): Promise<McpDiscovery> {
  const results = await Promise.all(
    Object.entries(config.servers).map(async ([name, cfg]) => {
      const start = Date.now()
      try {
        const s = new McpHttpSession(cfg, opts.fetchImpl)
        await s.initialize(opts.signal)
        const listed = await s.request('tools/list', {}, opts.signal)
        const all: any[] = Array.isArray(listed?.tools) ? listed.tools : []
        const allowed = all
          .filter((t) => cfg.allow.includes(t?.name))
          .slice(0, MAX_TOOLS_PER_SERVER)
        const tools: McpTool[] = allowed.map((t) => ({
          server: name,
          name: t.name,
          qualified: qualifiedName(name, t.name),
          description: truncate(String(t.description ?? ''), 400),
          inputSchema:
            t.inputSchema && typeof t.inputSchema === 'object'
              ? t.inputSchema
              : { type: 'object', properties: {} },
        }))
        const status: McpServerStatus = {
          name,
          available: true,
          tools: tools.map((t) => t.name),
          hidden: all.length - allowed.length,
          ms: Date.now() - start,
        }
        const missing = cfg.allow.filter((a) => !all.some((t) => t?.name === a))
        if (missing.length)
          status.reason = `allowed but not offered by the server: ${missing.join(', ')}`
        return { status, tools }
      } catch (e) {
        const err = e as Error
        const reason =
          err.name === 'TimeoutError' || /aborted|timeout/i.test(err.message)
            ? `no answer within ${cfg.timeoutMs} ms`
            : ((err as any).cause?.code ?? err.message)
        return {
          status: {
            name,
            available: false,
            reason: String(reason),
            tools: [],
            ms: Date.now() - start,
          },
          tools: [] as McpTool[],
        }
      }
    })
  )
  return {
    servers: results.map((r) => r.status),
    tools: results.flatMap((r) => r.tools),
    problems: opts.problems ?? [],
  }
}

/** Ollama tool schemas for the discovered tools. */
export function mcpToolSchemas(tools: McpTool[]) {
  return tools.map((t) => ({
    type: 'function' as const,
    function: {
      name: t.qualified,
      description: `[MCP server "${t.server}"] ${t.description || t.name}`,
      parameters: t.inputSchema,
    },
  }))
}

/** Pure: an MCP tools/call result as a tool result for the model. */
export function formatMcpResult(server: string, tool: string, result: any): ToolResult {
  const parts: string[] = []
  for (const c of Array.isArray(result?.content) ? result.content : []) {
    if (c?.type === 'text') parts.push(String(c.text ?? ''))
    else if (c?.type) parts.push(`[${c.type} content not shown]`)
  }
  if (result?.structuredContent && parts.length === 0)
    parts.push(JSON.stringify(result.structuredContent))
  const text = truncate(parts.join('\n'), MAX_RESULT_CHARS)
  const ok = result?.isError !== true
  return {
    ok,
    content: JSON.stringify({ server, tool, status: ok ? 'ok' : 'error', result: text }),
    summary: `${server}.${tool}: ${ok ? truncate(text.replace(/\s+/g, ' '), 80) || 'ok' : 'error'}`,
  }
}

/** Handlers for the discovered tools. Each call opens a fresh session (servers are few and calls rare). */
export function mcpToolHandlers(
  config: McpConfig,
  tools: McpTool[],
  fetchImpl?: FetchLike
): Record<string, ToolHandler> {
  const out: Record<string, ToolHandler> = {}
  for (const t of tools) {
    const cfg = config.servers[t.server]
    out[t.qualified] = async (args, ctx) => {
      if (!cfg?.allow.includes(t.name)) {
        return { ok: false, content: 'Error: that tool is not allowed.', summary: 'not allowed' }
      }
      try {
        const s = new McpHttpSession(cfg, fetchImpl)
        await s.initialize(ctx.signal)
        const result = await s.request(
          'tools/call',
          { name: t.name, arguments: args ?? {} },
          ctx.signal
        )
        return formatMcpResult(t.server, t.name, result)
      } catch (e) {
        return {
          ok: false,
          content: JSON.stringify({
            server: t.server,
            tool: t.name,
            status: 'unavailable',
            message: `The MCP server "${t.server}" did not answer (${(e as Error).message}). Tell the user; do not guess the result.`,
          }),
          summary: `${t.server} unavailable`,
        }
      }
    }
  }
  return out
}

/** Read-only probe of the Fraymus-Mender sidecar (loopback-only, port 8816 on its own machine). */
export async function menderStatus(
  url = process.env.MENDER_URL,
  fetchImpl: (u: string, i: any) => Promise<any> = globalThis.fetch as any
): Promise<{ available: boolean; reason?: string; status?: unknown }> {
  if (!url)
    return {
      available: false,
      reason: 'MENDER_URL is not set (Mender is not installed or not reachable from NOMAD)',
    }
  try {
    const r = await fetchImpl(`${url.replace(/\/+$/, '')}/status`, {
      signal: AbortSignal.timeout(3000),
    })
    if (!r.ok) return { available: false, reason: `HTTP ${r.status}` }
    const body = await r.json().catch(() => null)
    return { available: true, status: body }
  } catch (e) {
    return { available: false, reason: (e as any)?.cause?.code ?? (e as Error).message }
  }
}
