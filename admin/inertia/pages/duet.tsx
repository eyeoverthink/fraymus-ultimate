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
}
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
}
type Watcher = { name: string; label: string; enabled: boolean; lastRun: string | null }

const SETTINGS: Array<[string, string, 'bool' | 'text']> = [
  ['duet.enabled', 'Duet on (watchers; background jobs always run)', 'bool'],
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

export default function Duet() {
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [cards, setCards] = useState<Record<string, Card>>({})
  const [jobs, setJobs] = useState<Job[]>([])
  const [watchers, setWatchers] = useState<Watcher[]>([])
  const [settings, setSettings] = useState<Record<string, any>>({})
  const [text, setText] = useState('')
  const [asTask, setAsTask] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const rec = useRef<MediaRecorder | null>(null)
  const bottom = useRef<HTMLDivElement>(null)
  const lastId = useRef<string | null>(null)

  const load = useCallback(async () => {
    const r = await fetch('/api/duet/messages')
    if (!r.ok) return
    const j = await r.json()
    setMsgs(j.messages)
    setCards(j.approvals)
    setJobs(j.jobs)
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

  const send = async (t = text) => {
    if (!t.trim()) return
    setBusy(true)
    await fetch('/api/duet/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: t, task: asTask }),
    })
    setText('')
    setBusy(false)
    load()
  }

  const decide = async (c: Card, decision: 'approve' | 'deny') => {
    const r = await fetch(`/api/duet/approvals/${c.id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision, nonce: c.nonce }),
    })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) setNote(j.message ?? 'Could not record the decision')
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
        <section className="flex min-h-[70vh] flex-col rounded border border-desert-green bg-surface-primary text-text-primary">
          <header className="border-b border-desert-green p-3">
            <h2 className="text-xl font-bold text-desert-green">Duet</h2>
            <p className="text-sm text-text-secondary">
              NOMAD writes here first when something needs you, runs jobs in the background, and
              asks before anything high-stakes.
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
                      'inline-block whitespace-pre-wrap rounded px-3 py-2 text-left ' +
                      (m.role === 'user'
                        ? 'bg-desert-green text-white'
                        : m.kind === 'alert'
                          ? 'border border-amber-500 bg-amber-50 text-gray-900'
                          : m.kind === 'approval'
                            ? 'border border-red-500 bg-red-50 text-gray-900'
                            : m.kind === 'progress' || m.kind === 'job'
                              ? 'bg-surface-secondary text-sm text-text-primary'
                              : 'border border-desert-green-light bg-surface-elevated text-text-primary')
                    }
                  >
                    {m.watcher && (
                      <div className="text-xs uppercase text-amber-700">{m.watcher}</div>
                    )}
                    {m.text}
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
            {note && <p className="mb-1 text-xs text-text-secondary">{note}</p>}
            <div className="flex gap-2">
              <textarea
                className="flex-1 rounded border p-2"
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
                <b>{j.status}</b> · {j.prompt.slice(0, 50)} · step {j.steps}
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
