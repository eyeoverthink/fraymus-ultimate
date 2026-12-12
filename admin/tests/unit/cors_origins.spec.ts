/**
 * Admin CORS allowlist (config/cors.ts): same-origin + CORS_ALLOWED_ORIGINS, default localhost. Plain-node suite.
 */
import * as assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { isCorsOriginAllowed, normalizeOrigin, parseCorsAllowlist } from '../../app/utils/cors_origins.js'

test('default (unset): localhost origins on any port and same-origin are allowed; others are not', () => {
  const allow = parseCorsAllowlist(undefined)
  for (const o of ['http://localhost:8085', 'http://localhost', 'http://127.0.0.1:5173', 'https://localhost:3000', 'http://[::1]:8080'])
    assert.equal(isCorsOriginAllowed(o, allow, 'localhost:8085'), true, o)
  for (const o of ['https://evil.example', 'http://localhost.evil.example', 'http://10.0.0.5:8085', 'null', '*', '', 'file://x'])
    assert.equal(isCorsOriginAllowed(o, allow, 'localhost:8085'), false, o)
  // same-origin: the page was served from this Host, whatever that host is (LAN name or IP)
  assert.equal(isCorsOriginAllowed('http://my-admin.lan:8085', allow, 'my-admin.lan:8085'), true)
  assert.equal(isCorsOriginAllowed('http://my-admin.lan:8085', allow, 'other.lan:8085'), false)
})

test('CORS_ALLOWED_ORIGINS: exact origins, normalized; wildcard ignored; localhost default turns off', () => {
  const allow = parseCorsAllowlist(' https://app.example.com , http://Studio.Example:3000/ , * ')
  assert.deepEqual([...allow.origins].sort(), ['http://studio.example:3000', 'https://app.example.com'])
  assert.equal(allow.localhostDefault, false)
  assert.equal(isCorsOriginAllowed('https://app.example.com', allow), true)
  assert.equal(isCorsOriginAllowed('http://studio.example:3000', allow), true)
  assert.equal(isCorsOriginAllowed('http://app.example.com', allow), false)
  assert.equal(isCorsOriginAllowed('http://localhost:8085', allow), false)
  assert.equal(isCorsOriginAllowed('http://localhost:8085', allow, 'localhost:8085'), true)
  assert.equal(parseCorsAllowlist('*').localhostDefault, true)
  assert.equal(normalizeOrigin('ftp://x'), null)
})

test('config/cors.ts no longer lists the * origin and uses the allowlist', () => {
  const src = readFileSync(new URL('../../config/cors.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /origin: \['\*'\]/)
  assert.match(src, /isCorsOriginAllowed\(requestOrigin, allowlist, ctx\.request\.header\('host'\)\)/)
})
