/**
 * FRAYMUS Mirror: JSON-RPC 2.0 MCP Server Bridge (zero extra dependencies).
 * Exposes the mirror's skills (12 namespaces) as MCP tools so Claude Code, Codex, Hermes and OpenClaw can connect
 * (stdio via tools/fraymus-mcp.mjs, or HTTP POST /api/mirror/mcp). Every tools/call goes through the ToolDispatcher,
 * so the signed PermissionGrant / SVA Gate is always enforced: the bridge never issues or widens a grant, and a call
 * without a valid grant comes back BLOCKED (isError) with its receipt.
 */
export const MCP_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const
export const MCP_SERVER_NAME = 'fraymus-mirror'
export const MCP_GRANT_META_KEY = 'fraymus/grant'
export const TOOL_SEP = '__'

export const JSONRPC_ERRORS = {
  PARSE: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL: -32603,
} as const

export type JsonRpcId = string | number | null
export type JsonRpcRequest = { jsonrpc: '2.0'; id?: JsonRpcId; method: string; params?: any }
export type JsonRpcResponse =
  | { jsonrpc: '2.0'; id: JsonRpcId; result: any }
  | { jsonrpc: '2.0'; id: JsonRpcId; error: { code: number; message: string; data?: any } }

/** The subset of ToolDispatcher the bridge needs (keeps the bridge testable and dependency-free). */
export interface DispatcherLike {
  list(): Array<{ id: string; namespace: string; name: string; description: string; requiredScopes: string[]; inputSchema: any }>
  dispatch(toolName: string, args: unknown, grant: any, correlationId?: string): Promise<{ status: string; output: unknown; error?: string; receipt: { receiptId: string } & Record<string, any> }>
}

export type McpBridgeOptions = {
  version?: string
  /** Grant used when a call carries none (e.g. loaded from FRAYMUS_MCP_GRANT_FILE by the operator). Never minted here. */
  defaultGrant?: () => Promise<any> | any
}

export const toolNameFor = (id: string) => id.replace('.', TOOL_SEP)
export const skillIdFor = (tool: string) => {
  const i = tool.indexOf(TOOL_SEP)
  return i < 0 ? tool : `${tool.slice(0, i)}.${tool.slice(i + TOOL_SEP.length)}`
}

const ok = (id: JsonRpcId, result: any): JsonRpcResponse => ({ jsonrpc: '2.0', id, result })
const fail = (id: JsonRpcId, code: number, message: string, data?: any): JsonRpcResponse => ({ jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } })
const READ_ONLY = new Set(['read'])

export class McpBridge {
  constructor(private dispatcher: DispatcherLike, private opts: McpBridgeOptions = {}) {}

  tools() {
    return this.dispatcher.list().map((s) => ({
      name: toolNameFor(s.id),
      title: s.id,
      description: `${s.description} [requires grant scopes: ${s.requiredScopes.join(', ') || 'none'}]`,
      inputSchema: s.inputSchema ?? { type: 'object', properties: {} },
      annotations: { readOnlyHint: s.requiredScopes.every((x) => READ_ONLY.has(x)), openWorldHint: s.requiredScopes.includes('network') },
    }))
  }

