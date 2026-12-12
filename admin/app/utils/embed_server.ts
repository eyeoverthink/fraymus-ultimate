/**
 * Fraymus Ultimate: which server makes the search model's vectors (embeddings).
 *
 * Why: with a remote AI server shared with other programs, every NOMAD search sent its embedding there. Measured on
 * such a server (one model loaded at a time, one request at a time): the embedding queued behind the other
 * program's replies, and loading the embedder pushed that program's 9 GB chat model off the graphics card, so the
 * next chat - NOMAD's or theirs - reloaded it. NOMAD's own AI container usually still has the same search model; on
 * the CPU it embeds a search question in 12-16 ms, gives the same vector (cosine 1.000000) and never touches the
 * card. Pure.
 */
export type EmbedServerMode = 'auto' | 'chat' | 'own'

export type EmbedServerFacts = {
  mode: EmbedServerMode
  /** The chat server, when it is a remote one (`ai.remoteOllamaUrl`); null when chat uses NOMAD's own container. */
  remoteUrl: string | null
  /** NOMAD's own AI container as reachable from here, or null when it is not running. */
  ownUrl: string | null
  /** Whether the own container has the search model. */
  ownHasModel: boolean
  /** Whether both servers give the same vector for a fixed sentence: true, false, or null when not checked. */
  sameOutput: boolean | null
}

export type EmbedServer = {
  where: 'chat' | 'own'
  url: string | null
  cpu: boolean
  reason: string
}

export function chooseEmbedServer(f: EmbedServerFacts): EmbedServer {
  const chat = (reason: string): EmbedServer => ({ where: 'chat', url: null, cpu: false, reason })
  if (!f.remoteUrl) return chat('chat already uses NOMAD’s own AI container')
  if (f.mode === 'chat') return chat('set to use the chat server')
  if (!f.ownUrl) return chat('NOMAD’s own AI container is not running')
  if (!f.ownHasModel) return chat('NOMAD’s own AI container does not have the search model')
  const own: EmbedServer = { where: 'own', url: f.ownUrl, cpu: true, reason: '' }
  if (f.mode === 'own') {
    if (f.sameOutput === false) {
      return {
        ...own,
        reason: 'set to NOMAD’s own container, although its vectors differ from the chat server’s',
      }
    }
    return { ...own, reason: 'set to NOMAD’s own container' }
  }
  // auto: only when the knowledge base cannot tell the difference
  if (f.sameOutput !== true) {
    return chat(
      f.sameOutput === false
        ? 'the two servers give different vectors for the same sentence'
        : 'could not check that both servers give the same vectors'
    )
  }
  return {
    ...own,
    reason: 'same vectors as the chat server; kept off the shared server and its graphics card',
  }
}
