/**
 * Fraymus Ultimate (agent tools): the tool-calling loop. Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MAX_TOOL_ROUNDS,
  MAX_TOOL_RESULT_CHARS,
  parseToolArguments,
  runAgentLoop,
  type LoopChunk,
  type LoopMessage,
} from '../../app/utils/agent_tools/agent_loop.js'

async function* chunks(...items: LoopChunk[]) {
  for (const c of items) yield c
}
const text = (content: string, done = false, extra: Partial<LoopChunk> = {}): LoopChunk => ({
  message: { content },
  done,
  ...extra,
})
const callChunk = (name: string, args: unknown): LoopChunk => ({
  message: { content: '', tool_calls: [{ function: { name, arguments: args as any } }] },
  done: false,
})

async function collect(gen: AsyncIterable<any>) {
  const out: any[] = []
  for await (const x of gen) out.push(x)
  return out
}

test('a model that answers directly makes one call and no tool runs', async () => {
  let calls = 0
  const out = await collect(
    runAgentLoop({
      messages: [{ role: 'user', content: 'hi' }],
      tools: { web_search: async () => assert.fail('no tool should run') },
      callModel: async (_m, withTools) => {
        calls++
        assert.equal(withTools, true)
        return chunks(
          text('Hel'),
          text('lo', true, { done_reason: 'stop', usage: { promptTokens: 5 } })
        )
      },
    })
  )
  assert.equal(calls, 1)
  assert.deepEqual(out.map((c) => c.message.content).join(''), 'Hello')
  assert.equal(out.at(-1).done, true)
  assert.equal(out.at(-1).done_reason, 'stop')
})

test('tool call -> tool runs -> result is fed back -> final answer', async () => {
  const seen: LoopMessage[][] = []
  let round = 0
  const out = await collect(
    runAgentLoop({
      messages: [{ role: 'user', content: 'what is fib(50)?' }],
      tools: {
        execute_python: async (args) => {
          assert.match(String(args.code), /fib/)
          return {
            ok: true,
            content: '{"stdout":"12586269025\\n"}',
            summary: 'exit 0: 12586269025',
          }
        },
      },
      callModel: async (messages) => {
        seen.push(messages.map((m) => ({ ...m })))
        round++
        if (round === 1) {
          return chunks(
            callChunk('execute_python', { code: 'print(fib(50))' }),
            text('', true, { done_reason: 'stop', usage: { promptTokens: 9 } })
          )
        }
        return chunks(
          text('12586269025', true, { done_reason: 'stop', usage: { promptTokens: 50 } })
        )
      },
    })
  )
  assert.equal(round, 2)
  const second = seen[1]
  assert.equal(second.at(-2)?.role, 'assistant')
  assert.equal(second.at(-2)?.tool_calls?.[0].function.name, 'execute_python')
  assert.deepEqual(second.at(-1), {
    role: 'tool',
    tool_name: 'execute_python',
    content: '{"stdout":"12586269025\\n"}',
  })

  const events = out.filter((x) => 'toolEvent' in x).map((x) => x.toolEvent)
  assert.deepEqual(
    events.map((e) => e.phase),
    ['call', 'result']
  )
  assert.equal(events[0].summary, 'execute_python(1 line of Python)')
  assert.equal(events[1].ok, true)

  const modelChunks = out.filter((x) => !('toolEvent' in x))
  // the round that ended in a tool call is not reported as the end of the answer
  const doneChunks = modelChunks.filter((c) => c.done)
  assert.equal(doneChunks.length, 1)
  assert.equal(doneChunks[0].message.content, '12586269025')
  // tool_calls never reach the client; usage only from the first round
  assert.ok(modelChunks.every((c) => c.message.tool_calls === undefined))
  assert.deepEqual(
    modelChunks.filter((c) => c.usage).map((c) => c.usage),
    [{ promptTokens: 9 }]
  )
})

test('the loop is capped: after MAX_TOOL_ROUNDS the model is asked once more without tools', async () => {
  const withToolsLog: boolean[] = []
  let ran = 0
  const out = await collect(
    runAgentLoop({
      messages: [{ role: 'user', content: 'loop forever' }],
      tools: { web_search: async () => (ran++, { ok: true, content: 'r', summary: 's' }) },
      callModel: async (_m, withTools) => {
        withToolsLog.push(withTools)
        return withTools
          ? chunks(callChunk('web_search', { query: 'again' }), text('', true))
          : chunks(text('final', true, { done_reason: 'stop' }))
      },
    })
  )
  assert.equal(MAX_TOOL_ROUNDS, 6)
  assert.equal(ran, 6)
  assert.deepEqual(withToolsLog, [true, true, true, true, true, true, false])
  assert.equal(out.at(-1).message.content, 'final')
})

test('unknown tools, throwing tools and string arguments never crash the chat', async () => {
  let round = 0
  const fed: LoopMessage[] = []
  const out = await collect(
    runAgentLoop({
      messages: [{ role: 'user', content: 'x' }],
      tools: {
        web_search: async () => {
          throw new Error('boom')
        },
      },
      callModel: async (messages) => {
        round++
        if (round === 1) {
          return chunks(
            {
              message: {
                content: '',
                tool_calls: [
                  { function: { name: 'rm_rf', arguments: {} } },
                  { function: { name: 'web_search', arguments: '{"query":"q"}' } },
                ],
              },
              done: false,
            },
            text('', true)
          )
        }
        fed.push(...messages.slice(-2))
        return chunks(text('ok', true))
      },
    })
  )
  assert.match(fed[0].content, /no tool named "rm_rf"/)
  assert.match(fed[1].content, /web_search tool failed: boom/)
  const results = out.filter((x) => x.toolEvent?.phase === 'result').map((x) => x.toolEvent)
  assert.deepEqual(
    results.map((r) => r.ok),
    [false, false]
  )
  assert.equal(
    out.filter((x) => x.toolEvent?.phase === 'call')[1].toolEvent.summary,
    'web_search("q")'
  )
})

test('long tool results are truncated before they reach the model', async () => {
  let round = 0
  let fedLen = 0
  await collect(
    runAgentLoop({
      messages: [{ role: 'user', content: 'x' }],
      tools: {
        web_search: async () => ({ ok: true, content: 'a'.repeat(50_000), summary: 'big' }),
      },
      callModel: async (messages) => {
        if (++round === 1) return chunks(callChunk('web_search', { query: 'q' }), text('', true))
        fedLen = messages.at(-1)!.content.length
        return chunks(text('ok', true))
      },
    })
  )
  assert.ok(fedLen > MAX_TOOL_RESULT_CHARS && fedLen < MAX_TOOL_RESULT_CHARS + 100, String(fedLen))
})

test('an aborted request stops before the next round', async () => {
  const ac = new AbortController()
  let round = 0
  await collect(
    runAgentLoop({
      messages: [{ role: 'user', content: 'x' }],
      signal: ac.signal,
      tools: { web_search: async () => (ac.abort(), { ok: true, content: 'r', summary: 's' }) },
      callModel: async () => {
        round++
        return chunks(callChunk('web_search', { query: 'q' }), text('', true))
      },
    })
  )
  assert.equal(round, 1)
})

test('parseToolArguments accepts objects and JSON strings, and nothing else', () => {
  assert.deepEqual(parseToolArguments({ a: 1 }), { a: 1 })
  assert.deepEqual(parseToolArguments('{"a":1}'), { a: 1 })
  assert.deepEqual(parseToolArguments('not json'), {})
  assert.deepEqual(parseToolArguments([1]), {})
  assert.deepEqual(parseToolArguments(null), {})
})
