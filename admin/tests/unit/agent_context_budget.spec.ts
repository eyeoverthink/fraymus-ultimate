/**
 * Fraymus Ultimate (agent tools, stage 2): tool conversations stay inside the context window.
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { fitToBudget, TRIMMED_MARKER } from '../../app/utils/agent_tools/context_budget.js'
import { runAgentLoop, type LoopChunk } from '../../app/utils/agent_tools/agent_loop.js'

// 1 token per 4 characters, no overhead: easy to reason about
const est = (msgs: Array<{ content: string }>) =>
  msgs.reduce((n, m) => n + Math.ceil(m.content.length / 4), 0)

const convo = () => [
  { role: 'system', content: 's'.repeat(400) }, // 100
  { role: 'user', content: 'q'.repeat(40) }, // 10
  { role: 'assistant', content: '', tool_calls: [] },
  { role: 'tool', tool_name: 'web_search', content: 'a'.repeat(4000) }, // 1000
  { role: 'assistant', content: '', tool_calls: [] },
  { role: 'tool', tool_name: 'browse_url', content: 'b'.repeat(8000) }, // 2000
]

test('under budget: nothing changes', () => {
  const r = fitToBudget(convo(), 10_000, est)
  assert.equal(r.trimmed, 0)
  assert.equal(r.messages[5].content.length, 8000)
})

test('over budget: the oldest tool result is stubbed first, system prompt and question are kept', () => {
  const r = fitToBudget(convo(), 2500, est)
  assert.equal(r.trimmed, 1)
  assert.ok(String(r.messages[3].content).startsWith(TRIMMED_MARKER))
  assert.match(String(r.messages[3].content), /4000 characters from web_search/)
  assert.equal(
    r.messages[5].content.length,
    8000,
    'the newest result is kept whole when that is enough'
  )
  assert.equal(r.messages[0].content, 's'.repeat(400))
  assert.equal(r.messages[1].content, 'q'.repeat(40))
  assert.ok(r.tokens <= 2500)
})

test('still over: the newest result is cut to fit', () => {
  const r = fitToBudget(convo(), 1200, est)
  assert.equal(r.trimmed, 2)
  assert.match(String(r.messages[5].content), /cut to fit the context window/)
  assert.ok(r.tokens <= 1200, String(r.tokens))
})

test('the loop budgets every call after the first and says when it shortened something', async () => {
  async function* chunks(...items: LoopChunk[]) {
    for (const c of items) yield c
  }
  const sent: number[] = []
  let round = 0
  const out: any[] = []
  for await (const x of runAgentLoop({
    messages: [
      { role: 'system', content: 's'.repeat(400) },
      { role: 'user', content: 'q' },
    ],
    tools: { web_search: async () => ({ ok: true, content: 'r'.repeat(3000), summary: 'big' }) },
    budget: { maxPromptTokens: 1000, estimate: est },
    callModel: async (messages) => {
      sent.push(est(messages.map((m) => ({ content: String(m.content) }))))
      round++
      return round <= 3
        ? chunks({
            message: {
              content: '',
              tool_calls: [{ function: { name: 'web_search', arguments: { query: 'q' } } }],
            },
            done: true,
          })
        : chunks({ message: { content: 'done' }, done: true })
    },
  }))
    out.push(x)
  assert.ok(
    sent.every((t) => t <= 1000),
    JSON.stringify(sent)
  )
  assert.ok(out.some((x) => x.toolEvent?.phase === 'note' && /shortened/.test(x.toolEvent.summary)))
})
