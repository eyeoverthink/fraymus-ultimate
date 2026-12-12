/**
 * FRAYMUS Mirror, Agent 6: Synapse = API bus + remote exposure guard + Connect Agents.
 * Exposing the API beyond loopback (LAN -H 0.0.0.0 or a Cloudflare tunnel) is REFUSED without a password, and tools
 * are always disabled when public. Connect Agents prints the OpenAI-compatible config for an agent CLI.
 */
import { randomUUID } from 'node:crypto'
import type { ReceiptChain } from './receipts.js'
import { sha256, textItem } from './receipts.js'

export const AGENTS = ['claude', 'codex', 'vscode', 'opencode', 'hermes', 'openclaw'] as const
export const MIN_PASSWORD = 12
const LOOPBACK = /^(127\.\d+\.\d+\.\d+|localhost|::1)$/i

export function remoteGuard(o: { host?: string; tunnel?: string | null; password?: string; disableTools?: boolean }) {
  const host = String(o.host ?? '127.0.0.1').trim()
  const isPublic = !!o.tunnel || !LOOPBACK.test(host)
  if (isPublic && !(typeof o.password === 'string' && o.password.length >= MIN_PASSWORD))
    return { allowed: false as const, public: true, reason: `refusing to expose ${o.tunnel ? `a ${o.tunnel} tunnel` : `-H ${host}`} without a password (>= ${MIN_PASSWORD} characters)` }
  return {
    allowed: true as const,
    public: isPublic,
    host,
    tunnel: o.tunnel ?? null,
    disableTools: isPublic ? true : o.disableTools === true,
    passwordSha256: o.password ? sha256(o.password) : null,
    command: `fraymus serve -H ${host}${o.tunnel ? ` --tunnel ${o.tunnel}` : ''}${isPublic ? ' --password ****** --disable-tools' : ''}`,
  }
}

export function agentConfig(agent: string, model: string, baseUrl: string) {
  const env = { OPENAI_BASE_URL: baseUrl, OPENAI_API_KEY: 'fraymus-local', OPENAI_MODEL: model }
  const notes: Record<string, { launch: string; note: string }> = {
    claude: { launch: 'claude', note: 'Claude Code speaks the Anthropic API, not OpenAI: it needs an Anthropic-compatible proxy in front of this endpoint (not included).' },
    codex: { launch: `codex -c model_provider=fraymus -c model_providers.fraymus.base_url=${baseUrl} -c model_providers.fraymus.env_key=OPENAI_API_KEY -m ${model}`, note: 'Codex CLI custom provider.' },
    vscode: { launch: 'code .', note: `In Continue / any OpenAI-compatible extension: provider "openai", apiBase ${baseUrl}, model ${model}.` },
    opencode: { launch: `opencode --model fraymus/${model}`, note: `opencode.json: provider "fraymus" with npm "@ai-sdk/openai-compatible", options.baseURL ${baseUrl}.` },
    hermes: { launch: 'hermes', note: 'Reads OPENAI_BASE_URL / OPENAI_API_KEY / OPENAI_MODEL.' },
    openclaw: { launch: 'openclaw', note: 'Reads OPENAI_BASE_URL / OPENAI_API_KEY / OPENAI_MODEL.' },
  }
  const mcp = { command: 'node', args: ['tools/fraymus-mcp.mjs'], env: { FRAYMUS_URL: baseUrl.replace(/\/v1\/?$/, ''), FRAYMUS_MCP_GRANT_FILE: '~/.fraymus/grant.json' } }
  return { env, ...notes[agent], mcp }
}

export class Synapse {
  constructor(private chain: ReceiptChain, readonly baseUrl = process.env.FRAYMUS_MIRROR_PUBLIC_BASE || 'http://localhost:8085/v1') {}

  async checkRemote(o: Parameters<typeof remoteGuard>[0]) {
    const g = remoteGuard(o)
    const r = await this.chain.append(g.allowed ? 'mirror:synapse:remote_allowed' : 'mirror:synapse:remote_refused', [textItem(JSON.stringify({ host: o.host, tunnel: o.tunnel ?? null }))], [], g.allowed ? g.command : g.reason, { public: g.public })
    return { ...g, receipt: r.hash, note: 'Validation only: this does not open a tunnel or rebind the server.' }
  }

  async connect(agent: string, model: string | null) {
    if (!AGENTS.includes(agent as any)) return { status: 'INVALID' as const, reason: `agent must be one of ${AGENTS.join(', ')}` }
    if (!model) return { status: 'INVALID' as const, reason: 'no model: pass --model or set an Active Model first' }
    const correlationId = randomUUID()
    const cfg = agentConfig(agent, model, this.baseUrl)
    const r = await this.chain.append('mirror:synapse:connect', [textItem(`${agent} ${model}`)], [textItem(JSON.stringify(cfg.env))], `fraymus start ${agent}`, { correlation: correlationId, agent })
    return { status: 'OK' as const, correlationId, agent, model, ...cfg, receipt: r.hash }
  }
}
