/**
 * Fraymus Ultimate (agent tools, stage 1): web_search, backed by a self-hosted SearXNG.
 *
 * SearXNG runs in its own container on the NOMAD Docker network (no host port) and is asked for JSON. When the
 * machine has no internet, SearXNG still answers but every engine fails; that is reported to the model as
 * "offline" so it says so instead of inventing results. A SearXNG that is down or unreachable is "unavailable".
 * Neither ever throws into the chat.
 */
import type { ToolResult } from './agent_loop.js'
import { truncate } from './agent_loop.js'

export const DEFAULT_SEARXNG_URL = 'http://fraymus_searxng:8080'
const MAX_RESULTS = 5
const MAX_SNIPPET = 300

type FetchLike = (
  url: string,
  init?: { signal?: AbortSignal; headers?: Record<string, string> }
) => Promise<{
  ok: boolean
  status: number
  json(): Promise<any>
}>

export type WebSearchOptions = {
  baseUrl?: string
  fetchImpl?: FetchLike
  timeoutMs?: number
  maxResults?: number
  signal?: AbortSignal
  now?: () => Date
}

export type WebSearchStatus = 'ok' | 'no_results' | 'offline' | 'unavailable'

export async function webSearch(
  query: string,
  opts: WebSearchOptions = {}
): Promise<ToolResult & { status: WebSearchStatus }> {
  const q = String(query ?? '').trim()
  if (!q) {
    return {
      ok: false,
      status: 'no_results',
      content: 'Error: web_search needs a non-empty "query".',
      summary: 'empty query',
    }
  }
  const baseUrl = (opts.baseUrl || DEFAULT_SEARXNG_URL).replace(/\/+$/, '')
  const fetchImpl: FetchLike = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike)
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 12_000)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout
  const retrievedAt = (opts.now ?? (() => new Date()))().toISOString()

  let data: any
  try {
    const res = await fetchImpl(
      `${baseUrl}/search?q=${encodeURIComponent(q)}&format=json&safesearch=1`,
      {
        signal,
        headers: { Accept: 'application/json' },
      }
    )
    if (!res.ok) throw new Error(`the search service answered HTTP ${res.status}`)
    data = await res.json()
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      status: 'unavailable',
      content: JSON.stringify({
        status: 'unavailable',
        query: q,
        message:
          `The local web search service could not be reached (${truncate(reason, 160)}). ` +
          'Tell the user web search is unavailable right now, then answer from the offline library or general knowledge and say that is what you did.',
      }),
      summary: 'web search unavailable',
    }
  }

  const results = (Array.isArray(data?.results) ? data.results : [])
    .filter((r: any) => r && typeof r.url === 'string')
    .slice(0, opts.maxResults ?? MAX_RESULTS)
    .map((r: any) => ({
      title: truncate(String(r.title ?? ''), 200),
      url: r.url,
      snippet: truncate(
        String(r.content ?? '')
          .replace(/\s+/g, ' ')
          .trim(),
        MAX_SNIPPET
      ),
      ...(r.publishedDate ? { published: String(r.publishedDate) } : {}),
    }))

  if (results.length === 0) {
    const failing = Array.isArray(data?.unresponsive_engines) ? data.unresponsive_engines.length : 0
    if (failing > 0) {
      return {
        ok: false,
        status: 'offline',
        content: JSON.stringify({
          status: 'offline',
          query: q,
          message:
            'Web search is offline: every search engine was unreachable, so this machine probably has no internet right now. ' +
            'Tell the user that, then answer from the offline library or general knowledge and say that is what you did.',
        }),
        summary: 'offline: no search engine reachable',
      }
    }
    return {
      ok: true,
      status: 'no_results',
      content: JSON.stringify({
        status: 'no_results',
        query: q,
        retrieved_at: retrievedAt,
        results: [],
      }),
      summary: 'no results',
    }
  }

  return {
    ok: true,
    status: 'ok',
    content: JSON.stringify({
      status: 'ok',
      query: q,
      retrieved_at: retrievedAt,
      results,
      note: 'Cite the url of each result you use. Snippets are short; do not state details they do not contain.',
    }),
    summary: `${results.length} result${results.length === 1 ? '' : 's'}`,
  }
}
