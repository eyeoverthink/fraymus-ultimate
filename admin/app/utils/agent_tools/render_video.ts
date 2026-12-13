import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { mediaAsset, mediaDir, saveMedia } from '../agent_media.js'
import type { ToolResult } from './agent_loop.js'

const exec = promisify(execFile)
const formats = { landscape: [1280, 720], portrait: [720, 1280], square: [960, 960] }
const moves = ['still', 'push_in', 'pull_out', 'pan_left', 'pan_right']
const fps = 24
let busy = false

const NEED_IMAGE =
  'No valid image_url yet. Do not ask the user and do not guess a URL: write a short visual prompt yourself from the request, call generate_image now, then call render_video again with the image_url it returns.'
// Fonts that ship in the admin image, first one found wins.
const FONTS = [
  '/usr/share/fonts/opentype/urw-base35/NimbusSans-Bold.otf',
  '/usr/share/fonts/truetype/noto/NotoSansMono-Bold.ttf',
]

/** Plain one-line text for an overlay: control characters and runs of whitespace collapse, length is capped. */
export function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const t = value.replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
  return t || undefined
}

/** Greedy word wrap; a word longer than the line is split. */
export function wrapText(text: string, maxChars: number): string {
  const lines: string[] = []
  let line = ''
  for (let word of text.split(' ')) {
    while (word.length > maxChars) {
      if (line) lines.push(line)
      lines.push(word.slice(0, maxChars))
      line = ''
      word = word.slice(maxChars)
    }
    if (line && line.length + 1 + word.length > maxChars) {
      lines.push(line)
      line = word
    } else line = line ? line + ' ' + word : word
  }
  if (line) lines.push(line)
  return lines.join('\n')
}

export const videoSchema = {
  type: 'function',
  function: {
    name: 'render_video',
    description:
      'Turn 1–6 generated pictures into a local MP4 (max 30 s; shot seconds add up to the video length). No image_url yet? Call generate_image first and write its prompt yourself, never ask the user for one and never invent URLs. Optional title and per-shot text are burned into the video. Leave audio out unless you have a synthesize_audio URL.',
    parameters: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: Object.keys(formats) },
        audio: { type: 'string', description: 'Optional WAV URL from synthesize_audio; omit for a silent video' },
        title: { type: 'string', description: 'Title shown at the top for the whole video (optional, 80 characters)' },
        shots: {
          type: 'array',
          minItems: 1,
          maxItems: 6,
          items: {
            type: 'object',
            properties: {
              image: { type: 'string', description: 'image_url returned by generate_image' },
              text: { type: 'string', description: 'Caption shown during this shot (optional, 120 characters)' },
              seconds: { type: 'integer', minimum: 1, maximum: 10 },
              motion: { type: 'string', enum: moves },
            },
            required: ['image', 'seconds'],
          },
        },
      },
      required: ['shots'],
    },
  },
}

export function storyboard(args: Record<string, unknown>) {
  const format = args.format ?? 'landscape'
  if (typeof format !== 'string' || !Object.hasOwn(formats, format))
    throw new Error('Unknown format')
  const [width, height] = formats[format as keyof typeof formats]
  if (!Array.isArray(args.shots) || !args.shots.length || args.shots.length > 6)
    throw new Error('Provide 1–6 shots')
  let duration = 0
  const shots = args.shots.map((shot) => {
    const image = mediaAsset(shot?.image, 'image')
    if (!image) throw new Error(NEED_IMAGE)
    const seconds = shot.seconds
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 10)
      throw new Error('Each shot needs 1–10 whole seconds')
    duration += seconds
    const motion = shot.motion ?? 'still'
    if (!moves.includes(motion)) throw new Error('Unknown camera move')
    return { image, frames: seconds * fps, motion: String(motion), text: cleanText(shot.text, 120) }
  })
  if (duration > 30) throw new Error('Maximum duration is 30 seconds')
  // An empty or blank audio field means "no narration", the same as leaving it out.
  const blank = args.audio == null || (typeof args.audio === 'string' && !args.audio.trim())
  const audio = blank ? null : mediaAsset(args.audio, 'audio')
  if (!blank && !audio) throw new Error('audio must be a WAV URL from synthesize_audio; leave it out for a silent video')
  return { shots, width, height, duration, audio, title: cleanText(args.title, 80) }
}

