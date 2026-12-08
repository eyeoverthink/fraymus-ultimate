/**
 * Fraymus Ultimate (agent tools, stage 3): speech in and out through the fraymus_voice container, which reads the
 * studio's Kokoro and Piper voices and the faster-whisper small.en model from D:\Models, mounted read-only. It runs
 * on the CPU, so it does not use the graphics card or the GPU lock.
 */
import type { ToolResult } from './agent_loop.js'

export const DEFAULT_VOICE_URL = 'http://fraymus_voice:8080'
export const MAX_TTS_CHARS = 2000

type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: any; signal?: AbortSignal }
) => Promise<{
  ok: boolean
  status: number
  headers: { get: (k: string) => string | null }
  json: () => Promise<any>
  arrayBuffer: () => Promise<ArrayBuffer>
}>

export type VoiceOptions = {
  baseUrl?: string
  fetchImpl?: FetchLike
  timeoutMs?: number
  signal?: AbortSignal
}

const fetchOf = (o: VoiceOptions) => o.fetchImpl ?? (globalThis.fetch as unknown as FetchLike)
const baseOf = (o: VoiceOptions) => (o.baseUrl || DEFAULT_VOICE_URL).replace(/\/+$/, '')
const timeout = (o: VoiceOptions, dflt: number) =>
  o.signal
    ? AbortSignal.any([o.signal, AbortSignal.timeout(o.timeoutMs ?? dflt)])
    : AbortSignal.timeout(o.timeoutMs ?? dflt)

export type SpeechResult =
  | { ok: true; wav: Uint8Array; engine: string; voice: string; seconds?: number }
  | { ok: false; status: 'unavailable' | 'error'; message: string }

/** Text to WAV: Kokoro first, Piper if Kokoro fails (the service decides). */
export async function synthesizeSpeech(
  text: string,
  opts: VoiceOptions & { voice?: string } = {}
): Promise<SpeechResult> {
  const clean = text.replace(/\s+/g, ' ').trim().slice(0, MAX_TTS_CHARS)
  if (!clean) return { ok: false, status: 'error', message: 'no text to speak' }
  try {
    const r = await fetchOf(opts)(`${baseOf(opts)}/tts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: clean, ...(opts.voice ? { voice: opts.voice } : {}) }),
      signal: timeout(opts, 120_000),
    })
    if (!r.ok) {
      const body = await r.json().catch(() => ({}))
      return {
        ok: false,
        status: 'error',
        message: body?.message ?? `voice service HTTP ${r.status}`,
      }
    }
    return {
      ok: true,
      wav: new Uint8Array(await r.arrayBuffer()),
      engine: r.headers.get('x-tts-engine') ?? 'unknown',
      voice: r.headers.get('x-tts-voice') ?? '',
      seconds: Number(r.headers.get('x-audio-seconds')) || undefined,
    }
  } catch (e) {
    return {
      ok: false,
      status: 'unavailable',
      message: `voice service not reachable: ${(e as Error).message}`,
    }
  }
}

export type TranscriptResult =
  | { ok: true; text: string; language?: string; seconds?: number }
  | { ok: false; status: 'unavailable' | 'error'; message: string }

/** Audio (wav, webm, ogg, mp3, m4a) to text with faster-whisper small.en. */
export async function transcribeAudio(
  audio: Uint8Array,
  contentType: string,
  opts: VoiceOptions = {}
): Promise<TranscriptResult> {
  if (!audio.byteLength) return { ok: false, status: 'error', message: 'no audio' }
  try {
    const r = await fetchOf(opts)(`${baseOf(opts)}/stt`, {
      method: 'POST',
      headers: { 'content-type': contentType || 'application/octet-stream' },
      body: audio,
      signal: timeout(opts, 180_000),
    })
    const body = await r.json().catch(() => ({}))
    if (!r.ok || typeof body?.text !== 'string') {
      return {
        ok: false,
        status: 'error',
        message: body?.message ?? `voice service HTTP ${r.status}`,
      }
    }
    return { ok: true, text: body.text, language: body.language, seconds: body.seconds }
  } catch (e) {
    return {
      ok: false,
      status: 'unavailable',
      message: `voice service not reachable: ${(e as Error).message}`,
    }
  }
}

/** The synthesize_audio tool: speak a text and put a player under the answer. */
export async function synthesizeAudioTool(
  args: { text?: unknown; voice?: unknown },
  deps: VoiceOptions & { save: (wav: Uint8Array) => Promise<{ url: string }> }
): Promise<ToolResult> {
  const text = typeof args.text === 'string' ? args.text : ''
  const r = await synthesizeSpeech(text, {
    ...deps,
    voice: typeof args.voice === 'string' ? args.voice : undefined,
  })
  if (!r.ok) {
    return {
      ok: false,
      content: JSON.stringify({
        status: r.status,
        message: `${r.message}. Tell the user speech is unavailable; do not claim you produced audio.`,
      }),
      summary: r.status === 'unavailable' ? 'speech unavailable' : 'speech failed',
    }
  }
  const saved = await deps.save(r.wav)
  return {
    ok: true,
    content: JSON.stringify({
      status: 'ok',
      audio_url: saved.url,
      engine: r.engine,
      voice: r.voice,
      seconds: r.seconds,
      note: 'A player for this audio is shown to the user under your answer automatically: do not paste its URL or a link to it.',
    }),
    summary: `spoke ${r.seconds ? `${r.seconds.toFixed(1)} s` : 'audio'} (${r.engine})`,
    artifact: { kind: 'audio', url: saved.url, alt: text.slice(0, 80) },
  }
}
