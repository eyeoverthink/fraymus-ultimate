/**
 * FRAYMUS Unsloth Mirror (clean-room: mirrors Unsloth Studio's feature set; no Unsloth code copied; training speed
 * claims are Unsloth's, not verified here). FRAYMUS ECS mapping:
 *   Registry = Model Hub | Synapse = API bus | SVA Gate = Sandbox | Council = Train promotion | Receipts = SHA-256 chain
 * All 12 skill namespaces go through one ToolDispatcher with signed PermissionGrants.
 */
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { writeFile, mkdir } from 'node:fs/promises'
import { Council } from './council.js'
import { Media, type MediaDeps } from './media.js'
import { ReceiptChain, sha256, textItem } from './receipts.js'
import { CATALOG, Registry, type FetchLike } from './registry.js'
import { Research, type ResearchDeps } from './research.js'
import { loadKey, SvaGate, type Executor } from './sva_gate.js'
import { signGrant, type FraymusSkill, type PermissionScope, PERMISSION_SCOPES } from './skill_contract.js'
import { Store } from './store.js'
import { Synapse } from './synapse.js'
import { ToolDispatcher } from './tool_dispatcher.js'
import { DATASET_FORMATS } from './council.js'

export const MIRROR_LABEL = 'Mirror, not copy — no Unsloth code copied; training speed claims are Unsloth\'s, not verified here'

export type MirrorDeps = {
  store?: Store
  chain?: ReceiptChain
  fetchImpl?: FetchLike
  exec: Executor
  research: ResearchDeps
  media: MediaDeps
  ollamaUrl?: string
  publicBase?: string
}