type Board = ReturnType<typeof storyboard>

type Overlays = { font: string; title: string | null; shots: Array<string | null> }
const SAFE_PATH = /^[A-Za-z0-9_./-]+$/

/** drawtext reads its text from a file (expansion off), so the text never touches the filter syntax or a shell. */
function overlay(font: string, file: string, size: number, y: string) {
  if (!SAFE_PATH.test(font) || !SAFE_PATH.test(file)) throw new Error('Unsafe overlay path')
  return (
    'drawtext=fontfile=' + font + ':textfile=' + file + ':expansion=none:fontcolor=white:fontsize=' + size +
    ':borderw=' + Math.max(2, Math.round(size / 14)) + ':bordercolor=black:x=(w-text_w)/2:y=' + y
  )
}
const titleSize = (b: Board) => Math.round(Math.min(b.width, b.height) / 9)
const captionSize = (b: Board) => Math.round(Math.min(b.width, b.height) / 16)

export function filters(board: Board, over?: Overlays) {
  const { shots, width, height } = board
  const tracks = shots.map(({ frames, motion }, i) => {
    const t = `on/${frames - 1}`
    const zoom =
      motion === 'push_in'
        ? `1+0.16*${t}`
        : motion === 'pull_out'
          ? `1.16-0.16*${t}`
          : motion.startsWith('pan_')
            ? '1.16'
            : '1'
    const x = motion === 'pan_left' ? `1-${t}` : motion === 'pan_right' ? t : '0.5'
    const cap = over?.shots[i] ? ',' + overlay(over.font, over.shots[i]!, captionSize(board), 'h*0.74-text_h/2') : ''
    return (
      `[${i}:v]scale=${width * 2}:${height * 2}:force_original_aspect_ratio=increase,` +
      `crop=${width * 2}:${height * 2},format=yuv444p,` +
      `zoompan=z='${zoom}':x='(iw-iw/zoom)*(${x})':y='(ih-ih/zoom)/2':d=${frames}:s=${width}x${height}:fps=${fps},` +
      `trim=end_frame=${frames},setsar=1,format=yuv420p${cap}[v${i}]`
    )
  })
  const joined = tracks.join(';') + ';' + shots.map((_, i) => `[v${i}]`).join('') + `concat=n=${shots.length}:v=1:a=0`
  return over?.title
    ? joined + '[cat];[cat]' + overlay(over.font, over.title, titleSize(board), 'h*0.1') + '[out]'
    : joined + '[out]'
}

/** Writes each overlay text, wrapped to the frame width, into the temp dir. null: text wanted but no font exists. */
async function writeOverlays(board: Board, dir: string): Promise<Overlays | null> {
  const none: Overlays = { font: '', title: null, shots: board.shots.map(() => null) }
  if (!board.title && !board.shots.some((s) => s.text)) return none
  let font = ''
  for (const f of FONTS) {
    if (await access(f).then(() => true, () => false)) {
      font = f
      break
    }
  }
  if (!font) return null
  const put = async (name: string, text: string, size: number) => {
    const file = join(dir, name)
    const chars = Math.max(6, Math.floor((board.width * 0.86) / (size * 0.6)))
    await writeFile(file, wrapText(text, chars))
    return file
  }
  return {
    font,
    title: board.title ? await put('title.txt', board.title, titleSize(board)) : null,
    shots: await Promise.all(
      board.shots.map((s, i) => (s.text ? put('shot' + i + '.txt', s.text, captionSize(board)) : null))
    ),
  }
}

function failure(message: string, status = 'error'): ToolResult {
  return { ok: false, content: JSON.stringify({ status, message }), summary: message }
}

