import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  FRAYMUS_SUPPLY_APPS,
  FRAYMUS_CORE_APPS,
  FRAYMUS_SUPPLY_CONTAINERS,
  FRAYMUS_SUPPLY_NETWORK,
  fraymusSuiteHref,
} from '../../constants/fraymus_suite.js'
import { FRAYMUS_MEDIA_APPS, FRAYMUS_MEDIA_CONTAINERS, FRAYMUS_MEDIA_NETWORK, FRAYMUS_TRAIN_APPS, FRAYMUS_TRAIN_CONTAINERS, FRAYMUS_TRAIN_NETWORK, FRAYMUS_SPINE_APPS, FRAYMUS_SPINE_CONTAINERS, FRAYMUS_SPINE_NETWORK, FRAYMUS_SUITE_APPS, containerHealth } from '../../constants/fraymus_suite.js'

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

test('fraymus-spine registry: the Phase 1 services + Hindsight memory, containers and clean ports', () => {
  assert.deepEqual(
    FRAYMUS_SPINE_APPS.map((a) => [a.id, a.container, a.port]),
    [
      ['litellm', 'fraymus-litellm', 4000],
      ['pgvector', 'fraymus-pgvector', 5433],
      ['crawl4ai', 'fraymus-crawl4ai', 11235],
      ['browserless', 'fraymus-browserless', 3002],
      ['memory', 'fraymus-memory', 8890],
    ]
  )
  assert.equal(FRAYMUS_SPINE_NETWORK, 'fraymus-spine')
  assert.equal(FRAYMUS_SPINE_CONTAINERS.length, 5)
  const taken = [8085, 8090, 8100, 8200, 8310, 11434, 11435, 3000, 2222, 8443, 3001, 8086, 8087]
  for (const a of FRAYMUS_SPINE_APPS) assert.ok(!taken.includes(a.port!), `${a.id} port ${a.port} collides`)
  const ports = FRAYMUS_SUITE_APPS.filter((a) => a.port).map((a) => a.port)
  assert.equal(new Set(ports).size, ports.length, 'no duplicate ports across the suite')
  assert.ok(FRAYMUS_SPINE_APPS.every((a) => a.apiOnly && !/password\s*[:=]|sk-[a-z0-9]/i.test(a.loginHint || '')))
})

test('container health parsed from docker status', () => {
  assert.equal(containerHealth('Up 5 minutes (healthy)'), 'healthy')
  assert.equal(containerHealth('Up 1 minute (unhealthy)'), 'unhealthy')
  assert.equal(containerHealth('Up 3 seconds (health: starting)'), 'starting')
  assert.equal(containerHealth('Up 2 hours'), 'none')
  assert.equal(containerHealth(null), 'none')
})

test('fraymus-media and fraymus-train registries: containers, networks, no port collisions', () => {
  assert.deepEqual(FRAYMUS_MEDIA_APPS.map((a) => [a.id, a.container, a.port]), [
    ['comfyui', 'fraymus-comfyui', 8188],
    ['speaches', 'fraymus-speaches', 8010],
    ['media-worker', 'fraymus-media-worker', undefined],
  ])
  assert.deepEqual(FRAYMUS_TRAIN_APPS.map((a) => [a.id, a.container, a.port]), [
    ['unsloth', 'fraymus-unsloth', 8000],
    ['cloudflared', 'fraymus-cloudflared', undefined],
  ])
  assert.equal(FRAYMUS_MEDIA_NETWORK, 'fraymus-media'); assert.equal(FRAYMUS_TRAIN_NETWORK, 'fraymus-train')
  assert.equal(FRAYMUS_MEDIA_CONTAINERS.length + FRAYMUS_TRAIN_CONTAINERS.length, 5)
  const ports = FRAYMUS_SUITE_APPS.filter((a) => a.port).map((a) => a.port)
  assert.equal(new Set(ports).size, ports.length)
  for (const p of [8085, 8090, 8100, 8200, 8310, 11434, 11435, 18188, 8891]) assert.ok(!ports.includes(p))
})
