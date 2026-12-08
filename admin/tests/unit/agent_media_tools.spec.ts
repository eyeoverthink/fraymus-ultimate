/**
 * Fraymus Ultimate (stage 3): generate_image (ComfyUI), synthesize_audio / speech-to-text (fraymus_voice),
 * analyze_image (vision model), generated-media storage, measured context overrides.
 * Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateImage, sdxlWorkflow } from '../../app/utils/agent_tools/generate_image.js'
import { synthesizeAudioTool, transcribeAudio } from '../../app/utils/agent_tools/voice.js'
import { analyzeImage } from '../../app/utils/agent_tools/analyze_image.js'
import { MEDIA_NAME_RE, artifactMarkdown, saveMedia } from '../../app/utils/agent_media.js'
import { parseContextOverrides } from '../../app/utils/context_window.js'

const res = (body: any, ok = true, status = 200, headers: Record<string, string> = {}) => ({
  ok,
  status,
  headers: { get: (k: string) => headers[k.toLowerCase()] ?? null },
  json: async () => body,
  arrayBuffer: async () =>
    body instanceof Uint8Array
      ? body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength)
      : new ArrayBuffer(0),
})

function fakeComfy(
  o: { busyPolls?: number; error?: boolean; down?: boolean; checkpoints?: string[] } = {}
) {
  const calls: string[] = []
  let busy = o.busyPolls ?? 0
  let historyPolls = 0
  const f = async (url: string, init?: any) => {
    const p = url.replace(/^http:\/\/[^/]+/, '')
    calls.push(`${init?.method ?? 'GET'} ${p}`)
    if (o.down) throw new Error('ECONNREFUSED')
    if (p === '/system_stats') return res({ system: {} })
    if (p === '/models/checkpoints') return res(o.checkpoints ?? ['sd_xl_base_1.0.safetensors'])
    if (p === '/queue')
      return res(
        busy-- > 0
          ? { queue_running: [[1]], queue_pending: [] }
          : { queue_running: [], queue_pending: [] }
      )
    if (p === '/prompt') {
      const wf = JSON.parse(init.body).prompt
      assert.equal(wf['4'].inputs.ckpt_name, 'sd_xl_base_1.0.safetensors')
      return res({ prompt_id: 'abc' })
    }
    if (p.startsWith('/history/')) {
      if (historyPolls++ === 0) return res({})
      if (o.error) return res({ abc: { status: { status_str: 'error' }, outputs: {} } })
      return res({
        abc: {
          status: { status_str: 'success', completed: true },
          outputs: { '9': { images: [{ filename: 'n_0001.png', subfolder: '', type: 'temp' }] } },
        },
      })
    }
    if (p.startsWith('/view')) return res(new Uint8Array([137, 80, 78, 71]))
    if (p === '/free') return res({})
    return res({}, false, 404)
  }
  return { f, calls }
}

const imgDeps = (f: any, extra: any = {}) => ({
  fetchImpl: f,
  sleep: async () => {},
  save: async () => ({ url: '/api/agent-media/20261208-0123456789abcdef.png' }),
  ...extra,
})

test('generate_image: queues an SDXL workflow, returns the image, frees VRAM, unloads the chat model first', async () => {
  const { f, calls } = fakeComfy()
  let unloaded = 0
  const r = await generateImage(
    { prompt: 'a lighthouse at dusk' },
    imgDeps(f, { unloadOllama: async () => unloaded++ })
  )
  assert.equal(r.ok, true)
  assert.equal(r.artifact?.kind, 'image')
  assert.match(r.artifact!.url, /^\/api\/agent-media\//)
  assert.equal(unloaded, 1)
  assert.ok(calls.indexOf('POST /prompt') > -1)
  assert.equal(calls[calls.length - 1], 'POST /free')
  assert.ok(calls.some((c) => c.startsWith('GET /view') && c.includes('type=temp')))
})

test('generate_image: unreachable ComfyUI says unavailable (no fake image)', async () => {
  const { f } = fakeComfy({ down: true })
  const r = await generateImage({ prompt: 'x' }, imgDeps(f))
  assert.equal(r.ok, false)
  assert.equal(JSON.parse(r.content).status, 'unavailable')
  assert.equal(r.artifact, undefined)
})

test('generate_image: missing checkpoint and empty prompt are errors', async () => {
  const { f } = fakeComfy({ checkpoints: ['other.safetensors'] })
  const missing = await generateImage({ prompt: 'x' }, imgDeps(f))
  assert.equal(JSON.parse(missing.content).status, 'unavailable')
  const empty = await generateImage({ prompt: '  ' }, imgDeps(f))
  assert.equal(empty.ok, false)
})

test('generate_image: a busy ComfyUI queue answers GPU busy after the wait', async () => {
  const { f, calls } = fakeComfy({ busyPolls: 1000 })
  let t = 0
  const r = await generateImage(
    { prompt: 'x' },
    imgDeps(f, { queueWaitMs: 3000, now: () => t, sleep: async (ms: number) => void (t += ms) })
  )
  assert.equal(JSON.parse(r.content).status, 'busy')
  assert.ok(!calls.includes('POST /prompt'))
})

test('generate_image: a ComfyUI error is reported and VRAM is still freed', async () => {
  const { f, calls } = fakeComfy({ error: true })
  const r = await generateImage({ prompt: 'x' }, imgDeps(f))
  assert.equal(r.ok, false)
  assert.equal(calls[calls.length - 1], 'POST /free')
})

test('sdxlWorkflow writes to the temp folder (PreviewImage), not ComfyUI output', () => {
  const wf = sdxlWorkflow({
    checkpoint: 'c',
    prompt: 'p',
    negative: 'n',
    width: 1024,
    height: 768,
    steps: 20,
    seed: 1,
  })
  assert.equal(wf['9'].class_type, 'PreviewImage')
  assert.ok(!Object.values(wf).some((n: any) => n.class_type === 'SaveImage'))
})

test('synthesize_audio: saves the wav and returns an audio artifact', async () => {
  const f = async (url: string, init: any) => {
    assert.match(url, /\/tts$/)
    assert.equal(JSON.parse(init.body).text, 'hello there')
    return res(new Uint8Array([82, 73, 70, 70]), true, 200, {
      'x-tts-engine': 'kokoro',
      'x-audio-seconds': '1.2',
    })
  }
  let saved = 0
  const r = await synthesizeAudioTool(
    { text: 'hello   there' },
    {
      fetchImpl: f as any,
      save: async (w) => (
        (saved = w.byteLength),
        { url: '/api/agent-media/20261208-0123456789abcdef.wav' }
      ),
    }
  )
  assert.equal(r.ok, true)
  assert.equal(saved, 4)
  assert.equal(r.artifact?.kind, 'audio')
  assert.match(r.summary ?? '', /kokoro/)
})

test('synthesize_audio: voice service down -> unavailable, no artifact', async () => {
  const r = await synthesizeAudioTool(
    { text: 'hi' },
    {
      fetchImpl: (async () => {
        throw new Error('down')
      }) as any,
      save: async () => ({ url: 'x' }),
    }
  )
  assert.equal(r.ok, false)
  assert.equal(JSON.parse(r.content).status, 'unavailable')
  assert.equal(r.artifact, undefined)
})

test('transcribeAudio: posts the bytes and returns the text', async () => {
  const f = async (url: string, init: any) => {
    assert.match(url, /\/stt$/)
    assert.equal(init.headers['content-type'], 'audio/wav')
    return res({ text: 'testing one two', language: 'en', seconds: 1.5 })
  }
  const r = await transcribeAudio(new Uint8Array([1, 2]), 'audio/wav', { fetchImpl: f as any })
  assert.deepEqual(r, { ok: true, text: 'testing one two', language: 'en', seconds: 1.5 })
  const silent = await transcribeAudio(new Uint8Array(), 'audio/wav')
  assert.equal(silent.ok, false)
})

test('analyze_image: resolves upload:N, asks the vision model, reports unknown images', async () => {
  const asked: any[] = []
  const deps = {
    visionModel: 'qwen3-vl:8b',
    uploads: ['AAA', 'BBB'],
    ask: async (m: string, q: string, imgs: string[]) => (
      asked.push([m, q, imgs]),
      'A red bicycle.'
    ),
  }
  const r = await analyzeImage({ image: 'upload:2', question: 'What is it?' }, deps)
  assert.equal(r.ok, true)
  assert.deepEqual(asked[0], ['qwen3-vl:8b', 'What is it?', ['BBB']])
  assert.equal(JSON.parse(r.content).answer, 'A red bicycle.')
  const bad = await analyzeImage({ image: 'upload:5' }, deps)
  assert.equal(bad.ok, false)
  assert.match(JSON.parse(bad.content).message, /upload:1, upload:2/)
  const one = await analyzeImage({}, { ...deps, uploads: ['ONLY'] })
  assert.equal(one.ok, true)
  const none = await analyzeImage({}, { ...deps, uploads: [] })
  assert.match(JSON.parse(none.content).message, /No image is attached/)
})

test('analyze_image: a failing vision model is reported, not invented', async () => {
  const r = await analyzeImage(
    { image: 'upload:1' },
    {
      visionModel: 'v',
      uploads: ['A'],
      ask: async () => {
        throw new Error('model not loaded')
      },
    }
  )
  assert.equal(r.ok, false)
  assert.match(JSON.parse(r.content).message, /could not look/)
})

test('saveMedia writes a safely named file; artifactMarkdown renders image and audio', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'media-'))
  try {
    const s = await saveMedia(new Uint8Array([1, 2, 3]), 'png', dir)
    assert.match(s.name, MEDIA_NAME_RE)
    assert.equal(s.url, `/api/agent-media/${s.name}`)
    const buf = await readFile(s.path)
    assert.equal(buf.byteLength, 3)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  assert.ok(!MEDIA_NAME_RE.test('../etc/passwd'))
  assert.ok(!MEDIA_NAME_RE.test('20261208-0123456789abcdef.png/../x'))
  const md = artifactMarkdown([
    { kind: 'image', url: '/api/agent-media/a.png', alt: 'a [cat]' },
    { kind: 'audio', url: '/api/agent-media/b.wav' },
  ])
  assert.match(md, /!\[a {2}cat \]\(\/api\/agent-media\/a\.png\)/)
  assert.match(md, /\[🔊 audio\]\(\/api\/agent-media\/b\.wav\)/)
  assert.equal(artifactMarkdown([]), '')
})

test('parseContextOverrides reads measured windows, ignores junk', () => {
  assert.deepEqual(
    parseContextOverrides('qwen3:14b=16384, huihui_ai/qwen3-abliterated:14b=16384'),
    {
      'qwen3:14b': 16384,
      'huihui_ai/qwen3-abliterated:14b': 16384,
    }
  )
  assert.deepEqual(parseContextOverrides('bad,=5,x=12,y=abc'), {})
  assert.deepEqual(parseContextOverrides(undefined), {})
})
