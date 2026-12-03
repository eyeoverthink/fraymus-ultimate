/**
 * Outpost: answer from the offline library when document search has nothing.
 *
 * The Knowledge Base (Qdrant) can be empty, switched off, or — with a full Wikipedia indexed on a small machine — too
 * large to search in time (measured on one install: 18.3 M vectors, 99 GB store, 30 GB RAM, every search hit the 60 s
 * timeout and every chat waited for it). The Kiwix server already holds the same books with a full-text index that
 * answers in well under a second. This service asks it, reads the best page's opening, and hands it to the chat
 * pipeline as an ordinary retrieved chunk, so the answer cites it under "Sources" like any other document.
 *
 * Only GET requests to NOMAD's own Kiwix container. A page is used only when its title shares a content word with the
 * question — a poem request does not get an anatomy article pinned to it.
 */
import logger from '@adonisjs/core/services/logger'
import { DockerService } from '#services/docker_service'
import Service from '#models/service'
import { SERVICE_NAMES } from '../../constants/service_names.js'
import type { RetrievedChunk } from '../../types/rag.js'
import {
  decodeEntities,
  openingText,
  contentWords,
  pickBest,
  wantsLibraryLookup,
} from '../utils/library_text.js'
import { normName } from '../utils/places.js'

// 10 s: one lookup is well under a second on a quiet machine, but seen live at over 4 s while an abandoned
// knowledge-base search was still loading the disk
const TIMEOUT_MS = 10_000
const CATALOG_TTL_MS = 10 * 60_000
const PAGE_CHARS = 2500
const SAFE_SEGMENT = /^[^/\\]+$/

/**
 * The library's address as seen from this container. getServiceURL() returns the port the *browser* uses (8090),
 * but inside the Docker network the Kiwix container listens on its own exposed port (8080) — seen live: "fetch
 * failed" on 8090, 200 on 8080. In production read that port from the service's container config; in development
 * (everything on localhost) the browser URL is right. OUTPOST_KIWIX_URL overrides both.
 */
async function kiwixInternalUrl(): Promise<string | null> {
  if (process.env.OUTPOST_KIWIX_URL) return process.env.OUTPOST_KIWIX_URL
  if (process.env.NODE_ENV !== 'production')
    return new DockerService().getServiceURL(SERVICE_NAMES.KIWIX)
  const svc = await Service.query()
    .where('service_name', SERVICE_NAMES.KIWIX)
    .andWhere('installed', true)
    .first()
  if (!svc) return null
  let port = '8080'
  try {
    const exposed = Object.keys(JSON.parse(svc.container_config || '{}')?.ExposedPorts || {})[0]
    if (exposed) port = exposed.split('/')[0]
  } catch {
    // a malformed config keeps kiwix-serve's default port
  }
  return `http://${SERVICE_NAMES.KIWIX}:${port}`
}

type Book = { content: string; title: string; language: string; fullText: boolean; updated: string }
type Hit = { book: string; title: string; key: string }

export class LibrarySearchService {
  private base: string | null = null
  private catalog: Book[] | null = null
  private catalogAt = 0

  constructor(
    private fetchImpl: typeof fetch = fetch,
    private resolveBase: () => Promise<string | null> = kiwixInternalUrl
  ) {}

