/**
 * Fraymus Ultimate (agent tools, stage 3): speech for the chat page. Speak a reply through /api/voice/tts (Kokoro or
 * Piper on this server) and turn recorded or chosen audio into text through /api/voice/stt (faster-whisper).
 */

let current: HTMLAudioElement | null = null

/** Strip what should not be read aloud: generated-media links, code, markdown symbols. */
export function speakableText(markdown: string): string {
  return markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[🔊[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[`*_#>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 2000)
}

export function stopSpeaking() {
  current?.pause()
  current = null
}

export async function speak(markdown: string): Promise<void> {
  const text = speakableText(markdown)
  if (!text) return
  stopSpeaking()
  const res = await fetch('/api/voice/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  })
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(body?.message || `Speech failed (HTTP ${res.status})`)
  }
  const url = URL.createObjectURL(await res.blob())
  const audio = new Audio(url)
  current = audio
  audio.onended = () => URL.revokeObjectURL(url)
  await audio.play()
}

export async function transcribe(audio: Blob, filename = 'speech.webm'): Promise<string> {
  const form = new FormData()
  form.append('audio', audio, filename)
  const res = await fetch('/api/voice/stt', { method: 'POST', body: form })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body?.message || `Transcription failed (HTTP ${res.status})`)
  return String(body.text ?? '')
}

/** Recording needs a secure page (https or localhost); over plain http the mic button opens a file picker instead. */
export function canRecord(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof MediaRecorder !== 'undefined'
  )
}
