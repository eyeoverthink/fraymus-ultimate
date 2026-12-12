import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  FRAYMUS_SUPPLY_APPS,
  FRAYMUS_CORE_APPS,
  FRAYMUS_SUPPLY_CONTAINERS,
  FRAYMUS_SUPPLY_NETWORK,
  fraymusSuiteHref,
} from '../../constants/fraymus_suite.js'

test('fraymus-supply registry: the five tools, their containers and ports', () => {
  assert.deepEqual(
    FRAYMUS_SUPPLY_APPS.map((a) => [a.id, a.container, a.port]),
    [
      ['gitea', 'fraymus-gitea', 3000],
      ['code-server', 'fraymus-code-server', 8443],
      ['uptime-kuma', 'fraymus-uptime-kuma', 3001],
      ['filebrowser', 'fraymus-filebrowser', 8086],
      ['excalidraw', 'fraymus-excalidraw', 8087],
    ]
  )
  assert.equal(FRAYMUS_SUPPLY_CONTAINERS.length, 5)
  assert.equal(FRAYMUS_SUPPLY_NETWORK, 'fraymus-supply')
  for (const p of [8085, 8090, 8100, 8200, 8310]) assert.ok(!FRAYMUS_SUPPLY_APPS.some((a) => a.port === p))
})

test('fraymus suite links follow the current host', () => {
  const gitea = FRAYMUS_SUPPLY_APPS[0]
  assert.equal(fraymusSuiteHref(gitea, 'fraymus-home'), 'http://fraymus-home:3000')
  assert.equal(fraymusSuiteHref(gitea, 'localhost'), 'http://localhost:3000')
  assert.equal(fraymusSuiteHref(gitea, '::1'), 'http://[::1]:3000')
  assert.equal(fraymusSuiteHref(FRAYMUS_CORE_APPS[0], 'anything'), '/mirror')
  assert.ok(FRAYMUS_SUPPLY_APPS.every((a) => !/password\s*[:=]/i.test(a.loginHint || '')))
})
