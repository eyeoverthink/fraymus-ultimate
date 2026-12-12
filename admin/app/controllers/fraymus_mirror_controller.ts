/**
 * FRAYMUS Unsloth Mirror — HTTP surface. Mirror, not copy: no Unsloth code copied; training speed claims are
 * Unsloth's, not verified here.
 *   GET  /mirror                         the 3-surface panel (endpoint bar, command canvas, telemetry drawer)
 *   GET  /api/mirror/status              active model, backend CONNECTED / NOT CONNECTED, train queue, chain state
 *   GET  /api/mirror/skills              the 12 skill namespaces and their required scopes
 *   POST /api/mirror/grant               operator approval: signed PermissionGrant (requires Bearer operator token)
 *   POST /api/mirror/handoff             operator approval: signed SVA handoff (requires Bearer operator token)
 *   POST /api/mirror/skills/:ns/:name    invoke a skill through the ToolDispatcher ({ grant, input, correlationId })
 *   GET  /api/mirror/receipts            receipt feed + chain verification
 *   POST /api/mirror/mcp                 MCP Server Bridge (JSON-RPC 2.0; grant via _meta or x-fraymus-grant header)
 *   GET  /v1/models, POST /v1/chat/completions   OpenAI-compatible, proxied to the local Ollama (503 NOT CONNECTED)
 */
import type { HttpContext } from '@adonisjs/core/http'
import { Readable } from 'node:stream'
import env from '#start/env'
import { createMirror, realDeps, type Mirror } from '../utils/fraymus_mirror/index.js'
import { MIRROR_PANEL_HTML } from '../utils/fraymus_mirror/panel.js'
import { McpBridge, parseGrant } from '../utils/fraymus_mirror/mcp_bridge.js'
import { resolveMirrorOperatorToken } from '../utils/fraymus_mirror/operator_auth.js'

/** Adds the Autonomous UI Agent Squad drawer (its own Vite entry and scoped CSS) to the Mirror panel; the panel still serves if it fails. */
async function withUiSquad(html: string): Promise<string> {
  try {
    const { default: vite } = await import('@adonisjs/vite/services/main')
    const tags = await vite.generateEntryPointsTags(['inertia/app/ui_squad_mount.tsx'])
    return html.replace('</body>', tags.map((t) => t.toString()).join('\n') + '</body>')
  } catch {
    return html
  }
}

let mirrorPromise: Promise<Mirror> | null = null
function mirror(): Promise<Mirror> {
  if (!mirrorPromise) {
    mirrorPromise = (async () => {
      const mod: any = await import('dockerode')
      const Docker = mod.default ?? mod
      return createMirror(await realDeps(new Docker({ socketPath: '/var/run/docker.sock' })))
    })()
    mirrorPromise.catch(() => (mirrorPromise = null))
  }
  return mirrorPromise
}

export default class FraymusMirrorController {
  async panel({ response }: HttpContext) {
    response.header('content-type', 'text/html; charset=utf-8')
    // Inject the operator token so the same-origin panel can mint grants/handoffs; raw POSTs without it are 401.
    const token = resolveMirrorOperatorToken(env.get('FRAYMUS_MIRROR_OPERATOR_TOKEN'), env.get('APP_KEY'))
    const html = MIRROR_PANEL_HTML.replaceAll('__FRAYMUS_OPERATOR_TOKEN__', JSON.stringify(token))
    return response.send(await withUiSquad(html))
  }

  async status() {
    const m = await mirror()
    const [cat, jobs, chain, slots] = await Promise.all([m.registry.catalog(), m.council.jobs(), m.chain.verify(), m.media.slots()])
    return {
      label: m.label,
      endpoint: { openaiBase: m.synapse.baseUrl, lan: 'nomad_admin port as published by compose', tunnel: 'NOT CONNECTED (no tunnel running)' },
      activeModel: cat.active,
      backend: cat.backend.status === 'CONNECTED' ? { status: 'CONNECTED', url: cat.backend.url, models: cat.backend.models.length } : cat.backend,
      gpu: 'not measured here (Ollama reports what it runs on)',
      models: cat.models,
      trainQueue: jobs,
      mediaSlots: slots,
      receipts: chain,
      skills: m.dispatcher.namespaces(),
    }
  }

  async skills() {
    return (await mirror()).dispatcher.list()
  }

  async grant({ request }: HttpContext) {
    const scopes = request.input('scopes')
    return (await mirror()).issueGrant(Array.isArray(scopes) ? scopes.map(String) : [])
  }

  async handoff({ request }: HttpContext) {
    const b = request.body()
    return (await mirror()).sva.sign({ lang: b.lang, code: b.code, permissions: b.permissions, approved: b.approved === true, approver: b.approver })
  }

  async invoke({ request, params, response }: HttpContext) {
    const b = request.body()
    const r = await (await mirror()).dispatcher.dispatch(`${params.ns}.${params.name}`, b.input ?? {}, b.grant, b.correlationId || undefined)
    return response.status(r.status === 'BLOCKED' ? 403 : 200).json(r)
  }

  async receipts({ request }: HttpContext) {
    const m = await mirror()
    const limit = Math.min(200, Math.max(1, Number(request.input('limit')) || 30))
    const lines = await m.chain.lines()
    return { verify: await m.chain.verify(), feed: lines.slice(-limit).reverse().map((l) => JSON.parse(l)) }
  }

  async mcp({ request, response }: HttpContext) {
    const m = await mirror()
    const bridge = new McpBridge(m.dispatcher, { version: '1.0.0' })
    const grant = parseGrant(request.header('x-fraymus-grant'))
    const out = await bridge.handle(request.body(), { grant })
    if (out === null) return response.status(202).send('')
    return response.status(200).json(out)
  }

  async models({ response }: HttpContext) {
    const r = await (await mirror()).registry.openaiModels()
    return response.status(r.status).json(r.body)
  }

  async chat({ request, response }: HttpContext) {
    const r: any = await (await mirror()).registry.chatCompletions(request.body())
    if (!r.upstream) return response.status(r.status).json(r.body)
    response.status(r.upstream.status)
    response.header('x-fraymus-receipt', r.receipt)
    if (request.body().stream && r.upstream.body) {
      response.header('content-type', r.upstream.headers.get('content-type') || 'text/event-stream')
      return response.stream(Readable.fromWeb(r.upstream.body))
    }
    return response.json(await r.upstream.json())
  }
}
