/**
 * FRAYMUS Mirror, Agent 5: Media + Audio + Provenance.
 * Every generation needs provenance { source: Human | AI | Licensed, prompt, model, lora } or it is REJECTED.
 * TTS / STT use fraymus_voice (Piper / faster-whisper, offline); video uses the sandbox make_video.py (ffmpeg);
 * image/video model slots are only CONNECTED when the diffusion backend really has a matching model.
 */
import { randomUUID } from 'node:crypto'
import type { ReceiptChain } from './receipts.js'
import { dataItem, textItem } from './receipts.js'
import type { Store } from './store.js'

export const PROVENANCE_SOURCES = ['Human', 'AI', 'Licensed'] as const
export type Provenance = { source: (typeof PROVENANCE_SOURCES)[number]; prompt: string; model: string; lora: string | null; license?: string }

export function provenanceProblem(p: any): string | null {
  if (!p || typeof p !== 'object') return 'provenance is required'
  if (!PROVENANCE_SOURCES.includes(p.source)) return `provenance.source must be one of ${PROVENANCE_SOURCES.join('/')}`
  if (typeof p.prompt !== 'string' || !p.prompt.trim()) return 'provenance.prompt is required'
  if (typeof p.model !== 'string' || !p.model.trim()) return 'provenance.model is required'
  if (!(p.lora === null || p.lora === undefined || typeof p.lora === 'string')) return 'provenance.lora must be a string or null'
  if (p.source === 'Licensed' && !(typeof p.license === 'string' && p.license.trim())) return 'provenance.license is required for Licensed'
  return null
}

export const MODEL_SLOTS = [
  { id: 'qwen-image-2.1', kind: 'image', match: /qwen[-_ ]?image/i },
  { id: 'flux', kind: 'image', match: /flux/i },
  { id: 'z-image', kind: 'image', match: /z[-_]?image/i },
  { id: 'wan', kind: 'video', match: /\bwan/i },
  { id: 'ltx', kind: 'video', match: /ltx/i },
] as const

export type MediaDeps = {
  tts?: (text: string) => Promise<{ ok: true; wav: Uint8Array; engine: string } | { ok: false; message: string }>
  stt?: (audio: Uint8Array, type: string) => Promise<{ ok: true; text: string } | { ok: false; message: string }>
  video?: (text: string, title: string, size: string) => Promise<{ ok: boolean; detail: string; mp4_sha256?: string; path?: string }>
  diffusionModels?: () => Promise<string[] | null>
  saveFile?: (name: string, data: Uint8Array) => Promise<string>
}

export const LORA_STEPS = ['caption', 'rank', 'train', 'export', 'load'] as const

export class Media {
  constructor(private store: Store, private chain: ReceiptChain, private deps: MediaDeps) {}

  async slots() {
    const models = await (this.deps.diffusionModels?.() ?? Promise.resolve(null)).catch(() => null)
    return MODEL_SLOTS.map((s) => {
      const hit = models?.find((m) => s.match.test(m)) ?? null
      return { id: s.id, kind: s.kind, status: hit ? 'CONNECTED' : 'NOT CONNECTED', model: hit, detail: models === null ? 'diffusion backend not reachable' : hit ? 'model file present' : 'no matching model installed' }
    })
  }

