/**
 * Fraymus Ultimate (agent tools, stage 3): files the tools make (generated images, spoken replies), kept in NOMAD's
 * storage under agent-media/ and served by GET /api/agent-media/:name. Names are generated here, never taken from
 * a request, and the serving route only accepts names of this exact shape.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import path from 'node:path'

export const MEDIA_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  wav: 'audio/wav',
} as const
export type MediaExt = keyof typeof MEDIA_TYPES

export const MEDIA_NAME_RE = /^\d{8}-[a-f0-9]{16}\.(png|jpg|webp|wav)$/

export function mediaDir(): string {
  return process.env.AGENT_MEDIA_DIR || path.join('/app/storage', 'agent-media')
}

export function newMediaName(ext: MediaExt, now: Date = new Date()): string {
  const day = now.toISOString().slice(0, 10).replaceAll('-', '')
  return `${day}-${randomBytes(8).toString('hex')}.${ext}`
}

export type SavedMedia = { name: string; url: string; path: string; bytes: number }

export async function saveMedia(
  data: Uint8Array,
  ext: MediaExt,
  dir: string = mediaDir()
): Promise<SavedMedia> {
  await mkdir(dir, { recursive: true })
  const name = newMediaName(ext)
  const file = path.join(dir, name)
  await writeFile(file, data, { flag: 'wx' })
  return { name, url: `/api/agent-media/${name}`, path: file, bytes: data.byteLength }
}

/** Markdown appended under an answer for the files its tools made. Audio is a link the chat renders as a player. */
export function artifactMarkdown(
  artifacts: Array<{ kind: string; url: string; alt?: string }>
): string {
  const lines = artifacts.map((a) => {
    const alt = (a.alt ?? '').replace(/[[\]\n]/g, ' ').slice(0, 120)
    return a.kind === 'image'
      ? `![${alt || 'generated image'}](${a.url})`
      : `[🔊 ${alt || 'audio'}](${a.url})`
  })
  return lines.length ? `\n\n${lines.join('\n\n')}` : ''
}
