/**
 * Fraymus Ultimate (stage 3): one copy of each generated image / audio file in an answer. Plain-node suite.
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { dedupeAgentMedia } from '../../inertia/lib/agent_media_md.js'

const real = '![a red lighthouse](/api/agent-media/20261208-aab6236357705863.png)'

test('a pasted copy with an invented host is dropped; the server copy stays', () => {
  const md = `![](http://localhost:8000/api/agent-media/20261208-aab6236357705863.png) Here is the image.\n\n${real}`
  assert.equal(dedupeAgentMedia(md), `Here is the image.\n\n${real}`)
})

test('a duplicate relative copy keeps only the last', () => {
  assert.equal(dedupeAgentMedia(`${real}\n\nDone.\n\n${real}`), `Done.\n\n${real}`)
})

test('an absolute link with no server copy is made relative, other text untouched', () => {
  assert.equal(
    dedupeAgentMedia(
      'See [🔊 hi](http://x:1/api/agent-media/20261208-0123456789abcdef.wav) and [docs](https://a.b/c)'
    ),
    'See [🔊 hi](/api/agent-media/20261208-0123456789abcdef.wav) and [docs](https://a.b/c)'
  )
  assert.equal(dedupeAgentMedia('plain text'), 'plain text')
})