  async generate(req: { kind?: string; text?: string; title?: string; size?: string; audioBase64?: string; audioType?: string; slot?: string; provenance?: any }) {
    const prob = provenanceProblem(req.provenance)
    if (prob) {
      const r = await this.chain.append('mirror:media:rejected', [textItem(JSON.stringify({ kind: req.kind }))], [], `no generation without provenance: ${prob}`)
      return { status: 'REJECTED' as const, reason: prob, receipt: r.hash }
    }
    const prov = { ...req.provenance, lora: req.provenance.lora ?? null } as Provenance
    const id = randomUUID()
    const meta = { id, source: prov.source, model: prov.model, lora: prov.lora ?? 'none' }
    const done = async (outputs: any[], note: string, extra: Record<string, unknown>) => {
      const r = await this.chain.append(`mirror:media:${req.kind}`, [textItem(prov.prompt)], outputs, note, meta)
      await this.store.log('media', { ts: new Date().toISOString(), id, kind: req.kind, provenance: prov, receipt: r.hash, ...extra })
      return { status: 'OK' as const, id, provenance: prov, receipt: r.hash, ...extra }
    }
    if (req.kind === 'tts') {
      if (!this.deps.tts) return { status: 'NOT CONNECTED' as const, detail: 'voice service' }
      const t = await this.deps.tts(String(req.text ?? prov.prompt))
      if (!t.ok) return { status: 'NOT CONNECTED' as const, detail: t.message }
      const file = (await this.deps.saveFile?.(`${id}.wav`, t.wav)) ?? null
      return done([dataItem(file ?? `${id}.wav`, t.wav)], `tts ${t.engine}`, { file, engine: t.engine, bytes: t.wav.byteLength })
    }
    if (req.kind === 'stt') {
      if (!this.deps.stt) return { status: 'NOT CONNECTED' as const, detail: 'voice service' }
      const audio = Buffer.from(String(req.audioBase64 ?? ''), 'base64')
      if (!audio.length) return { status: 'INVALID' as const, reason: 'audioBase64 is required' }
      const s = await this.deps.stt(audio, req.audioType || 'audio/wav')
      if (!s.ok) return { status: 'NOT CONNECTED' as const, detail: s.message }
      return done([textItem(s.text)], 'stt faster-whisper', { text: s.text })
    }
    if (req.kind === 'video') {
      if (!this.deps.video) return { status: 'NOT CONNECTED' as const, detail: 'sandbox video runner' }
      const v = await this.deps.video(String(req.text ?? prov.prompt), String(req.title ?? ''), req.size === '1080x1920' ? '1080x1920' : '1280x720')
      if (!v.ok) return { status: 'FAILED' as const, detail: v.detail }
      return done([{ path: v.path, sha256: v.mp4_sha256 ?? '' }], 'video make_video.py', { path: v.path, mp4_sha256: v.mp4_sha256 })
    }
    if (req.kind === 'image' || req.kind === 'video_model') {
      const slot = (await this.slots()).find((s) => s.id === req.slot)
      if (!slot) return { status: 'INVALID' as const, reason: `slot must be one of ${MODEL_SLOTS.map((s) => s.id).join(', ')}` }
      return { status: 'NOT CONNECTED' as const, slot, detail: slot.status === 'CONNECTED' ? 'model present, but no workflow for this slot is wired yet' : slot.detail }
    }
    return { status: 'INVALID' as const, reason: 'kind must be tts, stt, video, image or video_model' }
  }

  /** LoRA flow record: caption -> rank -> train -> export -> load, strictly in order, each receipted. */
  async loraStep(req: { flowId?: string; step?: string; data?: any }) {
    const flows = await this.store.get<Record<string, { steps: Array<{ step: string; receipt: string; data: any }> }>>('lora-flows', {})
    const flowId = req.flowId || randomUUID()
    const flow = flows[flowId] ?? { steps: [] }
    const expected = LORA_STEPS[flow.steps.length]
    if (!expected) return { status: 'INVALID' as const, reason: 'flow already complete' }
    if (req.step !== expected) return { status: 'BLOCKED' as const, reason: `next step must be "${expected}"` }
    if (expected === 'rank' && !(Number.isInteger(req.data?.rank) && req.data.rank >= 8 && req.data.rank <= 64)) return { status: 'INVALID' as const, reason: 'rank 8-64' }
    if ((expected === 'train' || expected === 'export') && !/^[0-9a-f]{64}$/.test(String(req.data?.receipt ?? '')))
      return { status: 'BLOCKED' as const, reason: `${expected} step needs the Council ${expected} receipt` }
    const r = await this.chain.append(`mirror:lora:${expected}`, [textItem(JSON.stringify(req.data ?? {}))], [], `flow ${flowId}`, { flow: flowId })
    flow.steps.push({ step: expected, receipt: r.hash, data: req.data ?? {} })
    flows[flowId] = flow
    await this.store.set('lora-flows', flows)
    return { status: 'OK' as const, flowId, step: expected, next: LORA_STEPS[flow.steps.length] ?? null, receipt: r.hash }
  }
}
