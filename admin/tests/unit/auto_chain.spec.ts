import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { resolveChains, withAutoChain, autoChainEnabled, type ChainSpec } from '../../app/utils/agent_tools/auto_chain.js'
import type { ToolHandler, ToolResult } from '../../app/utils/agent_tools/agent_loop.js'
import { expandShots, sayPhrase, videoChain } from '../../app/utils/agent_tools/render_video.js'

const ok = (url: string): ToolResult => ({ ok: true, content: JSON.stringify({ image_url: url }), summary: 'ok' })
const spec: ChainSpec = {
  rules: [
    {
      items: 'shots',
      field: 'image',
      valid: (v) => typeof v === 'string' && v.startsWith('/real/'),
      from: 'prompt',
      derive: (_item, args) => (args.title ? 'about ' + String(args.title) : undefined),
      provider: 'maker',
      providerArgs: (prompt, args) => ({ prompt, size: args.size }),
      pick: (r) => JSON.parse(r.content).image_url,
      max: 2,
    },
  ],
}
function maker() {
  const calls: Array<Record<string, unknown>> = []
  let inflight = 0
  let overlap = false
  const handler: ToolHandler = async (args) => {
    if (++inflight > 1) overlap = true
    calls.push(args)
    await new Promise((r) => setTimeout(r, 5))
    inflight--
    return ok('/real/' + calls.length + '.png')
  }
  return { calls, handler, overlap: () => overlap }
}

test('fills missing or invalid fields from the provider, one call at a time, keeps valid ones, makes equal prompts once', async () => {
  const m = maker()
  const input = {
    size: 'big',
    shots: [{ image: '/real/keep.png', prompt: 'ignored' }, { image: 'made-up', prompt: 'a' }, { prompt: 'a' }, { prompt: 'b' }],
  }
  const before = JSON.stringify(input)
  const r = await resolveChains(input, spec, { maker: m.handler })
  assert.ok('args' in r)
  const shots = (r as any).args.shots
  assert.deepEqual(shots.map((s: any) => s.image), ['/real/keep.png', '/real/1.png', '/real/1.png', '/real/2.png'])
  assert.deepEqual(m.calls, [{ prompt: 'a', size: 'big' }, { prompt: 'b', size: 'big' }])
  assert.equal(m.overlap(), false)
  assert.equal(JSON.stringify(input), before, 'input is not modified')
})

test('derives a prompt, leaves items with nothing to go on, and enforces the cap with a clear error', async () => {
  const m = maker()
  const r: any = await resolveChains({ title: 'T', shots: [{}] }, spec, { maker: m.handler })
  assert.equal(r.args.shots[0].image, '/real/1.png')
  assert.equal(m.calls[0].prompt, 'about T')
  const none: any = await resolveChains({ shots: [{}] }, spec, { maker: m.handler })
  assert.equal(none.args.shots[0].image, undefined)
  assert.equal(m.calls.length, 1)
  const many: any = await resolveChains({ shots: [{ prompt: 'a' }, { prompt: 'b' }, { prompt: 'c' }] }, spec, { maker: m.handler })
  assert.equal(many.failure.ok, false)
  assert.match(many.failure.summary, /At most 2/)
  assert.equal(m.calls.length, 1, 'nothing was generated past the cap')
})

test('provider failures and empty results are returned as the tool answer; a missing provider is skipped', async () => {
  const bad: ToolHandler = async () => ({ ok: false, content: '{"status":"unavailable"}', summary: 'image generator unavailable' })
  const r: any = await resolveChains({ shots: [{ prompt: 'a' }] }, spec, { maker: bad })
  assert.equal(r.failure.summary, 'image generator unavailable')
  const empty: any = await resolveChains({ shots: [{ prompt: 'a' }] }, spec, { maker: async () => ({ ok: true, content: '{}', summary: '' }) })
  assert.match(empty.failure.summary, /nothing usable/)
  const skipped: any = await resolveChains({ shots: [{ prompt: 'a' }] }, spec, {})
  assert.equal(skipped.args.shots[0].image, undefined)
})

test('withAutoChain runs the chain first and AGENT_AUTOCHAIN=0 switches it off', async () => {
  const m = maker()
  const seen: unknown[] = []
  const tool: ToolHandler = async (args) => (seen.push(args), ok('done'))
  const on = withAutoChain(tool, spec, { maker: m.handler }, {})
  await on({ shots: [{ prompt: 'a' }] }, {})
  assert.equal((seen[0] as any).shots[0].image, '/real/1.png')
  const off = withAutoChain(tool, spec, { maker: m.handler }, { AGENT_AUTOCHAIN: '0' })
  await off({ shots: [{ prompt: 'a' }] }, {})
  assert.equal((seen[1] as any).shots[0].image, undefined)
  assert.equal(m.calls.length, 1)
  assert.equal(autoChainEnabled({ AGENT_AUTOCHAIN: '0' }), false)
  assert.equal(autoChainEnabled({}), true)
})

