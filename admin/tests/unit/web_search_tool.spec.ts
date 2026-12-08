/**
 * Fraymus Ultimate (agent tools): web_search over SearXNG, including offline behaviour. Plain-node suite.
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { webSearch, DEFAULT_SEARXNG_URL } from '../../app/utils/agent_tools/web_search.js'

const fakeFetch =
  (body: any, status = 200, seen?: string[]) =>
  async (url: string) => {
    seen?.push(url)
    return { ok: status >= 200 && status < 300, status, json: async () => body }
  }
const now = () => new Date('2026-12-08T14:00:00Z')

test('returns the top results as JSON with urls, and asks SearXNG for JSON', async () => {
  const seen: string[] = []
  const results = Array.from({ length: 8 }, (_, i) => ({
    title: `T${i}`,
    url: `https://example.org/${i}`,
    content: `  snippet   ${i} `,
  }))
  const r = await webSearch('top news today', { fetchImpl: fakeFetch({ results }, 200, seen), now })
  assert.equal(r.ok, true)
  assert.equal(r.status, 'ok')
  assert.equal(
    seen[0],
    `${DEFAULT_SEARXNG_URL}/search?q=top%20news%20today&format=json&safesearch=1`
  )
  const body = JSON.parse(r.content)
  assert.equal(body.results.length, 5)
  assert.deepEqual(body.results[0], {
    title: 'T0',
    url: 'https://example.org/0',
    snippet: 'snippet 0',
  })
  assert.equal(body.retrieved_at, '2026-12-08T14:00:00.000Z')
  assert.equal(r.summary, '5 results')
})

test('no internet: every engine unresponsive is reported as offline, not as "no results"', async () => {
  const r = await webSearch('x', {
    fetchImpl: fakeFetch({
      results: [],
      unresponsive_engines: [
        ['google', 'timeout'],
        ['duckduckgo', 'connection error'],
      ],
    }),
  })
  assert.equal(r.ok, false)
  assert.equal(r.status, 'offline')
  assert.match(JSON.parse(r.content).message, /offline/)
})

test('SearXNG down or erroring is "unavailable" and never throws', async () => {
  const down = await webSearch('x', {
    fetchImpl: async () => {
      throw new Error('getaddrinfo ENOTFOUND fraymus_searxng')
    },
  })
  assert.equal(down.status, 'unavailable')
  assert.equal(down.ok, false)
  const http = await webSearch('x', { fetchImpl: fakeFetch({}, 403) })
  assert.equal(http.status, 'unavailable')
  assert.match(JSON.parse(http.content).message, /HTTP 403/)
})

test('a slow SearXNG is cut off by the timeout', async () => {
  // AbortSignal.timeout's timer does not hold the process open; a real request's socket does. Stand in for it.
  const keepAlive = setInterval(() => {}, 1000)
  try {
    const r = await webSearch('x', {
      timeoutMs: 50,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        ),
    })
    assert.equal(r.status, 'unavailable')
  } finally {
    clearInterval(keepAlive)
  }
})

test('empty query and genuinely empty results', async () => {
  assert.equal((await webSearch('  ', { fetchImpl: fakeFetch({}) })).ok, false)
  const none = await webSearch('zzqx', {
    fetchImpl: fakeFetch({ results: [], unresponsive_engines: [] }),
  })
  assert.equal(none.status, 'no_results')
  assert.equal(none.ok, true)
})
