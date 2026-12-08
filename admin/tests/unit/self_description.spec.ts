/**
 * Fraymus Ultimate: the assistant's live description of itself. Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { asksAboutSelf, describeSelf } from '../../app/utils/self_description.js'

test('questions about the assistant itself are recognised, including the live typo', () => {
  for (const q of [
    'what are you skills?',
    'What are your skills?',
    'what can you do?',
    'What can you help me with',
    'who are you',
    'What are you?',
    'what are your limitations',
    'what do you know',
    "what's on this server",
  ]) {
    assert.equal(asksAboutSelf(q), true, q)
  }
  for (const q of [
    'What are the symptoms of hypothermia?',
    'How do I tie a bowline knot?',
    'what can you tell me about bears and how do they hunt', // a subject question, not about the assistant
    'What are you supposed to do if bitten by a snake?',
  ]) {
    assert.equal(asksAboutSelf(q), false, q)
  }
})

const facts = {
  name: 'AI Assistant',
  model: 'qwen3:14b',
  apps: [{ name: 'Notes', description: 'Simple note-taking app with local storage' }],
  books: Array.from({ length: 20 }, (_, i) => `Book ${i + 1}`),
  mapRegions: ['arizona_2025-12', 'gb_20261201_z15'],
  terrainRegions: ['arizona'],
  placeAnswers: true,
  libraryAnswers: true,
  documentSearch: true,
  drugLabels: 51234,
}

test('the description lists what is installed and nothing else', () => {
  const d = describeSelf(facts)
  assert.match(d, /20 offline books/)
  assert.match(d, /Book 15, and 5 more/)
  assert.doesNotMatch(d, /Book 16/)
  assert.match(d, /maps of 2 region\(s\): arizona, gb/)
  assert.doesNotMatch(d, /20261201|z15/, 'file-name dates and zooms are cleaned')
  assert.match(d, /Topographic maps .* for arizona/)
  assert.match(d, /51,234 labels/)
  assert.match(
    d,
    /Apps on this server that the user can open \(you cannot operate them yourself\):\n- Notes: Simple note-taking/
  )
  assert.doesNotMatch(d, /Notes app/, 'apps are not listed as things the assistant can do')
  assert.match(d, /cannot do: browse the internet/)
  assert.doesNotMatch(d, /100 languages/)
  const bare = describeSelf({
    ...facts,
    books: [],
    mapRegions: [],
    terrainRegions: [],
    drugLabels: 0,
    apps: [],
    documentSearch: false,
  })
  assert.doesNotMatch(bare, /offline books|maps of|drug reference|Knowledge Base/)
})

test('with agent tools on, web search and Python are listed and "cannot browse the internet" is dropped', () => {
  const d = describeSelf({ ...facts, tools: ['web_search', 'execute_python'] })
  assert.match(d, /Search the live web \(web_search/)
  assert.match(d, /Run Python code in a sandbox \(execute_python\)/)
  assert.doesNotMatch(d, /cannot do: browse the internet/)
  assert.match(d, /cannot do yet: open full web pages, generate images/)
  const off = describeSelf({ ...facts, tools: [] })
  assert.doesNotMatch(off, /web_search|execute_python/)
  assert.match(off, /cannot do: browse the internet/)
})

test('stage 2: with all four tools, reading pages and searching the library are listed', () => {
  const d = describeSelf({
    ...facts,
    tools: ['web_search', 'browse_url', 'query_knowledge_base', 'execute_python'],
  })
  assert.match(d, /Open and read public web pages \(browse_url\)/)
  assert.match(d, /query_knowledge_base/)
  assert.match(d, /cannot do yet: click or fill in web pages/)
  assert.doesNotMatch(d, /open full web pages/)
})
