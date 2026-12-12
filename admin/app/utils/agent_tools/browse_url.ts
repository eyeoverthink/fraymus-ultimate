/**
 * Fraymus Ultimate (agent tools, stage 2): browse_url, through the fraymus_browse container.
 *
 * The container does the fetching and the SSRF guard (see install/browse/app.py); this side checks the scheme
 * early, maps the service's statuses onto a tool result, and reports a missing service as "unavailable". It never
 * throws into the chat.
 */
import type { ToolResult } from './agent_loop.js'
import { truncate } from './agent_loop.js'

export const DEFAULT_BROWSE_URL = 'http://fraymus_browse:8080'

type FetchLike = (
  url: string,
  init?: { method?: string; signal?: AbortSignal; headers?: Record<string, string>; body?: string }
) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>

export type BrowseOptions = {
  baseUrl?: string
  fetchImpl?: FetchLike
  timeoutMs?: number
  signal?: AbortSignal
}

export type BrowseStatus = 'ok' | 'blocked' | 'offline' | 'unsupported' | 'error' | 'unavailable'

const said = (status: BrowseStatus, url: string, message: string) =>
  JSON.stringify({ status, url, message })

export async function browseUrl(
  rawUrl: string,
  opts: BrowseOptions = {}
): Promise<ToolResult & { status: BrowseStatus }> {
  const url = String(rawUrl ?? '').trim()
  if (!/^https?:\/\//i.test(url)) {
    return {
      ok: false,
      status: 'blocked',
      content: said('blocked', url, 'Only http:// and https:// URLs can be opened.'),
      summary: 'not an http(s) URL',
    }
  }
  const base = (opts.baseUrl || DEFAULT_BROWSE_URL).replace(/\/+$/, '')
  const fetchImpl: FetchLike = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike)
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? 25_000)
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout

  let data: any
  try {
    const res = await fetchImpl(`${base}/fetch`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    })
    if (!res.ok) throw new Error(`the browse service answered HTTP ${res.status}`)
    data = await res.json()
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      status: 'unavailable',
      content: said(
        'unavailable',
        url,
        `The page reader could not be reached (${truncate(reason, 160)}). Tell the user the page could not be opened.`
      ),
      summary: 'page reader unavailable',
    }
  }

  const status = (['ok', 'blocked', 'offline', 'unsupported', 'error'] as const).includes(
    data?.status
  )
    ? (data.status as BrowseStatus)
    : 'error'
  if (status === 'ok') {
    const host = (() => {
      try {
        return new URL(data.final_url).host
      } catch {
        return ''
      }
    })()
    return {
      ok: true,
      status,
      content: JSON.stringify({
        status,
        title: String(data.title ?? ''),
        final_url: data.final_url,
        truncated: !!data.truncated,
        markdown: String(data.markdown ?? ''),
        note: 'Cite final_url for facts taken from this page.',
      }),
      summary: `${truncate(String(data.title || host || 'page'), 80)} (${String(data.markdown ?? '').length} chars)`,
    }
  }
  const message =
    status === 'offline'
      ? 'Offline: this machine has no internet right now, so the page cannot be opened. Tell the user that; do not guess what the page says.'
      : String(data?.message ?? 'The page could not be opened.')
  return {
    ok: false,
    status,
    content: said(status, url, message),
    summary: status === 'offline' ? 'offline' : `${status}: ${truncate(message, 100)}`,
  }
}
