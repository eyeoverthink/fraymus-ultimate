import { useCallback, useEffect, useRef, useState } from 'react'
import AppLayout from '~/layouts/AppLayout'
import { canRecord, speak, transcribe } from '~/lib/voice'

/**
 * Fraymus Ultimate (stage 5): Duet — one ongoing thread that NOMAD writes into first. Watchers post when something
 * needs attention, background jobs post progress, and high-stakes tool calls wait here for Approve / Deny.
 */
type Msg = {
  id: string
  ts: string
  role: 'duet' | 'user'
  kind: string
  text: string
  approvalId?: string
  jobId?: string
  watcher?: string
  artifact?: { kind: 'image' | 'audio' | 'video'; url: string; alt?: string }
}
type Agent = { id: string; label: string; scope: string; gatewayModel?: string }
type Catalog = { model: string; tools: string[]; skills: { name: string; description: string }[] }
type Card = {
  id: string
  tool: string
  risk: string
  status: string
  expiresAt: string
  decidedBy?: string
  receipt?: string
  nonce?: string
}
type Job = {
  id: string
  kind: string
  prompt: string
  status: string
  steps: number
  resumes?: number
  policy?: { profile: string; mode: string; gatewayModel?: string }
}
type Watcher = { name: string; label: string; enabled: boolean; lastRun: string | null }

const SETTINGS: Array<[string, string, 'bool' | 'text']> = [
  ['duet.enabled', 'Duet on', 'bool'],
  ['duet.allowWeb', 'Use web search when online', 'bool'],
  ['duet.model', 'Model (empty = qwen3:14b / last chat model)', 'text'],
  ['duet.intervalMin', 'Check every (minutes, default 5)', 'text'],
  ['duet.quietHours', 'Quiet hours, e.g. 22:00-07:00', 'text'],
  ['duet.maxPostsPerHour', 'Max watcher posts per hour (default 6)', 'text'],
  ['duet.approvalTimeoutS', 'Approvals expire after (seconds, default 600)', 'text'],
  ['duet.savedQueries', 'Saved searches (one per line)', 'text'],
  ['duet.ntfyTopic', 'Phone notifications: ntfy topic (opt-in service)', 'text'],
]

async function setSetting(key: string, value: unknown) {
  await fetch('/api/system/settings', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, value }),
  })
}

const OPERATOR_TOKEN_KEY = 'fraymus:operatorToken'
let backgroundAuthPrompted = false

function operatorHeaders(): Record<string, string> {
  const token = sessionStorage.getItem(OPERATOR_TOKEN_KEY)
  return token ? { 'x-fraymus-admin-token': token } : {}
}

async function duetFetch(input: string, init: RequestInit = {}, promptOnAuth = false) {
  const headers = { ...(init.headers as Record<string, string> | undefined), ...operatorHeaders() }
  let response = await fetch(input, { ...init, headers })
  if (response.status === 503) return response
  if (response.status !== 401) return response
  sessionStorage.removeItem(OPERATOR_TOKEN_KEY)
  if (!promptOnAuth && backgroundAuthPrompted) return response
  if (!promptOnAuth) backgroundAuthPrompted = true
  const token = window.prompt(
    'Operator token (FRAYMUS_MIRROR_ADMIN_TOKEN) required while host creation is on:'
  )
  if (!token) return response
  sessionStorage.setItem(OPERATOR_TOKEN_KEY, token)
  backgroundAuthPrompted = false
  return fetch(input, { ...init, headers: { ...headers, 'x-fraymus-admin-token': token } })
}

