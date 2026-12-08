/**
 * Fraymus Ultimate (stage 5, Duet): watchers. Each one takes a snapshot (a flat key -> value map). If it equals the
 * last snapshot, nothing happens: no model call, no post. A changed snapshot is described as a short diff and the
 * local model decides whether it is worth interrupting the user; rate limit and quiet hours apply on top.
 * The first run only records a baseline.
 */
import { createHash } from 'node:crypto'

export type Snapshot = Record<string, string>
export const WATCHER_NAMES = ['kb', 'ollama', 'containers', 'searxng', 'mcp', 'mqtt'] as const
export type WatcherName = (typeof WATCHER_NAMES)[number]

export const WATCHER_LABELS: Record<WatcherName, string> = {
  kb: 'Knowledge base: new or removed files',
  ollama: 'Ollama models and the GPU lock',
  containers: 'NOMAD container health',
  searxng: 'Saved web searches (online only)',
  mcp: 'Read-only MCP tools',
  mqtt: 'MQTT topics under nomad/',
}

export const short = (s: string, n = 120) => (s.length > n ? `${s.slice(0, n)}…` : s)
export const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16)

/** Pure: what changed between two snapshots, one line per key. Empty when nothing did. */
export function diffSnapshots(prev: Snapshot, next: Snapshot, max = 20): string[] {
  const lines: string[] = []
  for (const k of Object.keys(next)) {
    if (!(k in prev)) lines.push(`+ ${k}: ${short(next[k])}`)
    else if (prev[k] !== next[k]) lines.push(`~ ${k}: ${short(prev[k], 60)} → ${short(next[k])}`)
  }
  for (const k of Object.keys(prev))
    if (!(k in next)) lines.push(`- ${k} (was ${short(prev[k], 60)})`)
  return lines.length > max ? [...lines.slice(0, max), `… and ${lines.length - max} more`] : lines
}

/** Pure: "22:00-07:00" style quiet hours; true when `at` falls inside. Empty or malformed = never quiet. */
export function inQuietHours(spec: string | null | undefined, at: Date): boolean {
  const m = /^\s*([01]\d|2[0-3]):([0-5]\d)\s*-\s*([01]\d|2[0-3]):([0-5]\d)\s*$/.exec(spec ?? '')
  if (!m) return false
  const start = Number(m[1]) * 60 + Number(m[2])
  const end = Number(m[3]) * 60 + Number(m[4])
  const now = at.getHours() * 60 + at.getMinutes()
  if (start === end) return false
  return start < end ? now >= start && now < end : now >= start || now < end
}

/** Pure: may another watcher post now? `posts` are ISO times of earlier watcher posts. */
export function underRateLimit(posts: string[], maxPerHour: number, now: number): boolean {
  const recent = posts.filter((t) => now - Date.parse(t) < 3_600_000)
  return recent.length < Math.max(1, maxPerHour)
}

/** Pure: the model's verdict, from a reply that should be JSON {"notify": bool, "message": "..."}. */
export function parseVerdict(reply: string): { notify: boolean; message: string } | null {
  const m = /\{[\s\S]*\}/.exec(reply.replace(/<think>[\s\S]*?<\/think>/g, ''))
  if (!m) return null
  try {
    const j = JSON.parse(m[0])
    if (typeof j.notify !== 'boolean') return null
    return {
      notify: j.notify,
      message: typeof j.message === 'string' ? j.message.trim().slice(0, 600) : '',
    }
  } catch {
    return null
  }
}

export function verdictPrompt(watcher: WatcherName, lines: string[]): string {
  return [
    `You are Duet, the background assistant on the user's own offline computer (Project NOMAD).`,
    `The "${WATCHER_LABELS[watcher]}" monitor saw this change since its last check:`,
    ...lines,
    '',
    'Decide whether the user would want to be interrupted for this. Routine churn (a model loading, a timestamp) is not worth it;',
    'failures, unhealthy containers, new files, new devices or messages, and anything that needs action are.',
    'Reply with JSON only: {"notify": true or false, "message": "one or two plain sentences to the user, saying what changed and what to do"}',
  ].join('\n')
}

// ---- snapshot sources (deps injected so tests run without Docker, Ollama or files)

export type WatchDeps = {
  listKb?: () => Promise<Array<{ name: string; size: number }>>
  ollamaTags?: () => Promise<string[]>
  gpuLock?: () => Promise<{ held: boolean; stale: boolean; holder: string | null }>
  containers?: () => Promise<Array<{ name: string; state: string; health: string }>>
  online?: () => Promise<boolean>
  search?: (q: string) => Promise<string[]>
  savedQueries?: string[]
  mcpReadOnlyCalls?: () => Promise<Array<{ key: string; text: string }>>
  mqttMessages?: () => Promise<{
    available: boolean
    messages: Array<{ topic: string; payload: string }>
  } | null>
}

/** null = the watcher cannot look right now (keep the old snapshot, say nothing). */
export async function takeSnapshot(
  name: WatcherName,
  deps: WatchDeps,
  prev: Snapshot = {}
): Promise<Snapshot | null> {
  switch (name) {
    case 'kb': {
      if (!deps.listKb) return null
      const files = await deps.listKb()
      return Object.fromEntries(files.map((f) => [`file ${f.name}`, `${f.size} bytes`]))
    }
    case 'ollama': {
      const snap: Snapshot = {}
      try {
        const tags = deps.ollamaTags ? await deps.ollamaTags() : []
        for (const t of tags) snap[`model ${t}`] = 'installed'
        snap['ollama'] = 'reachable'
      } catch {
        snap['ollama'] = 'NOT reachable'
      }
      if (deps.gpuLock) {
        const l = await deps.gpuLock()
        // holders come and go every chat; only a lock left behind is news
        snap['gpu lock'] = l.stale ? `STALE, left by ${l.holder ?? 'unknown'}` : 'ok'
      }
      return snap
    }
    case 'containers': {
      if (!deps.containers) return null
      const list = await deps.containers()
      return Object.fromEntries(
        list.map((c) => [`container ${c.name}`, c.health ? `${c.state} (${c.health})` : c.state])
      )
    }
    case 'searxng': {
      if (!deps.search || !deps.savedQueries?.length) return null
      if (deps.online && !(await deps.online())) return null
      const snap: Snapshot = {}
      for (const q of deps.savedQueries.slice(0, 5)) {
        const urls = await deps.search(q).catch(() => null)
        if (!urls) return null
        urls.slice(0, 5).forEach((u, i) => (snap[`"${short(q, 40)}" #${i + 1}`] = u))
      }
      return snap
    }
    case 'mcp': {
      if (!deps.mcpReadOnlyCalls) return null
      const res = await deps.mcpReadOnlyCalls()
      return Object.fromEntries(res.map((r) => [r.key, short(r.text.replace(/\s+/g, ' '), 200)]))
    }
    case 'mqtt': {
      if (!deps.mqttMessages) return null
      const r = await deps.mqttMessages()
      if (!r) return null
      if (!r.available) return { broker: 'not reachable' }
      // retained view: last payload per topic, so a quiet minute is not "everything removed"
      const snap: Snapshot = { ...prev, broker: 'reachable' }
      for (const m of r.messages) snap[`topic ${m.topic}`] = m.payload
      return snap
    }
  }
}