  /** Handle one JSON-RPC message or a batch. Returns null when nothing must be sent back (notifications). */
  async handle(msg: unknown, ctx: { grant?: any } = {}): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
    if (Array.isArray(msg)) {
      if (!msg.length) return fail(null, JSONRPC_ERRORS.INVALID_REQUEST, 'empty batch')
      const out = (await Promise.all(msg.map((m) => this.one(m, ctx)))).filter((r): r is JsonRpcResponse => r !== null)
      return out.length ? out : null
    }
    return this.one(msg, ctx)
  }

  /** Parse + handle a raw JSON string (stdio / HTTP body). */
  async handleText(text: string, ctx: { grant?: any } = {}) {
    let msg: unknown
    try {
      msg = JSON.parse(text)
    } catch {
      return fail(null, JSONRPC_ERRORS.PARSE, 'parse error')
    }
    return this.handle(msg, ctx)
  }

  private async one(m: any, ctx: { grant?: any }): Promise<JsonRpcResponse | null> {
    if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0' || typeof m.method !== 'string')
      return fail(m && typeof m === 'object' && 'id' in m ? m.id ?? null : null, JSONRPC_ERRORS.INVALID_REQUEST, 'invalid JSON-RPC 2.0 request')
    const isNotification = !('id' in m)
    const id: JsonRpcId = isNotification ? null : m.id
    try {
      const res = await this.route(m as JsonRpcRequest, id, ctx)
      return isNotification ? null : res
    } catch (e) {
      return isNotification ? null : fail(id, JSONRPC_ERRORS.INTERNAL, (e as Error).message)
    }
  }

  private async route(m: JsonRpcRequest, id: JsonRpcId, ctx: { grant?: any }): Promise<JsonRpcResponse> {
    switch (m.method) {
      case 'initialize': {
        const asked = String(m.params?.protocolVersion ?? '')
        const protocolVersion = (MCP_PROTOCOL_VERSIONS as readonly string[]).includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0]
        return ok(id, {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: MCP_SERVER_NAME, version: this.opts.version ?? '1.0.0' },
          instructions:
            'FRAYMUS Mirror skills. Every tools/call needs a signed PermissionGrant issued by the operator (POST /api/mirror/grant with Authorization: Bearer <FRAYMUS_MIRROR_OPERATOR_TOKEN or APP_KEY>); ' +
            'pass it as params._meta["fraymus/grant"], the x-fraymus-grant header, or FRAYMUS_MCP_GRANT_FILE for the stdio CLI. ' +
            'Calls without a valid grant are BLOCKED and receipted.',
        })
      }
      case 'notifications/initialized':
      case 'notifications/cancelled':
        return ok(id, {})
      case 'ping':
        return ok(id, {})
      case 'tools/list':
        return ok(id, { tools: this.tools() })
      case 'tools/call': {
        const name = m.params?.name
        if (typeof name !== 'string' || !name) return fail(id, JSONRPC_ERRORS.INVALID_PARAMS, 'tools/call needs params.name')
        const skillId = skillIdFor(name)
        if (!this.dispatcher.list().some((s) => s.id === skillId)) return fail(id, JSONRPC_ERRORS.INVALID_PARAMS, `unknown tool: ${name}`)
        const args = m.params?.arguments ?? {}
        if (typeof args !== 'object' || Array.isArray(args)) return fail(id, JSONRPC_ERRORS.INVALID_PARAMS, 'arguments must be an object')
        const grant = m.params?._meta?.[MCP_GRANT_META_KEY] ?? ctx.grant ?? (await this.opts.defaultGrant?.()) ?? null
        const corr = typeof m.params?._meta?.correlationId === 'string' ? m.params._meta.correlationId : undefined
        const r = await this.dispatcher.dispatch(skillId, args, grant, corr)
        const isError = !(r.status === 'OK' || r.status === 'HEALED')
        const structured = { status: r.status, output: r.output ?? null, ...(r.error ? { error: r.error } : {}), receipt: r.receipt?.receiptId ?? null }
        const text = isError ? `${r.status}: ${r.error ?? 'failed'} (receipt ${structured.receipt})` : JSON.stringify(structured)
        return ok(id, { content: [{ type: 'text', text }], structuredContent: structured, isError })
      }
      default:
        return fail(id, JSONRPC_ERRORS.METHOD_NOT_FOUND, `method not found: ${m.method}`)
    }
  }
}

/** Decode a grant passed as JSON or base64(JSON); accepts the { grant, receipt } shape POST /api/mirror/grant returns. */
export function parseGrant(raw: unknown): any | null {
  if (!raw) return null
  if (typeof raw === 'object') return (raw as any).grant ?? raw
  const s = String(raw).trim()
  for (const t of [s, (() => { try { return Buffer.from(s, 'base64').toString('utf8') } catch { return '' } })()]) {
    try {
      const j = JSON.parse(t)
      if (j && typeof j === 'object') return j.grant ?? j
    } catch { /* next */ }
  }
  return null
}