export default function Duet() {
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [cards, setCards] = useState<Record<string, Card>>({})
  const [jobs, setJobs] = useState<Job[]>([])
  const [watchers, setWatchers] = useState<Watcher[]>([])
  const [settings, setSettings] = useState<Record<string, any>>({})
  const [text, setText] = useState('')
  const [asTask, setAsTask] = useState(false)
  const [agents, setAgents] = useState<Agent[]>([])
  const [profile, setProfile] = useState('duet')
  const [mode, setMode] = useState('supervised')
  const [gateway, setGateway] = useState('')
  const [showTools, setShowTools] = useState(false)
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const selected = agents.find((agent) => agent.id === profile)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const rec = useRef<MediaRecorder | null>(null)
  const bottom = useRef<HTMLDivElement>(null)
  const lastId = useRef<string | null>(null)

  const load = useCallback(async () => {
    const r = await duetFetch('/api/duet/messages')
    if (!r.ok) {
      const body = await r.json().catch(() => ({}))
      setNote(body.error || body.message || 'Could not load Duet')
      return
    }
    const j = await r.json()
    setMsgs(j.messages)
    setCards(j.approvals)
    setJobs(j.jobs)
    setAgents(j.agents ?? [])
    const last = j.messages[j.messages.length - 1]
    if (last && last.id !== lastId.current) {
      lastId.current = last.id
      fetch('/api/duet/read', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: last.id }),
      })
      setTimeout(() => bottom.current?.scrollIntoView({ behavior: 'smooth' }), 50)
    }
  }, [])

  const loadSettings = useCallback(async () => {
    const w = await fetch('/api/duet/watchers')
      .then((r) => r.json())
      .catch(() => [])
    setWatchers(w)
    const out: Record<string, any> = {}
    for (const [k] of SETTINGS) {
      const r = await fetch(`/api/system/settings?key=${encodeURIComponent(k)}`)
        .then((x) => x.json())
        .catch(() => null)
      out[k] = r?.value ?? ''
    }
    setSettings(out)
  }, [])

  useEffect(() => {
    load()
    loadSettings()
    const t = setInterval(load, 3000)
    return () => clearInterval(t)
  }, [load, loadSettings])

  useEffect(() => {
    setCatalog(null)
    if (!showTools) return
    const abort = new AbortController()
    const query = new URLSearchParams({ profile, mode, gateway: gateway ? '1' : '0' })
    fetch(`/api/duet/capabilities?${query}`, { signal: abort.signal })
      .then((r) => {
        if (!r.ok) throw new Error('Cannot load tools')
        return r.json()
      })
      .then((data) => {
        if (!abort.signal.aborted) setCatalog(data)
      })
      .catch(() => {
        if (abort.signal.aborted) return
        setShowTools(false)
        setNote('Could not load tools. Try again.')
      })
    return () => abort.abort()
  }, [profile, mode, gateway, showTools])

  const send = async (t = text) => {
    if (!t.trim() || busy) return
    setBusy(true)
    setNote('')
    try {
      const r = await duetFetch(
        '/api/duet/messages',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: t,
            task: asTask,
            profile,
            mode,
            gatewayModel: gateway || undefined,
          }),
        },
        true
      )
      if (!r.ok) {
        const body = await r.json().catch(() => ({}))
        throw new Error(body.error || body.message || 'Could not queue job')
      }
      setText('')
      setGateway('')
      await load()
    } catch (e) {
      setNote((e as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const decide = async (c: Card, decision: 'approve' | 'deny') => {
    const r = await duetFetch(
      `/api/duet/approvals/${c.id}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, nonce: c.nonce }),
      },
      true
    )
    const j = await r.json().catch(() => ({}))
    if (!r.ok) setNote(j.error || j.message || 'Could not record the decision')
    load()
  }

  const mic = async () => {
    if (rec.current) {
      rec.current.stop()
      return
    }
    if (!canRecord()) {
      setNote('Recording needs https or localhost.')
      return
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    const r = new MediaRecorder(stream)
    const chunks: Blob[] = []
    r.ondataavailable = (e) => chunks.push(e.data)
    r.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop())
      rec.current = null
      try {
        const said = await transcribe(new Blob(chunks, { type: r.mimeType }))
        setText((x) => (x ? `${x} ${said}` : said))
      } catch (e) {
        setNote((e as Error).message)
      }
    }
    rec.current = r
    r.start()
    setNote('Recording… press the mic again to stop.')
  }

  const toggleWatcher = async (w: Watcher) => {
    await setSetting(`duet.watch.${w.name}`, !w.enabled)
    loadSettings()
  }

  const checkNow = async (name: string) => {
    const r = await fetch(`/api/duet/watchers/run?name=${name}`, { method: 'POST' }).then((x) =>
      x.json()
    )
    setNote(`${name}: ${r.outcome} (${r.ms} ms)`)
    load()
    loadSettings()
  }

  return (
    <AppLayout compact>
      <div className="mx-auto grid max-w-6xl gap-4 p-4 md:grid-cols-[1fr_300px]">
        <section className="flex min-h-[70vh] min-w-0 flex-col rounded border border-desert-green bg-white/60">
          <header className="border-b border-desert-green p-3">
            <h2 className="text-xl font-bold text-desert-green">Duet</h2>
            <p className="text-sm text-text-secondary">
              Fraymus Core writes here first when something needs you, runs jobs in the background,
              and asks before anything high-stakes.
            </p>
          </header>
          <div className="flex-1 space-y-2 overflow-y-auto p-3">
            {msgs.length === 0 && <p className="text-text-secondary">Nothing yet.</p>}
            {msgs.map((m) => {
              const c = m.approvalId && m.kind === 'approval' ? cards[m.approvalId] : undefined
              return (
                <div key={m.id} className={m.role === 'user' ? 'ml-12 text-right' : 'mr-12'}>
                  <div
                    className={
                      'inline-block max-w-full whitespace-pre-wrap rounded px-3 py-2 text-left [overflow-wrap:anywhere] ' +
                      (m.role === 'user'
                        ? 'bg-desert-green text-white'
                        : m.kind === 'alert'
                          ? 'border border-amber-500 bg-amber-50'
                          : m.kind === 'approval'
                            ? 'border border-red-500 bg-red-50'
                            : m.kind === 'progress' || m.kind === 'job'
                              ? 'bg-gray-100 text-sm'
                              : 'bg-white')
                    }
                  >
                    {m.watcher && (
                      <div className="text-xs uppercase text-amber-700">{m.watcher}</div>
                    )}
                    {m.text}
                    {m.artifact &&
                      /^\/api\/agent-media\/\d{8}-[a-f0-9]{16}\.(png|jpg|webp|wav|mp4)$/.test(
                        m.artifact.url
                      ) && (
                        <div className="mt-2">
                          {m.artifact.kind === 'video' ? (
                            <video
                              className="max-h-96 max-w-full rounded"
                              controls
                              playsInline
                              preload="metadata"
                              src={m.artifact.url}
                            />
                          ) : m.artifact.kind === 'audio' ? (
                            <audio
                              className="max-w-full"
                              controls
                              preload="none"
                              src={m.artifact.url}
                            />
                          ) : (
                            <img
                              className="max-h-80 rounded"
                              loading="lazy"
                              src={m.artifact.url}
                              alt={m.artifact.alt || 'Generated image'}
                            />
                          )}
                          <a className="text-xs underline" href={m.artifact.url} download>
                            Download {m.artifact.kind}
                          </a>
                        </div>
                      )}
                    {c && (
                      <div className="mt-2 flex items-center gap-2">
                        {c.status === 'pending' ? (
                          <>
                            <button
                              className="rounded bg-green-700 px-3 py-1 text-white"
                              onClick={() => decide(c, 'approve')}
                            >
                              Approve
                            </button>
                            <button
                              className="rounded bg-red-700 px-3 py-1 text-white"
                              onClick={() => decide(c, 'deny')}
                            >
                              Deny
                            </button>
                          </>
                        ) : (
                          <span className="text-xs font-semibold">
                            {c.status} {c.decidedBy ? `by ${c.decidedBy}` : ''}
                          </span>
                        )}
                      </div>
                    )}
                    {m.role === 'duet' && m.kind !== 'approval' && (
                      <button
                        className="ml-2 text-xs text-desert-green underline"
                        onClick={() => speak(m.text).catch((e) => setNote(e.message))}
                      >
                        speak
                      </button>
                    )}
                  </div>
                  <div className="text-[10px] text-text-secondary">
                    {new Date(m.ts).toLocaleString()}
                  </div>
                </div>
              )
            })}
            <div ref={bottom} />
          </div>
          <footer className="border-t border-desert-green p-3">
            <div className="mb-2 flex flex-wrap gap-2 text-sm">
              <label>
                Profile{' '}
                <select
                  className="rounded border p-1"
                  value={profile}
                  disabled={busy}
                  onChange={(e) => {
                    setProfile(e.target.value)
                    setGateway('')
                  }}
                >
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Permissions{' '}
                <select
                  className="rounded border p-1"
                  value={mode}
                  disabled={busy}
                  onChange={(e) => setMode(e.target.value)}
                >
                  <option value="plan">Plan · library and skills only</option>
                  <option value="supervised">Supervised · ask on risky actions</option>
                  <option value="ask">Ask before every tool</option>
                </select>
              </label>
            </div>
            <p className="mb-2 text-xs text-text-secondary">
              {mode === 'plan' ? 'Planning only' : selected?.scope} ·{' '}
              {gateway
                ? `Gateway: ${gateway} · no MCP · every tool needs approval`
                : 'Configured Duet model'}
            </p>
            {selected?.gatewayModel && (
              <label className="mb-2 block text-xs">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={!!gateway}
                  onChange={(e) => setGateway(e.target.checked ? selected.gatewayModel! : '')}
                />{' '}
                Send this prompt, tool schemas and approved results to {selected.gatewayModel} via
                the gateway for this job. Provider charges may apply.
              </label>
            )}
            <button
              type="button"
              className="mb-2 text-sm text-desert-green underline"
              aria-expanded={showTools}
              onClick={() => setShowTools(!showTools)}
            >
              {showTools ? 'Hide' : 'Show'} tools and skills
            </button>
            {showTools && (
              <div className="mb-3 max-h-56 overflow-auto rounded border bg-white p-3 text-xs">
                {!catalog ? (
                  'Loading…'
                ) : (
                  <>
                    <strong>
                      {catalog.model} · {catalog.tools.length} configured tools
                    </strong>
                    <p className="my-2 break-words">
                      {catalog.tools.join(' · ') || 'No tools enabled'}
                    </p>
                    <strong>{catalog.skills.length} skills · select to insert</strong>
                    {catalog.skills.map((s) => (
                      <button
                        className="block w-full border-t py-2 text-left hover:bg-gray-50"
                        key={s.name}
                        disabled={busy}
                        onClick={() => setText((t) => `@${s.name} ${t}`)}
                      >
                        <b className="text-desert-green">@{s.name}</b> {s.description}
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
            {note && (
              <p role="status" className="mb-1 text-xs text-text-secondary">
                {note}
              </p>
            )}
            <div className="flex gap-2">
              <textarea
                className="min-w-0 flex-1 rounded border p-2"
                disabled={busy}
                rows={2}
                value={text}
                placeholder="Reply, or describe a background job…"
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    send()
                  }
                }}
              />
              <button className="rounded border px-3" onClick={mic} title="Speak">
                🎤
              </button>
              <button
                className="rounded bg-desert-green px-4 text-white disabled:opacity-50"
                disabled={busy}
                onClick={() => send()}
              >
                Send
              </button>
            </div>
            <label className="mt-1 flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={asTask}
                onChange={(e) => setAsTask(e.target.checked)}
              />{' '}
              Run as a background job (posts progress)
            </label>
          </footer>
        </section>
        <aside className="space-y-4 text-sm">
          <div className="rounded border border-desert-green p-3">
            <h3 className="mb-2 font-bold">Jobs</h3>
            {jobs.length === 0 && <p className="text-text-secondary">None.</p>}
            {jobs.slice(0, 8).map((j) => (
              <div key={j.id} className="mb-1">
                <b>{j.status}</b> · {j.policy?.profile ?? 'duet'} / {j.policy?.mode ?? 'supervised'}
                {j.policy?.gatewayModel && ` · ${j.policy.gatewayModel}`} · {j.prompt.slice(0, 50)}{' '}
                · step {j.steps}
                {j.resumes ? ` · resumed ${j.resumes}×` : ''}
                {['queued', 'running', 'waiting_approval'].includes(j.status) && (
                  <button
                    className="ml-1 underline"
                    onClick={() =>
                      fetch(`/api/duet/jobs/${j.id}/cancel`, { method: 'POST' }).then(load)
                    }
                  >
                    cancel
                  </button>
                )}
              </div>
            ))}
          </div>
          <div className="rounded border border-desert-green p-3">
            <h3 className="mb-2 font-bold">Watchers</h3>
            {watchers.map((w) => (
              <div key={w.name} className="mb-1 flex items-center gap-2">
                <input type="checkbox" checked={w.enabled} onChange={() => toggleWatcher(w)} />
                <span className="flex-1">{w.label}</span>
                <button className="underline" onClick={() => checkNow(w.name)}>
                  check now
                </button>
              </div>
            ))}
          </div>
          <div className="rounded border border-desert-green p-3">
            <h3 className="mb-2 font-bold">Settings</h3>
            {SETTINGS.map(([k, label, type]) => (
              <label key={k} className="mb-2 block">
                {type === 'bool' ? (
                  <span className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={settings[k] === true}
                      onChange={async () => {
                        await setSetting(k, settings[k] !== true)
                        loadSettings()
                      }}
                    />
                    {label}
                  </span>
                ) : (
                  <>
                    <span className="block text-xs">{label}</span>
                    <input
                      className="w-full rounded border p-1"
                      defaultValue={settings[k] ?? ''}
                      key={`${k}:${settings[k]}`}
                      onBlur={(e) =>
                        e.target.value !== (settings[k] ?? '') &&
                        setSetting(k, e.target.value).then(loadSettings)
                      }
                    />
                  </>
                )}
              </label>
            ))}
            {'Notification' in window && Notification.permission === 'default' && (
              <button className="underline" onClick={() => Notification.requestPermission()}>
                Allow browser notifications
              </button>
            )}
          </div>
        </aside>
      </div>
    </AppLayout>
  )
}
