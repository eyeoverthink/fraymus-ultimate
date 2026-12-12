/**
 * Fraymus Ultimate (agent tools, stage 2): query_knowledge_base.
 *
 * With tools on, the knowledge base (Qdrant, RagService's hybrid search) and the offline library (Kiwix full-text)
 * are no longer searched before every answer; the model calls this when it wants them. Both sources are searched
 * in parallel, each with its own time limit, so a slow knowledge base never blocks the library. Passages come back
 * with their sources, and the chunks are handed to `onSources` so the answer's Sources list still shows them.
 */
import type { ToolResult } from './agent_loop.js'
import { truncate } from './agent_loop.js'

export type KbChunk = { text: string; score?: number; metadata?: Record<string, any> }

export type KnowledgeBaseDeps = {
  /** RagService.searchSimilarDocuments, already bound to the right collection and relevance floor. */
  searchDocuments?: (query: string) => Promise<KbChunk[]>
  /** LibrarySearchService.ground: the best page in the offline library, or null. */
  libraryPage?: (query: string) => Promise<KbChunk | null>
  /** Other matching library page titles, for the model to know what else is there. */
  libraryTitles?: (query: string) => Promise<string[]>
  timeoutMs?: number
  onSources?: (chunks: KbChunk[]) => void
}

const PASSAGE_CHARS = 1200
const MAX_PASSAGES = 5

async function within<T>(
  p: Promise<T>,
  ms: number,
  fallback: T
): Promise<{ value: T; late: boolean; failed: boolean }> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      p.then((value) => ({ value, late: false, failed: false })),
      new Promise<{ value: T; late: boolean; failed: boolean }>((resolve) => {
        timer = setTimeout(() => resolve({ value: fallback, late: true, failed: false }), ms)
      }),
    ])
  } catch {
    return { value: fallback, late: false, failed: true }
  } finally {
    clearTimeout(timer)
  }
}

const sourceOf = (c: KbChunk) =>
  String(
    c.metadata?.archive_title ||
      c.metadata?.full_title ||
      c.metadata?.article_title ||
      c.metadata?.source ||
      'unknown'
  )

export async function queryKnowledgeBase(
  query: string,
  deps: KnowledgeBaseDeps
): Promise<ToolResult> {
  const q = String(query ?? '').trim()
  if (!q)
    return {
      ok: false,
      content: 'Error: query_knowledge_base needs a non-empty "query".',
      summary: 'empty query',
    }
  const ms = deps.timeoutMs ?? 10_000
  const [docs, page, titles] = await Promise.all([
    deps.searchDocuments ? within(deps.searchDocuments(q), ms, [] as KbChunk[]) : null,
    deps.libraryPage ? within(deps.libraryPage(q), ms, null as KbChunk | null) : null,
    deps.libraryTitles ? within(deps.libraryTitles(q), ms, [] as string[]) : null,
  ])

  const chunks: KbChunk[] = []
  if (page?.value)
    chunks.push({ ...page.value, metadata: { origin: 'library', ...page.value.metadata } })
  for (const d of docs?.value ?? [])
    chunks.push({ ...d, metadata: { origin: 'knowledge_base', ...d.metadata } })
  const kept = chunks.slice(0, MAX_PASSAGES)
  if (kept.length) deps.onSources?.(kept)

  const notes: string[] = []
  if (!deps.searchDocuments) notes.push('document search is switched off')
  else if (docs?.late) notes.push('document search was too slow and was skipped')
  else if (docs?.failed) notes.push('document search failed')
  if (deps.libraryPage && (page?.late || page?.failed))
    notes.push('the library did not answer in time')

  const passages = kept.map((c) => ({
    source: sourceOf(c),
    origin: c.metadata?.origin,
    ...(c.metadata?.source ? { path: c.metadata.source } : {}),
    text: truncate(String(c.text ?? '').trim(), PASSAGE_CHARS),
  }))
  const moreTitles = (titles?.value ?? [])
    .filter((t) => !passages.some((p) => p.source.startsWith(t)))
    .slice(0, 5)
  const content = JSON.stringify({
    status: passages.length ? 'ok' : 'no_results',
    query: q,
    passages,
    ...(moreTitles.length ? { other_library_pages: moreTitles } : {}),
    ...(notes.length ? { notes } : {}),
    note: passages.length
      ? "These are from the offline library and the user's knowledge base. Name the source of what you use."
      : 'Nothing relevant was found offline. Say so if you answer from general knowledge.',
  })
  return {
    ok: true,
    content,
    summary: passages.length
      ? `${passages.length} passage${passages.length === 1 ? '' : 's'}: ${truncate(passages[0].source, 60)}`
      : 'nothing found' + (notes.length ? ` (${notes.join('; ')})` : ''),
  }
}
