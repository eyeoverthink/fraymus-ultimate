import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { gatewayChat } from '../../app/utils/duet/gateway.js'
import { runAgentLoop } from '../../app/utils/agent_tools/agent_loop.js'

test('OpenAI-compatible gateway executes a round trip with a tool and a final answer', async () => {
  const requests: any[] = []
  const server = createServer(async (req, res) => {
    let text = ''
    for await (const chunk of req) text += chunk
    requests.push({ url: req.url, ...JSON.parse(text) })
    const first = requests.length === 1
    res.setHeader('content-type', 'application/json')
    res.end(
      JSON.stringify({
        choices: [
          {
            finish_reason: first ? 'tool_calls' : 'stop',
            message: first
              ? {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'opaque',
                      type: 'function',
                      function: { name: 'lookup', arguments: '{"id":42}' },
                    },
                  ],
                }
              : { role: 'assistant', content: 'found' },
          },
        ],
      })
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const old = { ...process.env }
  try {
    process.env.DUET_GATEWAY_URL = `http://127.0.0.1:${address.port}/v1`
    process.env.DUET_GATEWAY_KEY = 'local-test-only'
    const loop = runAgentLoop({
      messages: [{ role: 'user', content: 'find' }],
      tools: {
        lookup: async (args) => ({ ok: true, content: `result ${args.id}`, summary: 'ok' }),
      },
      callModel: async (messages) =>
        gatewayChat({
          model: 'alias',
          messages,
          tools: [{ type: 'function', function: { name: 'lookup' } }],
        }),
    })
    let answer = ''
    for await (const item of loop) if ('message' in item) answer += item.message.content
    assert.equal(answer, 'found')
    assert.equal(requests.length, 2)
    assert.equal(requests[0].url, '/v1/chat/completions')
    assert.equal(requests[0].model, 'alias')
    assert.equal(requests[1].messages[2].content, 'result 42')
    assert.equal(requests[1].messages[2].tool_call_id, requests[1].messages[1].tool_calls[0].id)
  } finally {
    server.close()
    for (const key of ['DUET_GATEWAY_URL', 'DUET_GATEWAY_KEY']) {
      if (old[key] === undefined) delete process.env[key]
      else process.env[key] = old[key]
    }
  }
})