test('render_video chain: one-picture shortcut, portrait size, invented URLs replaced, kept real files, title-derived prompt', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'chain-'))
  const keep = '/api/agent-media/20261213-0123456789abcdef.png'
  const prev = process.env.AGENT_MEDIA_DIR
  process.env.AGENT_MEDIA_DIR = dir
  try {
    await writeFile(join(dir, '20261213-0123456789abcdef.png'), 'x')
    const calls: Array<Record<string, unknown>> = []
    const gen: ToolHandler = async (a) => (calls.push(a), ok('/api/agent-media/20261213-' + String(calls.length).padStart(16, '0') + '.png'))
    const one: any = await resolveChains({ prompt: 'a red apple', text: 'hello', title: 'Fraymus', seconds: '10', format: 'portrait' }, videoChain, { generate_image: gen })
    assert.equal(one.args.shots.length, 2, 'a 10 s single picture becomes two shots with a cut')
    assert.deepEqual(one.args.shots.map((s: any) => s.seconds), [5, 5])
    assert.notEqual(one.args.shots[0].image, one.args.shots[1].image)
    assert.deepEqual(calls.map((c) => c.prompt), ['a red apple, wide shot', 'a red apple, close-up'])
    assert.deepEqual([calls[0].width, calls[0].height], [768, 1344])
    assert.match(String(calls[0].negative_prompt), /split screen/)
    calls.length = 0
    const mixed: any = await resolveChains(
      { title: 'Fraymus', shots: [{ image: keep, seconds: 4 }, { image: '/api/agent-media/1', prompt: 'a bridge', seconds: 3 }, { text: 'hello from Fraymus', seconds: 3 }] },
      videoChain,
      { generate_image: gen }
    )
    assert.equal(mixed.args.shots[0].image, keep)
    assert.equal(calls[0].prompt, 'a bridge')
    assert.match(String(calls[1].prompt), /Fraymus - hello from Fraymus/)
    assert.deepEqual([calls[0].width, calls[0].height], [1344, 768])
    const none: any = await resolveChains({ shots: [{ image: 'https://x/y.png', seconds: 3 }] }, videoChain, { generate_image: gen })
    assert.equal(none.args.shots[0].image, 'https://x/y.png', 'nothing to go on: the tool reports it')
  } finally {
    if (prev === undefined) delete process.env.AGENT_MEDIA_DIR
    else process.env.AGENT_MEDIA_DIR = prev
    await rm(dir, { recursive: true, force: true })
  }
})

test('expandShots splits long single pictures, fills missing seconds and coerces numeric strings', () => {
  const long: any = expandShots({ prompt: 'p', seconds: 25 })
  assert.deepEqual(long.shots.map((s: any) => s.seconds), [9, 8, 8])
  assert.deepEqual(long.shots.map((s: any) => s.prompt), ['p, wide shot', 'p, close-up', 'p, different angle'])
  const filled: any = expandShots({ seconds: 10, shots: [{ prompt: 'a' }, { prompt: 'b', seconds: '4' }] })
  assert.deepEqual(filled.shots.map((s: any) => s.seconds), [6, 4])
  assert.deepEqual(filled.shots.map((s: any) => s.prompt), ['a', 'b'], 'different prompts stay as they are')
  assert.deepEqual((expandShots({ prompt: 'p', seconds: 4 }) as any).shots.map((s: any) => s.prompt), ['p'])
  const same: any = expandShots({ shots: [{ prompt: 'beach' }, { prompt: 'beach' }] })
  assert.deepEqual(same.shots.map((s: any) => s.prompt), ['beach, wide shot', 'beach, close-up'])
})

test('caption fallback uses a short phrase the user asked for, never overriding given text', () => {
  const req = 'Make a 10 second vertical video that says hello from Fraymus, with the title Fraymus.'
  assert.equal(sayPhrase(req), 'hello from Fraymus')
  assert.equal(sayPhrase('make me a beach video'), undefined)
  const a: any = expandShots({ prompt: 'hello from fraymus', title: 'Fraymus' }, { request: req })
  assert.deepEqual(a.shots.map((s: any) => s.text), ['hello from Fraymus', 'hello from Fraymus'])
  const b: any = expandShots({ shots: [{ prompt: 'x', text: 'mine' }, { prompt: 'y' }] }, { request: req })
  assert.deepEqual(b.shots.map((s: any) => s.text), ['mine', undefined])
})

