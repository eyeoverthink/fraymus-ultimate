import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdtemp, readFile, rm } from 'node:fs/promises'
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

export const videoSchema = {
  type: 'function',
  function: {
    name: 'render_video',
    description:
      'Animate 1–6 generated stills into a local MP4 (max 30 seconds). Use exact image_url and optional audio_url from tool results. Center crop; time shots to fit narration.',
    parameters: {
      type: 'object',
      properties: {
        format: { type: 'string', enum: Object.keys(formats) },
        audio: { type: 'string', description: 'Optional generated WAV URL' },
        shots: {
          type: 'array',
          minItems: 1,
          maxItems: 6,
          items: {
            type: 'object',
            properties: {
              image: { type: 'string' },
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
    if (!image) throw new Error('Use a generated /api/agent-media/ image URL for every shot')
    const seconds = shot.seconds
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 10)
      throw new Error('Each shot needs 1–10 whole seconds')
    duration += seconds
    const motion = shot.motion ?? 'still'
    if (!moves.includes(motion)) throw new Error('Unknown camera move')
    return { image, frames: seconds * fps, motion: String(motion) }
  })
  if (duration > 30) throw new Error('Maximum duration is 30 seconds')
  const audio = mediaAsset(args.audio, 'audio')
  if (args.audio !== undefined && !audio) throw new Error('Use a generated WAV URL for audio')
  return { shots, width, height, duration, audio }
}

type Board = ReturnType<typeof storyboard>

function filters({ shots, width, height }: Board) {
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
    return (
      `[${i}:v]scale=${width * 2}:${height * 2}:force_original_aspect_ratio=increase,` +
      `crop=${width * 2}:${height * 2},format=yuv444p,` +
      `zoompan=z='${zoom}':x='(iw-iw/zoom)*(${x})':y='(ih-ih/zoom)/2':d=${frames}:s=${width}x${height}:fps=${fps},` +
      `trim=end_frame=${frames},setsar=1,format=yuv420p[v${i}]`
    )
  })
  return (
    tracks.join(';') +
    ';' +
    shots.map((_, i) => `[v${i}]`).join('') +
    `concat=n=${shots.length}:v=1:a=0[out]`
  )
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
        filters(board),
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
