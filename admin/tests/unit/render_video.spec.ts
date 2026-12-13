import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { storyboard, renderVideo, cleanText, wrapText, filters } from '../../app/utils/agent_tools/render_video.js'
import { artifactMarkdown, mediaAsset, mediaRange, saveMedia } from '../../app/utils/agent_media.js'
import { dedupeAgentMedia } from '../../inertia/lib/agent_media_md.js'
import { generateVideo, motionGraph } from '../../app/utils/agent_tools/generate_video.js'

const template = JSON.stringify({
  1: { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } },
  2: { class_type: 'KSampler', inputs: { seed: '{{seed}}' } },
})

test('motion accepts only configured graph fields; rejects missing output and busy queues', async () => {
  const text = '"} , "class_type": "bad'
  const graph = motionGraph(template, text, 22)
  assert.equal(graph[1].inputs.text, text)
  assert.equal(graph[2].inputs.seed, 22)
  assert.throws(() => motionGraph('{}', text, 22))
  const dir = await mkdtemp(join(tmpdir(), 'motion-test-'))
  try {
    const workflowFile = join(dir, 'workflow.json')
    await writeFile(workflowFile, template)
    let busy = true
    const config = {
      dir,
      workflowFile,
      baseUrl: 'http://fake',
      pollMs: 1,
      fetchImpl: async (url: unknown) => {
        switch (String(url).split('/').pop()) {
          case 'queue':
            return Response.json({ queue_running: busy ? [1] : [] })
          case 'prompt':
            return Response.json({ prompt_id: 'job' })
          default:
            return Response.json({ job: { status: { completed: true }, outputs: {} } })
        }
      },
    }
    const queued = await generateVideo({ prompt: text }, config)
    assert.match(queued.summary, /busy/)
    busy = false
    const empty = await generateVideo({ prompt: text }, config)
    assert.match(empty.summary, /without an MP4/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

const image = '/api/agent-media/20261212-0000000000000000.png'
const shot = { image, seconds: 6 }
test('media playback handles initial probes, seeking, suffixes and unsatisfiable offsets', () => {
  assert.deepEqual(mediaRange('bytes=0-1', 42), { start: 0, end: 1 })
  assert.deepEqual(mediaRange('bytes=32-', 42), { start: 32, end: 41 })
  assert.deepEqual(mediaRange('bytes=-5', 42), { start: 37, end: 41 })
  assert.equal(mediaRange('bytes=42-', 42), null)
  assert.equal(mediaRange('bytes=4-2', 42), null)
  assert.equal(mediaRange(undefined, 42), undefined)
})

test('storyboards accept bounded moves and local assets only', async () => {
  assert.equal(storyboard({ shots: [shot], format: 'portrait' }).height, 1280)
  for (const args of [
    { shots: [] },
    { shots: Array(7).fill(shot) },
    { shots: Array(6).fill(shot) },
    { shots: [{ ...shot, seconds: 1.5 }] },
    { shots: [{ ...shot, motion: 'pan_left;movie=x' }] },
    { shots: [shot], format: 'constructor' },
    { shots: [shot], audio: image },
    ...[
      '../a.png',
      'https://example.com' + image,
      image + '.wav',
      image.replace('png', 'mp4'),
      image + '?q=1',
    ].map((url) => ({ shots: [{ ...shot, image: url }] })),
  ])
    assert.throws(() => storyboard(args))
  assert.equal(mediaAsset(image.replace('png', 'mp4'), 'image'), null)
  const cancelled = await renderVideo({ shots: [shot] }, AbortSignal.abort())
  assert.equal(cancelled.ok, false)
})

test(
  'FFmpeg produces a verified narrated two-shot cut and a silent portrait clip',
  {
    skip: process.env.TEST_FFMPEG !== '1',
  },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'duet-test-'))
    try {
      const png = execFileSync('ffmpeg', [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=320x180',
        '-frames:v',
        '1',
        '-f',
        'image2pipe',
        '-c:v',
        'png',
        '-',
      ])
      const file = join(dir, 'voice.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=1.5', file])
      const img = await saveMedia(png, 'png', dir)
      const { url: audio } = await saveMedia(await readFile(file), 'wav', dir)
      const shots = ['push_in', 'pan_left'].map((motion) => ({
        image: img.url,
        motion,
        seconds: 1,
      }))
      const texted = await renderVideo(
        { shots: [{ ...shots[0], text: "hello from 'Fraymus': 100%" }], format: 'portrait', title: 'Fraymus', audio: '' },
        undefined,
        dir
      )
      assert.ok(texted.ok, texted.summary)
      const plain = await renderVideo({ shots: [shots[0]], format: 'portrait' }, undefined, dir)
      assert.ok(plain.ok, plain.summary)
      assert.notEqual(JSON.parse(texted.content).sha256, JSON.parse(plain.content).sha256)
      const short = await renderVideo({ shots: shots.slice(0, 1), audio }, undefined, dir)
      assert.match(short.summary, /at least 2 seconds/)
      for (const args of [
        { shots, audio },
        { shots: shots.slice(0, 1), format: 'portrait' },
      ]) {
        const r = await renderVideo(args, undefined, dir)
        assert.ok(r.ok, r.summary)
        const { video_url: videoUrl, sha256 } = JSON.parse(r.content)
        const bytes = await readFile(join(dir, videoUrl.split('/').pop()))
        assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256)
        const md = artifactMarkdown([r.artifact!])
        assert.match(md, /🎬 .*\.mp4/)
        assert.equal(dedupeAgentMedia(md + md), md.trim())
        const workflowFile = join(dir, 'workflow.json')
        await writeFile(workflowFile, template)
        const motion = await generateVideo(
          { prompt: 'A river', seed: 12 },
          {
            baseUrl: 'http://fake',
            workflowFile,
            pollMs: 1,
            dir,
            fetchImpl: async (url, init) => {
              const path = new URL(String(url)).pathname
              if (path === '/prompt') {
                assert.equal(JSON.parse(String(init?.body)).prompt[1].inputs.text, 'A river')
                return Response.json({ prompt_id: 'job' })
              }
              if (path === '/history/job')
                return Response.json({
                  job: {
                    status: { completed: true },
                    outputs: { 42: { images: [{ filename: 'output.mp4' }] } },
                  },
                })
              if (path === '/view') return new Response(bytes)
              return Response.json({})
            },
          }
        )
        assert.ok(motion.ok, motion.summary)
        assert.equal(JSON.parse(motion.content).sha256, sha256)
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
)

test('blank audio counts as no audio; invented image URLs get a message that points to generate_image', () => {
  for (const audio of ['', '   ', null, undefined])
    assert.equal(storyboard({ shots: [shot], audio }).audio, null)
  assert.throws(() => storyboard({ shots: [shot], audio: 'https://x/y.wav' }), /synthesize_audio/)
  for (const bad of ['5f3d4e6a0c6b2', 'https://example.com/a.png', '/api/agent-media/nope', ''])
    assert.throws(() => storyboard({ shots: [{ ...shot, image: bad }] }), /generate_image/)
})

test('title and shot text are cleaned, capped and wrapped; they only ever reach ffmpeg through text files', () => {
  assert.equal(cleanText('  Hello\n\tFraymus\u0000  ', 80), 'Hello Fraymus')
  assert.equal(cleanText('x'.repeat(500), 80)?.length, 80)
  assert.equal(cleanText('   ', 80), undefined)
  assert.equal(cleanText(42, 80), undefined)
  assert.equal(wrapText('hello from Fraymus today', 12), 'hello from\nFraymus\ntoday')
  assert.equal(wrapText('abcdefghij', 4), 'abcd\nefgh\nij')
  const evil = "x':drawtext=text=%{pid};[y]"
  const board = storyboard({ shots: [{ ...shot, text: evil }], format: 'portrait', title: evil })
  assert.equal(board.title, evil)
  const g = filters(board, { font: '/f/Bold.otf', title: '/tmp/t/title.txt', shots: ['/tmp/t/shot0.txt'] })
  assert.ok(!g.includes('drawtext=text'), 'text must not be inlined')
  assert.equal(g.match(/drawtext=/g)?.length, 2)
  assert.match(g, /expansion=none/)
  assert.match(g, /\[cat\];\[cat\]drawtext=.*\[out\]$/)
  assert.ok(!filters(board).includes('drawtext'))
  assert.throws(() => filters(board, { font: "/f/a'b.otf", title: null, shots: [null] }) && filters(board, { font: "/f/a'b.otf", title: '/t.txt', shots: [null] }))
})
