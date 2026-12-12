/**
 * Fraymus Ultimate (stage 5, Duet): optional phone notification through a self-hosted ntfy (opt-in container on the
 * Docker network, published on loopback only). Off unless NTFY_URL is set and a topic is chosen in Duet settings.
 */
export async function pushNotification(
  text: string,
  opts: { url?: string; topic?: string | null; fetchImpl?: typeof fetch; title?: string }
): Promise<'sent' | 'off' | 'failed'> {
  const topic = (opts.topic ?? '').trim()
  if (!opts.url || !topic || !/^[A-Za-z0-9_-]{1,64}$/.test(topic)) return 'off'
  try {
    const r = await (opts.fetchImpl ?? fetch)(`${opts.url.replace(/\/+$/, '')}/${topic}`, {
      method: 'POST',
      headers: { Title: opts.title ?? 'NOMAD Duet', Tags: 'robot' },
      body: text.slice(0, 1000),
      signal: AbortSignal.timeout(5000),
    })
    return r.ok ? 'sent' : 'failed'
  } catch {
    return 'failed'
  }
}
