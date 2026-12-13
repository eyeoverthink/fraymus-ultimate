import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { mediaAsset, mediaDir, saveMedia } from '../agent_media.js'
import type { ToolResult } from './agent_loop.js'
import type { ChainSpec } from './auto_chain.js'
import { existsSync } from 'node:fs'

const exec = promisify(execFile)
const formats = { landscape: [1280, 720], portrait: [720, 1280], square: [960, 960] }
const moves = ['still', 'push_in', 'pull_out', 'pan_left', 'pan_right']
const fps = 24
let busy = false

const NEED_IMAGE =
  'Each shot needs a prompt describing its picture (preferred) or an image_url returned by generate_image. Never invent URLs and do not ask the user.'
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
      'Makes an MP4 in ONE call (max 30 s) and draws the pictures itself. For one picture send prompt, text, title, seconds, format "portrait"; for several send shots [{prompt, text?, seconds}] (up to 4 different pictures). title shows on the whole video, text is a caption. Do not call generate_image first and never make up image URLs. Leave audio out.',
    parameters: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: Object.keys(formats) },
        prompt: { type: 'string', description: 'What the picture shows (one-picture shortcut)' },
        text: { type: 'string', description: 'Caption (one-picture shortcut)' },
        seconds: { type: 'integer', minimum: 1, maximum: 30, description: 'Video length (one-picture shortcut)' },
        audio: { type: 'string', description: 'Optional WAV URL from synthesize_audio; omit for a silent video' },
        title: { type: 'string', description: 'Title shown at the top for the whole video (optional, 80 characters)' },
        shots: {
          type: 'array',
          minItems: 1,
          maxItems: 6,
          items: {
            type: 'object',
            properties: {
              prompt: { type: 'string', description: 'What this shot shows' },
              image: { type: 'string', description: 'Existing image_url, only if you already have one' },
              text: { type: 'string', description: 'Caption shown during this shot (optional, 120 characters)' },
              seconds: { type: 'integer', minimum: 1, maximum: 10 },
              motion: { type: 'string', enum: moves },
            },
          },
        },
      },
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

// ---- auto-chain: shots without a usable image get one drawn by generate_image (see auto_chain.ts) ----

// SDXL's own portrait/landscape buckets: off-bucket sizes (704×1280) tend to give doubled or merged figures.
const dims = { portrait: [768, 1344], landscape: [1344, 768], square: [1024, 1024] } as const
const NEGATIVE =
  'blurry, low quality, distorted, watermark, text, collage, split screen, multiple panels, diptych, duplicate'
const FRAMINGS = ['wide shot', 'close-up', 'different angle', 'medium shot', 'detail shot', 'overhead view']
const num = (v: unknown) => (typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : v)
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))

const usableImage = (v: unknown) => {
  const name = mediaAsset(v, 'image')
  return !!name && existsSync(join(mediaDir(), name))
}

function derivedPrompt(title: unknown, text: unknown): string | undefined {
  const subject = [cleanText(title, 80), cleanText(text, 120)].filter(Boolean).join(' - ')
  return subject ? 'Cinematic background image, vivid colors, soft lighting, no lettering, evoking: ' + subject : undefined
}

/** "a video that says hello from Fraymus, with ..." -> "hello from Fraymus" (short phrase only). */
export function sayPhrase(request?: string): string | undefined {
  if (!request) return undefined
  const m = /\b(?:that says|saying|says|say|reads|with the (?:text|caption|words?))\s+["“']?([^"”'\n.,!?;:]{2,60})/i.exec(request)
  return m ? cleanText(m[1], 60) : undefined
}

/**
 * Turns the model's arguments into shots before the auto-chain runs:
 * - the one-picture shortcut (prompt/text at the top) becomes 2+ shots when the video is 6 s or longer, so there is a cut;
 * - missing seconds are filled so the shots add up to the requested length (10 s by default, at most 10 s per shot);
 * - with no caption anywhere, a short phrase the user asked the video to say becomes the caption;
 * - shots that need a picture and share a prompt get a different framing each, so every shot gets its own image
 *   (the chain only reuses an image when the prompts are truly identical, or when the same image_url is passed).
 */
export function expandShots(args: Record<string, unknown>, ctx: { request?: string } = {}): Record<string, unknown> {
  const total = clamp(Math.round(Number(num(args.seconds))) || 10, 1, 30)
  const given = Array.isArray(args.shots) && args.shots.length ? args.shots : null
  let shots: Array<Record<string, unknown>>
  if (given) shots = given.map((s) => (s && typeof s === 'object' ? { ...(s as object) } : {}))
  else {
    const n = total >= 6 ? Math.max(2, Math.ceil(total / 10)) : 1
    shots = Array.from({ length: n }, (_, i) => ({
      prompt: args.prompt,
      text: args.text,
      motion: i % 2 ? 'pull_out' : 'push_in',
    }))
  }
  for (const s of shots) if (s.seconds !== undefined) s.seconds = num(s.seconds)
  const open = shots.filter((s) => s.seconds === undefined)
  if (open.length) {
    const fixed = shots.reduce((a, s) => a + (typeof s.seconds === 'number' ? s.seconds : 0), 0)
    const left = Math.max(open.length, total - fixed)
    open.forEach((s, i) => {
      s.seconds = clamp(Math.floor(left / open.length) + (i < left % open.length ? 1 : 0), 1, 10)
    })
  }
  const phrase = cleanText(args.text, 120) ?? sayPhrase(ctx.request)
  if (phrase && !shots.some((s) => cleanText(s.text, 120))) for (const s of shots) s.text = phrase
  const base = cleanText(args.prompt, 300)
  const wanted = shots.map((s) =>
    usableImage(s.image) ? undefined : (cleanText(s.prompt, 300) ?? base ?? derivedPrompt(args.title, s.text))
  )
  const count = new Map<string, number>()
  for (const p of wanted) if (p) count.set(p, (count.get(p) ?? 0) + 1)
  const seen = new Map<string, number>()
  wanted.forEach((p, i) => {
    if (!p) return
    const k = seen.get(p) ?? 0
    seen.set(p, k + 1)
    shots[i].prompt = (count.get(p) ?? 0) > 1 ? p + ', ' + FRAMINGS[k % FRAMINGS.length] : p
  })
  return { ...args, shots }
}

export const videoChain: ChainSpec = {
  prepare: expandShots,
  rules: [
    {
      items: 'shots',
      field: 'image',
      valid: usableImage,
      from: 'prompt',
      derive: (item, args) => derivedPrompt(args.title, item.text),
      provider: 'generate_image',
      providerArgs: (prompt, args) => {
        const [width, height] = dims[(typeof args.format === 'string' && args.format in dims ? args.format : 'landscape') as keyof typeof dims]
        return { prompt, negative_prompt: NEGATIVE, width, height, steps: 20 }
      },
      pick: (r) => {
        try {
          const url = JSON.parse(r.content).image_url
          return typeof url === 'string' ? url : undefined
        } catch {
          return undefined
        }
      },
      max: 4,
    },
  ],
}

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
