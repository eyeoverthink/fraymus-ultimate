/**
 * Fraymus Ultimate (stage 3) regression: "Continue exactly where you left off" after an answer that was cut off
 * while thinking returned HTTP 422. The cut-off assistant turn has no visible text; the body parser converts ""
 * to null (convertEmptyStringsToNull) and the chat validator required a string.
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { chatSchema } from '../../app/validators/ollama.js'

const CONTINUE = 'Continue exactly where you left off. Do not repeat what you already wrote.'

test('a history with an empty (null) assistant turn validates, and the turn becomes ""', async () => {
  const r = await chatSchema.validate({
    model: 'qwen3:30b-a3b',
    stream: true,
    think: true,
    messages: [
      { role: 'user', content: 'What can you do?' },
      { role: 'assistant', content: null },
      { role: 'user', content: CONTINUE },
    ],
  })
  assert.deepEqual(
    r.messages.map((m) => m.content),
    ['What can you do?', '', CONTINUE]
  )
})

test('ordinary messages are unchanged and a wrong role is still rejected', async () => {
  const ok = await chatSchema.validate({ model: 'm', messages: [{ role: 'user', content: 'hi' }] })
  assert.equal(ok.messages[0].content, 'hi')
  await assert.rejects(
    chatSchema.validate({ model: 'm', messages: [{ role: 'tool', content: 'x' }] })
  )
})