  private async get(path: string): Promise<string> {
    this.base ??= ((await this.resolveBase()) || '').replace(/\/$/, '') || null
    if (!this.base) throw new Error('the library (Kiwix) is not running')
    const res = await this.fetchImpl(`${this.base}${path}`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const body = await res.text()
    if (!res.ok) throw new Error(`library answered ${res.status}`)
    return body
  }

  async books(): Promise<Book[]> {
    if (this.catalog && Date.now() - this.catalogAt < CATALOG_TTL_MS) return this.catalog
    const body = await this.get('/catalog/v2/entries?count=500')
    const tag = (e: string, t: string) =>
      (e.match(new RegExp(`<${t}>([^<]*)</${t}>`)) || [])[1] || ''
    this.catalog = body
      .split('<entry>')
      .slice(1)
      .map((e) => ({
        content: (e.match(/href="\/content\/([^"/]+)"/) || [])[1] || '',
        title: decodeEntities(tag(e, 'title')),
        language: tag(e, 'language'),
        fullText: /_ftindex:yes/.test(tag(e, 'tags')),
        updated: tag(e, 'updated'),
      }))
      .filter((b) => b.content && SAFE_SEGMENT.test(b.content))
    this.catalogAt = Date.now()
    return this.catalog
  }

  /** Full-text search over every indexed book of the library's main language (kiwix-serve refuses mixed languages). */
  async search(question: string, n = 5): Promise<Hit[]> {
    const words = contentWords(question)
    if (!words.length) return []
    const allBooks = await this.books()
    const indexed = allBooks.filter((b) => b.fullText)
    if (!indexed.length) return []
    const count: Record<string, number> = {}
    for (const b of indexed) count[b.language] = (count[b.language] || 0) + 1
    const lang = Object.entries(count).sort((a, b) => b[1] - a[1])[0][0]
    const books = indexed.filter((b) => b.language === lang).map((b) => b.content)
    const body = await this.get(
      `/search?${books.map((c) => `books.name=${encodeURIComponent(c)}`).join('&')}&pattern=${encodeURIComponent(words.join(' '))}&pageLength=${n}&format=xml`
    )
    return [...body.matchAll(/<item>\s*<title>([^<]*)<\/title>\s*<link>([^<]*)<\/link>/g)]
      .map((m) => {
        const p = decodeEntities(m[2]).match(/^\/content\/([^/]+)\/(.+)$/)
        return p && books.includes(p[1])
          ? { book: p[1], title: decodeEntities(m[1]).trim(), key: decodeURIComponent(p[2]) }
          : null
      })
      .filter((h): h is Hit => !!h)
  }

  /**
   * The best page for a question as a retrieved chunk, or null: among the first five hits, the one whose title holds
   * the most of the question's content words — at least one, or nothing is returned.
   */
  /**
   * Coordinates of a place from its article in the library's encyclopedia: the article whose title is the name
   * (title suggestions, so redirects resolve), read for its `<span class="geo">lat; lon</span>`. Null when none.
   */
  async coords(
    name: string
  ): Promise<{ title: string; lat: number; lon: number; book: string } | null> {
    try {
      const wanted = normName(name)
      if (!wanted) return null
      const catalog = await this.books()
      const wiki = catalog
        .filter((b) => /wikipedia/i.test(b.content) && b.fullText)
        .sort((a, b) => b.updated.localeCompare(a.updated))[0]
      if (!wiki) return null
      const body = await this.get(
        `/suggest?content=${encodeURIComponent(wiki.content)}&term=${encodeURIComponent(name)}&count=10`
      )
      let list: { kind?: string; path?: string; value?: string }[] = []
      try {
        list = JSON.parse(body)
      } catch {
        return null
      }
      const hit = list.find(
        (x) => x.kind === 'path' && x.path && normName(decodeEntities(x.value || '')) === wanted
      )
      if (!hit?.path) return null
      const html = await this.get(
        `/content/${wiki.content}/${hit.path.split('/').map(encodeURIComponent).join('/')}`
      )
      const m = html.match(
        /<span class="geo"[^>]*>\s*(-?\d+(?:\.\d+)?)\s*;\s*(-?\d+(?:\.\d+)?)\s*<\/span>/
      )
      return m
        ? {
            title: decodeEntities(hit.value || name),
            lat: Number(m[1]),
            lon: Number(m[2]),
            book: wiki.title,
          }
        : null
    } catch (error) {
      logger.warn(
        `[Library] no coordinates for "${name}": ${error instanceof Error ? error.message : error}`
      )
      return null
    }
  }

  async ground(question: string): Promise<RetrievedChunk | null> {
    const t0 = Date.now()
    try {
      if (!wantsLibraryLookup(question)) return null
      const words = contentWords(question)
      const hits = await this.search(question, 5)
      const best = pickBest(hits, words)
      if (!best) return null
      const segs = best.h.key.split('/')
      if (segs.some((s, i) => s === '.' || s === '..' || (!s && i !== segs.length - 1))) return null
      const html = await this.get(
        `/content/${best.h.book}/${segs.map(encodeURIComponent).join('/')}`
      )
      let text = openingText(html)
      if (text.length < 80) return null
      if (text.length > PAGE_CHARS)
        text = text.slice(0, text.lastIndexOf('. ', PAGE_CHARS) + 1 || PAGE_CHARS)
      const catalog = await this.books()
      const book = catalog.find((b) => b.content === best.h.book)
      logger.debug(`[Library] "${best.h.title}" from ${best.h.book} in ${Date.now() - t0} ms`)
      return {
        text,
        score: Math.min(0.9, 0.5 + 0.1 * best.o),
        metadata: {
          article_title: best.h.title,
          // citations and context labels show archive_title first: name the page, then the book it is in
          archive_title: `${best.h.title} — ${book?.title || best.h.book}`,
          source: `/content/${best.h.book}/${best.h.key}`,
          origin: 'library',
        },
      }
    } catch (error) {
      logger.warn(`[Library] no library answer: ${error instanceof Error ? error.message : error}`)
      return null
    }
  }
}
