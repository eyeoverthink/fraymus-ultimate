/**
 * Mirror operator auth for grant/handoff minting. Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  authorizeMirrorOperator,
  extractBearer,
  resolveMirrorOperatorToken,
} from '../../app/utils/fraymus_mirror/operator_auth.js'
import { resolveCorsOrigins, isOriginAllowed } from '../../app/utils/cors_origins.js'

test('resolveMirrorOperatorToken prefers FRAYMUS_MIRROR_OPERATOR_TOKEN over APP_KEY', () => {
  assert.equal(resolveMirrorOperatorToken('op-secret', 'app-key'), 'op-secret')
  assert.equal(resolveMirrorOperatorToken('', 'app-key'), 'app-key')
  assert.equal(resolveMirrorOperatorToken(undefined, 'app-key'), 'app-key')
  assert.equal(resolveMirrorOperatorToken('  tok  ', 'app-key'), 'tok')
})

test('extractBearer reads Authorization: Bearer tokens', () => {
  assert.equal(extractBearer('Bearer abc.def'), 'abc.def')
  assert.equal(extractBearer('bearer xyz'), 'xyz')
  assert.equal(extractBearer('Basic nope'), null)
  assert.equal(extractBearer(null), null)
  assert.equal(extractBearer(''), null)
})

test('authorizeMirrorOperator rejects unauthenticated grant/handoff minting', () => {
  const expected = 'mirror-op-secret'
  assert.deepEqual(authorizeMirrorOperator({ expectedToken: expected }), {
    ok: false,
    status: 401,
    error: 'mirror operator credentials required',
  })
  assert.deepEqual(authorizeMirrorOperator({ authorization: 'Bearer wrong', expectedToken: expected }), {
    ok: false,
    status: 401,
    error: 'mirror operator credentials required',
  })
  assert.deepEqual(authorizeMirrorOperator({ operatorHeader: 'wrong', expectedToken: expected }), {
    ok: false,
    status: 401,
    error: 'mirror operator credentials required',
  })
  assert.deepEqual(authorizeMirrorOperator({ expectedToken: '' }), {
    ok: false,
    status: 401,
    error: 'mirror operator credentials are not configured',
  })
})

test('authorizeMirrorOperator accepts Bearer or x-fraymus-operator with the server secret', () => {
  const expected = 'mirror-op-secret'
  assert.deepEqual(authorizeMirrorOperator({ authorization: 'Bearer mirror-op-secret', expectedToken: expected }), {
    ok: true,
  })
  assert.deepEqual(authorizeMirrorOperator({ operatorHeader: 'mirror-op-secret', expectedToken: expected }), {
    ok: true,
  })
  // Wrong length must not throw from timingSafeEqual
  assert.equal(authorizeMirrorOperator({ authorization: 'Bearer short', expectedToken: expected }).ok, false)
})

test('resolveCorsOrigins uses CORS_ORIGINS or falls back to the app URL origin', () => {
  assert.deepEqual(resolveCorsOrigins('https://a.example, https://b.example', 'http://ignored'), [
    'https://a.example',
    'https://b.example',
  ])
  assert.deepEqual(resolveCorsOrigins('*', 'http://localhost:8080'), ['http://localhost:8080'])
  assert.deepEqual(resolveCorsOrigins('', 'http://192.168.1.10:8080/home'), ['http://192.168.1.10:8080'])
  assert.deepEqual(resolveCorsOrigins(undefined, 'not-a-url'), [])
  assert.deepEqual(resolveCorsOrigins(undefined, undefined), [])
})

test('isOriginAllowed only reflects configured origins', () => {
  const allowed = ['http://localhost:8080', 'https://nomad.local']
  assert.equal(isOriginAllowed(null, allowed), true)
  assert.equal(isOriginAllowed('http://localhost:8080', allowed), true)
  assert.equal(isOriginAllowed('https://evil.example', allowed), false)
})