export function createMirror(d: MirrorDeps) {
  const store = d.store ?? new Store()
  const chain = d.chain ?? new ReceiptChain()
  const key = () => loadKey(store.dir)
  const registry = new Registry(store, chain, d.fetchImpl, d.ollamaUrl)
  const council = new Council(store, chain)
  const sva = new SvaGate(store, chain, key, d.exec)
  const research = new Research(store, chain, d.research)
  const media = new Media(store, chain, d.media)
  const synapse = new Synapse(chain, d.publicBase)
  const dispatcher = new ToolDispatcher(chain, key)

  const ok = (output: unknown) => ({ ok: true, output })
  const fromStatus = (o: any) => ({ ok: o.status === 'OK' || o.status === 'QUEUED' || o.status === 'EXPORTED_MANIFEST', blocked: ['BLOCKED', 'REJECTED', 'REFUSED'].includes(o.status), output: o, ...(o.reason || o.error ? { error: String(o.reason ?? o.error) } : {}) })
  const obj = (properties: Record<string, any>, required: string[] = []) => ({ type: 'object' as const, properties, required })

  const skills: FraymusSkill[] = [
    { namespace: 'model_hub', name: 'catalog', description: 'Model catalog with Run/Train capability and Active state', requiredScopes: ['read'], inputSchema: obj({}), execute: async () => ok(await registry.catalog()) },
    {
      namespace: 'model_hub', name: 'set_active', description: 'Set the Active Model (receipted)', requiredScopes: ['write'], inputSchema: obj({ id: { type: 'string' } }, ['id']),
      execute: async (i: any) => { const r = await registry.setActive(String(i?.id ?? '')); return { ok: r.ok, output: r, ...(r.ok ? {} : { error: r.error }) } },
      heal: (i: any) => {
        const raw = String(i?.id ?? '').trim(), key = (x: string) => x.toLowerCase().replace(/[^a-z0-9.]/g, '')
        const hit = CATALOG.find((m) => key(m.id) === key(raw) || key(m.name) === key(raw))
        const n = hit ? hit.id : raw.toLowerCase().replace(/\s+/g, '-')
        return n && n !== i?.id ? { id: n } : null
      },
    },
    {
      namespace: 'inference_api', name: 'chat', description: 'OpenAI-compatible chat completion on the local backend (NOT CONNECTED when none)', requiredScopes: ['gpu'], inputSchema: obj({ model: { type: 'string' }, messages: { type: 'array' } }, ['messages']),
      execute: async (i: any) => {
        const r: any = await registry.chatCompletions({ ...i, stream: false })
        const body = r.upstream ? await r.upstream.json().catch(() => ({})) : r.body
        return { ok: r.status === 200, output: { status: r.status, body, receipt: r.receipt ?? null }, ...(r.status === 200 ? {} : { error: body?.error?.message ?? `HTTP ${r.status}` }) }
      },
    },
    {
      namespace: 'dataset_forge', name: 'register', description: 'Register a dataset (PDF/CSV/JSON) by content hash', requiredScopes: ['write'], inputSchema: obj({ name: { type: 'string' }, format: { type: 'string', enum: [...DATASET_FORMATS] }, text: { type: 'string' }, contentBase64: { type: 'string' } }, ['name', 'format']),
      execute: async (i: any) => {
        if (!DATASET_FORMATS.includes(i?.format)) return { ok: false, blocked: true, output: null, error: `format must be ${DATASET_FORMATS.join('/')}` }
        const data = i.contentBase64 ? Buffer.from(String(i.contentBase64), 'base64') : Buffer.from(String(i.text ?? ''))
        if (!data.length) return { ok: false, blocked: true, output: null, error: 'empty dataset' }
        const ds = { id: randomUUID(), name: String(i.name), format: i.format, bytes: data.length, sha256: sha256(data), created: new Date().toISOString() }
        await store.set('datasets', [...(await store.get<any[]>('datasets', [])), ds])
        const r = await chain.append('mirror:dataset:register', [{ path: ds.name, bytes: ds.bytes, sha256: ds.sha256 }], [], ds.format)
        return ok({ ...ds, receipt: r.hash })
      },
    },
    { namespace: 'train_engine', name: 'queue', description: 'Queue training behind the 008-G evidence gate', requiredScopes: ['gpu', 'write'], inputSchema: obj({ model: {}, dataset: {}, type: {}, rank: {}, evidence: {} }, ['model', 'dataset', 'type', 'rank']), execute: async (i: any) => fromStatus(await council.train(i ?? {})) },
    { namespace: 'train_engine', name: 'jobs', description: 'Train queue', requiredScopes: ['read'], inputSchema: obj({}), execute: async () => ok(await council.jobs()) },
    { namespace: 'model_export', name: 'export', description: 'Export GGUF/FP8 (needs the job train receipt)', requiredScopes: ['write'], inputSchema: obj({ jobId: {}, format: {}, receipt: {} }, ['jobId', 'format', 'receipt']), execute: async (i: any) => fromStatus(await council.export(i ?? {})) },
    { namespace: 'sandbox_exec', name: 'run', description: 'Run Bash/Python in the SVA Gate sandbox (signed handoff required)', requiredScopes: ['exec'], inputSchema: obj({ handoff: { type: 'object' } }, ['handoff']), execute: async (i: any) => fromStatus(await sva.run(i?.handoff)) },
    { namespace: 'browser_use', name: 'action', description: 'Browser Use: open/read/screenshot (logged)', requiredScopes: ['browser', 'network'], inputSchema: obj({ type: { type: 'string' }, url: { type: 'string' } }, ['url']), execute: async (i: any, ctx) => fromStatus(await research.browser({ browser: ctx.grant.scopes.includes('browser') }, i ?? {})) },
    { namespace: 'research_rag', name: 'deep_research', description: 'plan -> search -> read full pages -> cited report', requiredScopes: ['network', 'read'], inputSchema: obj({ question: { type: 'string' }, maxPages: { type: 'integer' } }, ['question']), execute: async (i: any) => fromStatus(await research.deepResearch(String(i?.question ?? ''), { maxPages: i?.maxPages })) },
    { namespace: 'media_studio', name: 'generate', description: 'Video (ffmpeg) / image & video model slots, provenance required', requiredScopes: ['write'], inputSchema: obj({ kind: {}, text: {}, slot: {}, provenance: {} }, ['kind', 'provenance']), execute: async (i: any) => fromStatus(await media.generate(i ?? {})) },
    { namespace: 'media_studio', name: 'slots', description: 'Image/video model slots (CONNECTED / NOT CONNECTED)', requiredScopes: ['read'], inputSchema: obj({}), execute: async () => ok(await media.slots()) },
    { namespace: 'media_studio', name: 'lora_step', description: 'LoRA flow record caption -> rank -> train -> export -> load', requiredScopes: ['write'], inputSchema: obj({ flowId: {}, step: {}, data: {} }, ['step']), execute: async (i: any) => fromStatus(await media.loraStep(i ?? {})) },
    { namespace: 'audio_studio', name: 'tts', description: 'Offline TTS (Piper/Kokoro), provenance required', requiredScopes: ['write'], inputSchema: obj({ text: {}, provenance: {} }, ['text', 'provenance']), execute: async (i: any) => fromStatus(await media.generate({ ...(i ?? {}), kind: 'tts' })) },
    { namespace: 'audio_studio', name: 'stt', description: 'Offline STT (faster-whisper), provenance required', requiredScopes: ['write'], inputSchema: obj({ audioBase64: {}, provenance: {} }, ['audioBase64', 'provenance']), execute: async (i: any) => fromStatus(await media.generate({ ...(i ?? {}), kind: 'stt' })) },
    { namespace: 'agent_bridge', name: 'connect', description: 'fraymus start <agent> --model <active>', requiredScopes: ['read'], inputSchema: obj({ agent: {}, model: {} }, ['agent']), execute: async (i: any) => { const model = i?.model || (await store.get<{ id: string | null }>('active-model', { id: null })).id; return fromStatus(await synapse.connect(String(i?.agent ?? ''), model)) } },
    { namespace: 'remote_tunnel', name: 'check', description: 'Remote exposure guard (LAN / Cloudflare)', requiredScopes: ['remote'], inputSchema: obj({ host: {}, tunnel: {}, password: {} }), execute: async (i: any) => { const g: any = await synapse.checkRemote(i ?? {}); return { ok: g.allowed, blocked: !g.allowed, output: g, ...(g.allowed ? {} : { error: g.reason }) } } },
  ]
  for (const s of skills) dispatcher.register(s)

  return {
    store, chain, registry, council, sva, research, media, synapse, dispatcher,
    label: MIRROR_LABEL,
    async issueGrant(scopes: string[], allowedPaths: string[] = ['/work']) {
      const g = signGrant({ sessionId: randomUUID(), scopes: scopes.filter((s): s is PermissionScope => PERMISSION_SCOPES.includes(s as any)), sandboxEnabled: true, allowedPaths, issuedAt: new Date().toISOString() }, await key())
      const r = await chain.append('mirror:grant:issued', [textItem(g.scopes.join(','))], [], `session ${g.sessionId}`)
      return { grant: g, receipt: r.hash }
    },
  }
}
export type Mirror = ReturnType<typeof createMirror>

