/**
 * Fraymus Ultimate (agent tools, stage 3): files the tools made, and speech in and out for the chat page.
 *
 *   GET  /api/agent-media/:name   a generated image or spoken reply from NOMAD storage
 *   POST /api/voice/tts           {text, voice?} -> audio/wav (the "Speak" button)
 *   POST /api/voice/stt           multipart "audio" -> {text} (the microphone button)
 *   GET  /api/voice/status        whether the voice service answers
 */
import type { HttpContext } from '@adonisjs/core/http'
import { createReadStream } from 'node:fs'
import { readFile, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  MEDIA_NAME_RE,
  MEDIA_TYPES,
  mediaDir,
  mediaRange,
  type MediaExt,
} from '../utils/agent_media.js'
import { synthesizeSpeech, transcribeAudio } from '../utils/agent_tools/voice.js'

const AUDIO_EXTS = ['wav', 'webm', 'ogg', 'oga', 'mp3', 'm4a', 'mp4', 'flac', 'aac', 'weba']

export default class AgentMediaController {
  async show({ params, request, response }: HttpContext) {
    const name = String(params.name ?? '')
    if (!MEDIA_NAME_RE.test(name)) return response.status(404).send({ message: 'not found' })
    const file = path.join(mediaDir(), name)
    try {
      const info = await stat(file)
      const ext = name.split('.').pop() as MediaExt
      const range = mediaRange(request.header('range'), info.size)
      response.header('Accept-Ranges', 'bytes')
      if (range === null) {
        response.header('Content-Range', `bytes */${info.size}`)
        return response.status(416).send('')
      }
      if (range) {
        response.status(206)
        response.header('Content-Range', `bytes ${range.start}-${range.end}/${info.size}`)
      }
      response.header('Content-Type', MEDIA_TYPES[ext])
      response.header('Content-Length', String(range ? range.end - range.start + 1 : info.size))
      response.header('Cache-Control', 'private, max-age=31536000, immutable')
      response.header('X-Content-Type-Options', 'nosniff')
      return response.stream(createReadStream(file, range))
    } catch {
      return response.status(404).send({ message: 'not found' })
    }
  }

  async tts({ request, response }: HttpContext) {
    if (!process.env.VOICE_URL)
      return response.status(503).send({ message: 'Speech is not set up.' })
    const text = String(request.input('text', '') ?? '')
    const voice = request.input('voice', null)
    if (!text.trim()) return response.status(422).send({ message: 'No text to speak.' })
    const r = await synthesizeSpeech(text, {
      baseUrl: process.env.VOICE_URL,
      voice: typeof voice === 'string' ? voice : undefined,
    })
    if (!r.ok)
      return response.status(r.status === 'unavailable' ? 503 : 502).send({ message: r.message })
    response.header('Content-Type', 'audio/wav')
    response.header('X-TTS-Engine', r.engine)
    if (r.seconds) response.header('X-Audio-Seconds', r.seconds.toFixed(2))
    response.header('Cache-Control', 'no-store')
    return response.send(Buffer.from(r.wav))
  }

  async stt({ request, response }: HttpContext) {
    if (!process.env.VOICE_URL)
      return response.status(503).send({ message: 'Speech input is not set up.' })
    const file = request.file('audio', { size: '25mb', extnames: AUDIO_EXTS })
    if (!file || !file.tmpPath) return response.status(422).send({ message: 'No audio received.' })
    try {
      if (!file.isValid)
        return response.status(422).send({ message: file.errors[0]?.message ?? 'Invalid audio.' })
      const audio = await readFile(file.tmpPath)
      const r = await transcribeAudio(
        new Uint8Array(audio),
        file.headers?.['content-type'] ?? `audio/${file.extname ?? 'wav'}`,
        { baseUrl: process.env.VOICE_URL }
      )
      if (!r.ok)
        return response.status(r.status === 'unavailable' ? 503 : 502).send({ message: r.message })
      return { text: r.text, language: r.language, seconds: r.seconds }
    } finally {
      await rm(file.tmpPath, { force: true }).catch(() => undefined)
    }
  }

  async status({}: HttpContext) {
    const base = process.env.VOICE_URL
    if (!base) return { available: false }
    try {
      const r = await fetch(`${base.replace(/\/+$/, '')}/health`, {
        signal: AbortSignal.timeout(3000),
      })
      const body = (await r.json().catch(() => ({}))) as Record<string, unknown>
      return { available: r.ok, ...body }
    } catch {
      return { available: false }
    }
  }
}
