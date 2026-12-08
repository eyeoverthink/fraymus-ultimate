/**
 * Fraymus Ultimate (agent tools, stage 2): query_knowledge_base over the knowledge base and the offline library.
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { queryKnowledgeBase, type KbChunk } from '../../app/utils/agent_tools/knowledge_base.js'

const page: KbChunk = {
  text: "Mount Everest is Earth's highest mountain above sea level, 8,849 m.",
  score: 0.8,
  metadata: {
    archive_title: 'Mount Everest — Wikipedia',
    source: '/content/wikipedia_en_all_maxi_2026-02/Mount_Everest',
  },
}
const doc: KbChunk = {
  text: 'My notes: Everest base camp trip packing list.',
  score: 0.6,
  metadata: { source: 'kb_uploads/trip.pdf' },
}

test('library page first, then knowledge-base passages, each with its source; sources handed on', async () => {
  const handed: KbChunk[] = []
  const r = await queryKnowledgeBase('Mount Everest height', {
    searchDocuments: async () => [doc],
    libraryPage: async () => page,
    libraryTitles: async () => ['Mount Everest', 'Everest Base Camp'],
    onSources: (c) => handed.push(...c),
  })
  const body = JSON.parse(r.content)
  assert.equal(body.status, 'ok')
  assert.deepEqual(
    body.passages.map((p: any) => [p.origin, p.source]),
    [
      ['library', 'Mount Everest — Wikipedia'],
      ['knowledge_base', 'kb_uploads/trip.pdf'],
    ]
  )
  assert.deepEqual(body.other_library_pages, ['Everest Base Camp'])
  assert.equal(handed.length, 2)
  assert.match(r.summary, /2 passages: Mount Everest/)
})

test('a slow knowledge base is skipped without holding up the library', async () => {
  const t0 = Date.now()
  const r = await queryKnowledgeBase('Everest', {
    timeoutMs: 50,
    searchDocuments: () => new Promise(() => {}),
    libraryPage: async () => page,
  })
  assert.ok(Date.now() - t0 < 1000)
  const body = JSON.parse(r.content)
  assert.equal(body.passages.length, 1)
  assert.deepEqual(body.notes, ['document search was too slow and was skipped'])
})

test('failures and empty results are reported, never thrown', async () => {
  const r = await queryKnowledgeBase('zzqx', {
    searchDocuments: async () => {
      throw new Error('qdrant down')
    },
    libraryPage: async () => null,
  })
  const body = JSON.parse(r.content)
  assert.equal(body.status, 'no_results')
  assert.deepEqual(body.notes, ['document search failed'])
  assert.match(body.note, /Nothing relevant was found offline/)
  const offResult = await queryKnowledgeBase('x', { libraryPage: async () => null })
  const off = JSON.parse(offResult.content)
  assert.deepEqual(off.notes, ['document search is switched off'])
  const blank = await queryKnowledgeBase('  ', {})
  assert.equal(blank.ok, false)
})

test('passages are capped in length and number', async () => {
  const many = Array.from({ length: 9 }, (_, i) => ({
    text: 'w '.repeat(2000),
    metadata: { source: `s${i}` },
  }))
  const result = await queryKnowledgeBase('x', { searchDocuments: async () => many })
  const body = JSON.parse(result.content)
  assert.equal(body.passages.length, 5)
  assert.ok(body.passages[0].text.length < 1300)
})