/** No shell, remote inputs, arbitrary file paths or user filter expressions. One encode per admin. */
export async function renderVideo(
  args: Record<string, unknown>,
  signal?: AbortSignal,
  dir = mediaDir()
): Promise<ToolResult> {
  let board: Board
  try {
    board = storyboard(args)
  } catch (err) {
    return failure((err as Error).message)
  }
  if (busy) return failure('Video renderer is busy', 'busy')
  busy = true
  let temp: string | undefined
  try {
    const deadline = AbortSignal.timeout(120_000)
    const options = {
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      maxBuffer: 65536,
      windowsHide: true,
    }
    options.signal.throwIfAborted()
    const { shots, width, height, duration, audio } = board
    const inputs: string[] = []
    for (const name of [...shots.map((s) => s.image), ...(audio ? [audio] : [])]) {
      const path = join(dir, name)
      const info = await lstat(path)
      if (!info.isFile() || info.size > 24 * 1024 * 1024)
        return failure('Invalid or oversized media input')
      const ext = name.split('.')[1]
      const demuxer = ext === 'wav' ? 'wav' : ext === 'jpg' ? 'jpeg_pipe' : `${ext}_pipe`
      inputs.push('-protocol_whitelist', 'file', '-f', demuxer, '-i', path)
    }
    if (audio) {
      const { stdout } = await exec(
        'ffprobe',
        [
          '-v',
          'error',
          '-f',
          'wav',
          '-show_entries',
          'format=duration',
          '-of',
          'csv=p=0',
          join(dir, audio),
        ],
        options
      )
      const length = Number(stdout)
      if (!(length > 0)) return failure('Cannot determine narration length')
      if (length > duration)
        return failure(
          `Narration needs at least ${Math.ceil(length)} seconds. Extend shots or shorten the voiceover.`
        )
    }
    temp = await mkdtemp(join(tmpdir(), 'duet-video-'))
    const file = join(temp, 'cut.mp4')
    const overlays = await writeOverlays(board, temp)
    if (!overlays) return failure('No font is installed for title or caption text. Render again without title/text.')
    await exec(
      'ffmpeg',
      [
        '-nostdin',
        '-v',
        'error',
        ...inputs,
        '-filter_complex_threads',
        '2',
        '-filter_complex',
        filters(board, overlays),
        '-map',
        '[out]',
        ...(audio ? ['-map', `${shots.length}:a:0`, '-c:a', 'aac', '-af', 'apad'] : []),
        '-t',
        String(duration),
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-threads',
        '2',
        '-crf',
        '20',
        '-movflags',
        '+faststart',
        '-fs',
        '32000000',
        file,
      ],
      options
    )
    const probe = await exec(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_name,width,height,nb_frames',
        '-of',
        'json',
        file,
      ],
      options
    )
    const { streams } = JSON.parse(probe.stdout)
    const [video, sound] = streams
    if (
      video?.codec_name !== 'h264' ||
      video.width !== width ||
      video.height !== height ||
      Number(video.nb_frames) !== duration * fps ||
      (audio && sound?.codec_name !== 'aac')
    )
      return failure('Video verification failed; no artifact published')
    const data = await readFile(file, { signal: options.signal })
    const sha256 = createHash('sha256').update(data).digest('hex')
    const saved = await saveMedia(data, 'mp4', dir)
    return {
      ok: true,
      content: JSON.stringify({
        status: 'ok',
        video_url: saved.url,
        width,
        height,
        duration,
        fps,
        sha256,
      }),
      summary: `Verified MP4 · ${width}×${height} · ${duration}s · SHA-256 ${sha256}`,
      artifact: { kind: 'video', url: saved.url, alt: `${duration}s MP4` },
    }
  } catch (err) {
    if (signal?.aborted) return failure('Render cancelled')
    if ((err as NodeJS.ErrnoException).code === 'ENOENT')
      return failure('Missing input or FFmpeg/ffprobe unavailable', 'unavailable')
    return failure('Video render failed or timed out. Check source files and local FFmpeg codecs.')
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true }).catch(() => {})
    busy = false
  }
}
