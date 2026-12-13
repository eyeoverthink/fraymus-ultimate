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
  mp4: 'video/mp4',
} as const
export type MediaExt = keyof typeof MEDIA_TYPES

export const MEDIA_NAME_RE = /^\d{8}-[a-f0-9]{16}\.(png|jpg|webp|wav|mp4)$/

export function mediaAsset(url: unknown, kind: 'image' | 'audio'): string | null {
  const prefix = '/api/agent-media/'
  if (typeof url !== 'string' || !url.startsWith(prefix)) return null
  const name = url.slice(prefix.length)
  if (
    !MEDIA_NAME_RE.test(name) ||
    !MEDIA_TYPES[name.split('.')[1] as MediaExt].startsWith(kind + '/')
  )
    return null
  return name
}

export function mediaDir(): string {
  return process.env.AGENT_MEDIA_DIR || path.join('/app/storage', 'agent-media')
}

/** Inclusive byte offsets for browser playback and seeking. Ignore unsupported multi-range requests. */
export function mediaRange(header: string | undefined, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header ?? '')
  if (!match || (!match[1] && !match[2])) return undefined
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
  return start > end ? null : { start, end }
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
      : a.kind === 'video'
        ? `[🎬 ${alt || 'video'}](${a.url})`
        : `[🔊 ${alt || 'audio'}](${a.url})`
  })
  return lines.length ? `\n\n${lines.join('\n\n')}` : ''
}
