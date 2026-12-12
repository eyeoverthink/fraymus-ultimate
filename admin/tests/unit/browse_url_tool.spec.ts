/**
 * Fraymus Ultimate (agent tools, stage 2): browse_url's client side. The SSRF guard itself lives in the container
 * and is tested in install/browse/tests/test_app.py. Plain-node suite.
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { browseUrl, DEFAULT_BROWSE_URL } from '../../app/utils/agent_tools/browse_url.js'

const service =
  (body: any, status = 200, seen?: any[]) =>
  async (url: string, init?: any) => {
    seen?.push({ url, init })
    return { ok: status < 300, status, json: async () => body }
  }

test('posts the URL to the browse service and returns title, final URL and Markdown', async () => {
  const seen: any[] = []
  const r = await browseUrl('https://news.ycombinator.com/', {
    fetchImpl: service(
      {
        status: 'ok',
        title: 'Hacker News',
        final_url: 'https://news.ycombinator.com/',
        markdown: '# HN\n1. Story',
        truncated: false,
      },
      200,
      seen
    ),
  })
  assert.equal(seen[0].url, `${DEFAULT_BROWSE_URL}/fetch`)
  assert.equal(seen[0].init.method, 'POST')
  assert.deepEqual(JSON.parse(seen[0].init.body), { url: 'https://news.ycombinator.com/' })
  assert.equal(r.ok, true)
  const body = JSON.parse(r.content)
  assert.equal(body.title, 'Hacker News')
  assert.equal(body.final_url, 'https://news.ycombinator.com/')
  assert.match(body.markdown, /Story/)
  assert.match(r.summary, /Hacker News/)
})

test('non-http(s) URLs are refused before anything is sent', async () => {
  for (const u of [
    'file:///etc/passwd',
    'ftp://x',
    'javascript:alert(1)',
    'nomad_mysql:3306',
    '',
  ]) {
    const r = await browseUrl(u, {
      fetchImpl: async () => assert.fail('must not call the service'),
    })
    assert.equal(r.status, 'blocked', u)
  }
})

test('the service refusing a private address is passed on as blocked', async () => {
  const r = await browseUrl('http://169.254.169.254/latest/meta-data/', {
    fetchImpl: service({
      status: 'blocked',
      message: 'that host resolves to a private, local or reserved address',
    }),
  })
  assert.equal(r.ok, false)
  assert.equal(r.status, 'blocked')
  assert.match(JSON.parse(r.content).message, /private/)
})

test('offline is reported as offline and tells the model not to guess', async () => {
  const r = await browseUrl('https://example.org/', {
    fetchImpl: service({ status: 'offline', message: 'no internet' }),
  })
  assert.equal(r.status, 'offline')
  assert.equal(r.summary, 'offline')
  assert.match(JSON.parse(r.content).message, /do not guess/)
})

test('a browse service that is down or erroring is "unavailable" and never throws', async () => {
  const down = await browseUrl('https://example.org/', {
    fetchImpl: async () => {
      throw new Error('getaddrinfo ENOTFOUND fraymus_browse')
    },
  })
  assert.equal(down.status, 'unavailable')
  const http = await browseUrl('https://example.org/', { fetchImpl: service({}, 502) })
  assert.equal(http.status, 'unavailable')
  const odd = await browseUrl('https://example.org/', { fetchImpl: service({ status: 'weird' }) })
  assert.equal(odd.status, 'error')
})
