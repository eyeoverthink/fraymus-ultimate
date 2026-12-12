/**
 * Fraymus Ultimate: which server makes the search model's vectors. Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { chooseEmbedServer } from '../../app/utils/embed_server.js'

const shared = {
  mode: 'auto' as const,
  remoteUrl: 'http://192.0.2.10:11434',
  ownUrl: 'http://host.docker.internal:11435',
  ownHasModel: true,
  sameOutput: true as boolean | null,
}

test('live case: a shared remote server and an own container with the same model -> own container, on the CPU', () => {
  const s = chooseEmbedServer(shared)
  assert.equal(s.where, 'own')
  assert.equal(s.url, 'http://host.docker.internal:11435')
  assert.equal(s.cpu, true)
})

test('auto never changes the vectors: different, unchecked or missing -> the chat server, as before', () => {
  assert.equal(chooseEmbedServer({ ...shared, sameOutput: false }).where, 'chat')
  assert.equal(chooseEmbedServer({ ...shared, sameOutput: null }).where, 'chat')
  assert.equal(chooseEmbedServer({ ...shared, ownHasModel: false }).where, 'chat')
  assert.equal(chooseEmbedServer({ ...shared, ownUrl: null }).where, 'chat')
  assert.match(chooseEmbedServer({ ...shared, sameOutput: false }).reason, /different vectors/)
})

test('no remote server or "chat" chosen -> stock behaviour; "own" is honoured and says when vectors differ', () => {
  assert.equal(chooseEmbedServer({ ...shared, remoteUrl: null }).where, 'chat')
  assert.equal(chooseEmbedServer({ ...shared, mode: 'chat' }).where, 'chat')
  const forced = chooseEmbedServer({ ...shared, mode: 'own', sameOutput: false })
  assert.equal(forced.where, 'own')
  assert.match(forced.reason, /differ/)
  assert.equal(chooseEmbedServer({ ...shared, mode: 'own', ownUrl: null }).where, 'chat')
})
