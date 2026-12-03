/**
 * Outpost: what the chat pipeline does when document search has nothing — the offline library steps in — and when
 * document search is too slow — the chat stops waiting for it.
 *
 * Japa suite (needs the ignited app): node ace test --suites=unit --files=library_fallback
 */
import { test } from '@japa/runner'
import { RagPipelineService } from '#services/rag_pipeline_service'
import type { RetrievedChunk } from '../../types/rag.js'

function makeService(
  opts: {
    searchResults?: RetrievedChunk[]
    searchDelayMs?: number
    libraryPage?: RetrievedChunk | null
    /** Fraymus Ultimate: when set, the service loads the embedder first, taking this long */
    warmDelayMs?: number
  } = {}
) {
  const calls = { search: 0, library: 0, warm: 0 }
  const ragService: Record<string, any> = {
    async hasDocuments() {
      return true
    },
    async searchSimilarDocuments() {
      calls.search++
      if (opts.searchDelayMs) await new Promise((r) => setTimeout(r, opts.searchDelayMs))
      return opts.searchResults ?? []
    },
  }
  if (opts.warmDelayMs !== undefined)
    ragService.warmEmbeddingModel = async () => {
      calls.warm++
      await new Promise((r) => setTimeout(r, opts.warmDelayMs))
    }
  // Same stand-ins as rag_retrieval_toggle.spec.ts: a fixed window and ratio keep these tests about the fallback.
  const ollamaService = {
    async chat() {
      return { message: { content: 'rewritten query' } }
    },
    async awaitGpu() {
      return { waitedS: 0, state: null }
    },
    async getModelInfo() {
      return { hasThinking: false, parameterSize: '8.0B' }
    },
    async getModels() {
      return []
    },
    async checkModelHasThinking() {
      return false
    },
  }
  const service = new RagPipelineService(
    ollamaService as any,
    ragService as any,
    {
      async getSystemPrompt() {
        return null
      },
    } as any,
    {
      async windowFor() {
        return 8192
      },
    } as any,
    {
      async ratioFor() {
        return 1
      },
    } as any,
    {
      async resolveModel() {
        return null
      },
      async judge() {
        return { kept: [], rejected: 0, judged: false, ms: 0 }
      },
    } as any
  )
  service.library = {
    async ground() {
      calls.library++
      return opts.libraryPage === undefined
        ? {
            text: 'Boil water for one minute to make it safe to drink.',
            score: 0.7,
            metadata: {
              article_title: 'Water purification',
              archive_title: 'Wikipedia',
              source: '/content/wikipedia/Water_purification',
              origin: 'library',
            },
          }
        : opts.libraryPage
    },
  }
  return { service, calls }
}
const ask = [{ role: 'user' as const, content: 'how do I purify water?' }]

test.group('Outpost | library fallback', () => {
  test('empty document search + fallback on: the library page is retrieved and marked', async ({
    assert,
  }) => {
    const { service, calls } = makeService()
    const trace = await service.buildPrompt(ask, 'llama3.1:8b', {
      libraryFallback: true,
      skipQueryRewrite: true,
    })
    assert.equal(calls.library, 1)
    assert.isTrue(trace.fromLibrary)
    assert.equal(trace.retrieved[0].metadata?.article_title, 'Water purification')
  })

  test('fallback off (the eval harness default): the library is never asked', async ({
    assert,
  }) => {
    const { service, calls } = makeService()
    const trace = await service.buildPrompt(ask, 'llama3.1:8b', { skipQueryRewrite: true })
    assert.equal(calls.library, 0)
    assert.isUndefined(trace.fromLibrary)
  })

  test('documents found: the library is not asked', async ({ assert }) => {
    const { service, calls } = makeService({
      searchResults: [{ text: 'kb body', score: 0.9, metadata: { full_title: 'KB' } }],
    })
    await service.buildPrompt(ask, 'llama3.1:8b', { libraryFallback: true, skipQueryRewrite: true })
    assert.equal(calls.library, 0)
  })

  test('retrieval switched off by the user still gets the library when fallback is on', async ({
    assert,
  }) => {
    const { service, calls } = makeService()
    const trace = await service.buildPrompt(ask, 'llama3.1:8b', {
      skipRetrieval: true,
      libraryFallback: true,
    })
    assert.equal(calls.search, 0)
    assert.equal(calls.library, 1)
    assert.isTrue(trace.fromLibrary)
  })

  test('a slow search is abandoned at the limit; after two late searches in a row the next chat skips it', async ({
    assert,
  }) => {
    ;(RagPipelineService as any).searchSlowUntil = 0
    ;(RagPipelineService as any).lateStreak = 0
    const { service, calls } = makeService({ searchDelayMs: 400, libraryPage: null })
    const opts = { searchTimeoutMs: 50, skipQueryRewrite: true }
    const t0 = Date.now()
    const first = await service.buildPrompt(ask, 'llama3.1:8b', opts)
    assert.isBelow(Date.now() - t0, 350)
    assert.isTrue(first.searchTimedOut)
    const second = await service.buildPrompt(ask, 'llama3.1:8b', opts)
    assert.isTrue(
      second.searchTimedOut,
      'one late search is not a pattern: the second chat tries again'
    )
    const third = await service.buildPrompt(ask, 'llama3.1:8b', opts)
    assert.isUndefined(third.searchTimedOut, 'skipped, not timed out again')
    assert.equal(calls.search, 2, 'the third chat does not start a search at all')
    ;(RagPipelineService as any).searchSlowUntil = 0
  })

  test('Fraymus Ultimate: one late search after a restart does not switch document search off', async ({
    assert,
  }) => {
    // live 2026-12-03: the first search after nomad_admin restarted ran past 8 s once, and every chat for the next
    // 10 minutes answered from the library alone
    ;(RagPipelineService as any).searchSlowUntil = 0
    ;(RagPipelineService as any).lateStreak = 0
    const slow = makeService({ searchDelayMs: 400, libraryPage: null })
    const first = await slow.service.buildPrompt(ask, 'llama3.1:8b', {
      searchTimeoutMs: 50,
      skipQueryRewrite: true,
    })
    assert.isTrue(first.searchTimedOut)
    const fast = makeService({ searchDelayMs: 5, libraryPage: null })
    const second = await fast.service.buildPrompt(ask, 'llama3.1:8b', {
      searchTimeoutMs: 50,
      skipQueryRewrite: true,
    })
    assert.isUndefined(second.searchTimedOut)
    assert.equal(fast.calls.search, 1, 'the next chat searched')
    assert.equal((RagPipelineService as any).lateStreak, 0, 'a search in time resets the streak')
  })

  test('Fraymus Ultimate: loading the embedder does not count against the search limit', async ({
    assert,
  }) => {
    // live: a one-model Ollama spent ~7 s swapping qwen3:14b for the embedder, and every first search was "too slow"
    ;(RagPipelineService as any).searchSlowUntil = 0
    const { service, calls } = makeService({
      warmDelayMs: 300,
      searchDelayMs: 10,
      libraryPage: null,
    })
    const trace = await service.buildPrompt(ask, 'llama3.1:8b', {
      searchTimeoutMs: 100,
      skipQueryRewrite: true,
    })
    assert.equal(calls.warm, 1)
    assert.equal(calls.search, 1)
    assert.isUndefined(trace.searchTimedOut, 'the swap took 300 ms, the search 10 ms: not slow')
    ;(RagPipelineService as any).searchSlowUntil = 0
  })
})
