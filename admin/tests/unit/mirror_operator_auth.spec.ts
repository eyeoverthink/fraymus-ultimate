/**
 * Mirror operator auth for grant/handoff minting. Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkOperatorToken, presentedOperatorToken } from '../../app/utils/fraymus_mirror/operator_auth.js'
import { parseAllowedOrigins, isAllowedOrigin } from '../../app/utils/cors_origins.js'

test('operator authentication accepts the configured secret and rejects missing or invalid credentials', () => {
  const expected = 'mirror-op-secret'
  for (const headers of <Record<string, string>[]>[
    { authorization: ['Bearer', expected].join(' ') },
    { 'x-fraymus-admin-token': expected },
  ]) {
    const token = presentedOperatorToken((name) => headers[name])
    assert.deepEqual(checkOperatorToken(token, expected), { ok: true })
  }
  assert.equal(presentedOperatorToken(() => undefined), null)
  assert.equal(presentedOperatorToken((name) => name === 'authorization' ? 'Basic nope' : undefined), null)
  for (const token of [null, 'wrong', 'short']) {
    const result = checkOperatorToken(token, expected)
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.status, 401)
  }
  for (const secret of ['', undefined, 'short']) {
    const result = checkOperatorToken(expected, secret)
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.status, 503)
  }
})

test('CORS allows only configured, valid origins', () => {
  assert.deepEqual(parseAllowedOrigins('https://a.example, https://b.example'), [
    'https://a.example', 'https://b.example',
  ])
  assert.deepEqual(parseAllowedOrigins('*'), [])
  assert.deepEqual(parseAllowedOrigins('http://192.168.1.10:8080/home'), ['http://192.168.1.10:8080'])
  assert.deepEqual(parseAllowedOrigins('not-a-url'), [])
  assert.deepEqual(parseAllowedOrigins(undefined), [])
  const allowed = ['http://localhost:8080', 'https://nomad.local']
  assert.equal(isAllowedOrigin(null, allowed), false)
  assert.equal(isAllowedOrigin('http://localhost:8080', allowed), true)
  assert.equal(isAllowedOrigin('https://evil.example', allowed), false)
})