/** Real dependencies inside nomad_admin: SearXNG, the page reader, fraymus_voice, ComfyUI relay, the sandbox. */
export async function realDeps(docker: any): Promise<MirrorDeps> {
  const { dockerExecutor } = await import('./executor.js')
  const { browseUrl } = await import('../agent_tools/browse_url.js')
  const { synthesizeSpeech, transcribeAudio } = await import('../agent_tools/voice.js')
  const exec = dockerExecutor(docker)
  const searx = (process.env.SEARXNG_URL || 'http://fraymus_searxng:8080').replace(/\/+$/, '')
  const comfy = (process.env.COMFY_URL || 'http://fraymus_comfy_relay:8188').replace(/\/+$/, '')
  const mediaDir = path.join(process.env.FRAYMUS_MIRROR_DIR || '/app/storage/fraymus-mirror', 'media')
  const sandboxRun = (cmd: string, network: boolean) => exec(cmd, { read: true, write: true, network, browser: network, sandbox: true })
  return {
    exec,
    research: {
      search: async (q) => {
        const r = await fetch(`${searx}/search?q=${encodeURIComponent(q)}&format=json&safesearch=1`, { signal: AbortSignal.timeout(15000) })
        if (!r.ok) return []
        const j: any = await r.json()
        return (j.results ?? []).slice(0, 8).map((x: any) => ({ title: String(x.title ?? ''), url: String(x.url ?? ''), snippet: String(x.content ?? '') }))
      },
      fetchPage: async (url) => {
        const r = await browseUrl(url, { baseUrl: process.env.BROWSE_URL })
        if (!r.ok) return { ok: false, url, status: r.status }
        const j = JSON.parse(r.content)
        return { ok: true, url: j.final_url || url, title: j.title, text: j.markdown }
      },
      screenshot: async (url) => {
        const out = `/work/.mirror/shot-${randomUUID()}.png`
        const r = await sandboxRun(`mkdir -p /work/.mirror && python3 /work/tools/shot.py '${url.replace(/'/g, '')}' ${out} >/work/.mirror/shot.json && sha256sum ${out} | cut -d' ' -f1 && cat /work/.mirror/shot.json`, true)
        const [hash, json] = r.stdout.trim().split('\n')
        let title: string | undefined
        try { title = JSON.parse(json).title } catch { /* none */ }
        return { ok: r.exit === 0, png_sha256: hash, title, detail: r.exit === 0 ? out : r.stderr.slice(0, 300) }
      },
    },
    media: {
      tts: async (text) => { const s = await synthesizeSpeech(text, { baseUrl: process.env.VOICE_URL } as any); return s.ok ? { ok: true, wav: s.wav, engine: s.engine } : { ok: false, message: s.message } },
      stt: async (audio, type) => { const s = await transcribeAudio(audio, type, { baseUrl: process.env.VOICE_URL } as any); return s.ok ? { ok: true, text: s.text } : { ok: false, message: s.message } },
      video: async (text, title, size) => {
        const out = `/work/videos/mirror-${randomUUID()}.mp4`
        const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
        const r = await sandboxRun(`mkdir -p /work/videos && python3 /work/tools/make_video.py --text ${q(text)} --title ${q(title || text.slice(0, 60))} --size ${size} --out ${out} >/dev/null && sha256sum ${out} | cut -d' ' -f1`, false)
        return { ok: r.exit === 0, detail: r.exit === 0 ? 'ok' : r.stderr.slice(-400), mp4_sha256: r.stdout.trim().split('\n').pop(), path: out }
      },
      diffusionModels: async () => {
        try {
          const r = await fetch(`${comfy}/object_info/CheckpointLoaderSimple`, { signal: AbortSignal.timeout(4000) })
          if (!r.ok) return null
          const j: any = await r.json()
          return (j?.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0] ?? []).map(String)
        } catch {
          return null
        }
      },
      saveFile: async (name, data) => {
        await mkdir(mediaDir, { recursive: true })
        const f = path.join(mediaDir, name.replace(/[^\w.-]/g, '_'))
        await writeFile(f, data)
        return f
      },
    },
  }
}
