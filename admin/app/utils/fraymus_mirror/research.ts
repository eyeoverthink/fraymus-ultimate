/**
 * FRAYMUS Mirror, Agent 4: Search + RAG + Deep Research + Browser Use.
 * Deep research = plan -> search (SearXNG) -> fetch and read FULL pages (not snippets) -> report with citation IDs.
 * No search results, or no page actually read = no report (REFUSED). Browser Use needs permission browser: true.
 */
import { randomUUID } from 'node:crypto'
import type { ReceiptChain } from './receipts.js'
import { sha256, textItem } from './receipts.js'
import type { Store } from './store.js'
import type { Permissions } from './sva_gate.js'
import { normalizePermissions } from './sva_gate.js'

export type SearchHit = { title: string; url: string; snippet?: string }
export type Page = { ok: boolean; title?: string; url: string; text?: string; status?: string }
export type ResearchDeps = {
  search: (q: string) => Promise<SearchHit[]>
  fetchPage: (url: string) => Promise<Page>
  screenshot?: (url: string) => Promise<{ ok: boolean; png_sha256?: string; title?: string; detail?: string }>
}

const STOP = new Set('the a an and or of to in on for with what how why is are was were be by from at as it its this that which who does do vs'.split(' '))
export const terms = (q: string) => [...new Set(q.toLowerCase().match(/[a-z0-9][a-z0-9.+-]*/g) ?? [])].filter((t) => !STOP.has(t) && t.length > 1)

/** Plan: the question itself, plus up to 2 focused sub-queries. */
export function plan(question: string): string[] {
  const q = question.trim().replace(/\s+/g, ' ')
  const parts = q.split(/\s+(?:and|vs\.?|versus)\s+|[;?]\s*/i).map((s) => s.trim()).filter((s) => s.length > 3 && s !== q)
  return [q, ...parts].slice(0, 3)
}

/** Extractive: the sentences of a page that share the most terms with the question. */
export function keySentences(text: string, question: string, n = 3): string[] {
  const ts = terms(question)
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .filter((s) => s.length > 40 && s.length < 600)
    .map((s, i) => ({ s, i, score: ts.filter((t) => s.toLowerCase().includes(t)).length }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, n)
    .map((x) => x.s)
}

export class Research {
  constructor(private store: Store, private chain: ReceiptChain, private deps: ResearchDeps) {}

  async deepResearch(question: string, opts: { maxPages?: number } = {}) {
    const q = String(question ?? '').trim()
    if (!q) return { status: 'REFUSED' as const, reason: 'no question' }
    const steps = plan(q)
    const hits: SearchHit[] = []
    for (const s of steps) {
      const found = await this.deps.search(s).catch(() => [] as SearchHit[])
      for (const h of found) if (h?.url && !hits.some((x) => x.url === h.url)) hits.push(h)
    }
    if (!hits.length) {
      const r = await this.chain.append('mirror:research:refused', [textItem(q)], [], 'no search results = no report')
      return { status: 'REFUSED' as const, reason: 'no search = no report: the search returned nothing (or search is offline)', plan: steps, receipt: r.hash }
    }
    const sources: Array<{ id: string; title: string; url: string; sha256: string; chars: number; points: string[] }> = []
    for (const h of hits.slice(0, Math.max(1, opts.maxPages ?? 4) * 2)) {
      if (sources.length >= (opts.maxPages ?? 4)) break
      const p = await this.deps.fetchPage(h.url).catch(() => ({ ok: false, url: h.url }) as Page)
      if (!p.ok || !p.text || p.text.length < 200) continue
      sources.push({ id: `S${sources.length + 1}`, title: p.title || h.title, url: p.url || h.url, sha256: sha256(p.text), chars: p.text.length, points: keySentences(p.text, q) })
    }
    if (!sources.length) {
      const r = await this.chain.append('mirror:research:refused', [textItem(q)], [], 'search hits but no full page could be read')
      return { status: 'REFUSED' as const, reason: 'no page could be read in full, so there is nothing to cite', plan: steps, hits: hits.length, receipt: r.hash }
    }
    const lines = [`# Deep research: ${q}`, '', `Plan: ${steps.map((s, i) => `${i + 1}) ${s}`).join(' ')}`, '', '## Findings']
    for (const s of sources) for (const pt of s.points) lines.push(`- ${pt} [${s.id}]`)
    if (!sources.some((s) => s.points.length)) lines.push('- The pages read do not contain sentences matching the question; see sources.')
    lines.push('', '## Sources')
    for (const s of sources) lines.push(`[${s.id}] ${s.title} — ${s.url} (read in full: ${s.chars} chars, sha256 ${s.sha256.slice(0, 16)})`)
    const report = lines.join('\n')
    const r = await this.chain.append('mirror:research:report', [textItem(q), ...sources.map((s) => ({ path: s.url, bytes: s.chars, sha256: s.sha256 }))], [textItem(report)], `${sources.length} sources`)
    return { status: 'OK' as const, plan: steps, searched: hits.length, sources, report, receipt: r.hash }
  }

  /** Browser Use: read-only page reader (+ sandbox Playwright screenshot). Clicking / form filling: NOT CONNECTED. */
  async browser(perms: Partial<Permissions> | undefined, action: { type?: string; url?: string }) {
    const p = normalizePermissions(perms)
    const correlation = randomUUID()
    const entry: Record<string, unknown> = { ts: new Date().toISOString(), correlation, type: action?.type, url: action?.url }
    if (!p.browser) {
      const r = await this.chain.append('mirror:browser:blocked', [textItem(JSON.stringify(action ?? {}))], [], 'browser permission not granted')
      await this.store.log('browser-use', { ...entry, status: 'BLOCKED', receipt: r.hash })
      return { status: 'BLOCKED' as const, reason: 'Browser Use needs permissions.browser = true', receipt: r.hash, correlation }
    }
    const url = String(action?.url ?? '')
    if (!/^https?:\/\//i.test(url)) return { status: 'INVALID' as const, reason: 'url must be http(s)' }
    let result: Record<string, unknown>
    if (action.type === 'screenshot') {
      if (!this.deps.screenshot) result = { status: 'NOT CONNECTED', detail: 'no sandbox screenshot runner' }
      else {
        const s = await this.deps.screenshot(url)
        result = { status: s.ok ? 'OK' : 'FAILED', title: s.title, png_sha256: s.png_sha256, detail: s.detail }
      }
    } else if (action.type === 'open' || action.type === 'read' || !action.type) {
      const pg = await this.deps.fetchPage(url)
      result = pg.ok ? { status: 'OK', title: pg.title, final_url: pg.url, chars: pg.text?.length ?? 0, sha256: sha256(pg.text ?? ''), text: (pg.text ?? '').slice(0, 4000) } : { status: 'FAILED', detail: pg.status }
    } else {
      result = { status: 'NOT CONNECTED', detail: `"${action.type}" (click/type/fill) needs an interactive browser driver, which is not connected` }
    }
    const { text: _t, ...logged } = result as any
    const r = await this.chain.append('mirror:browser:action', [textItem(JSON.stringify({ type: action.type ?? 'open', url }))], [textItem(JSON.stringify(logged))], String(result.status), { correlation })
    await this.store.log('browser-use', { ...entry, ...logged, receipt: r.hash })
    return { ...result, receipt: r.hash, correlation }
  }
}
