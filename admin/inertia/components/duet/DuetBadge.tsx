import { useEffect, useRef, useState } from 'react'
import { Link } from '@inertiajs/react'

/**
 * Fraymus Ultimate (stage 5): unread count for the Duet thread, top-right on every page. When the count rises and the
 * browser allows notifications, shows one (only while a NOMAD tab is open; phones use the opt-in ntfy instead).
 */
export default function DuetBadge() {
  const [s, setS] = useState<{
    enabled: boolean
    unread: number
    pendingApprovals: number
    last?: { text: string } | null
  } | null>(null)
  const prev = useRef<number | null>(null)
  useEffect(() => {
    let stop = false
    const poll = async () => {
      try {
        const r = await fetch('/api/duet/summary')
        if (!r.ok) return
        const j = await r.json()
        if (stop) return
        setS(j)
        if (
          prev.current !== null &&
          j.unread > prev.current &&
          window.location.pathname !== '/duet' &&
          'Notification' in window &&
          Notification.permission === 'granted'
        ) {
          new Notification('Fraymus Duet', { body: j.last?.text ?? 'New message', tag: 'nomad-duet' })
        }
        prev.current = j.unread
      } catch {
        /* offline admin: try again next time */
      }
    }
    poll()
    const t = setInterval(poll, 15_000)
    return () => {
      stop = true
      clearInterval(t)
    }
  }, [])
  if (!s || (!s.enabled && s.unread === 0)) return null
  const n = s.unread + s.pendingApprovals
  return (
    <Link
      href="/duet"
      className="absolute right-4 top-4 flex items-center gap-2 rounded-full border border-desert-green px-3 py-1 text-sm text-desert-green bg-desert"
      title="Duet: messages Fraymus Core started"
    >
      Duet
      {n > 0 && (
        <span className="rounded-full bg-red-600 px-2 text-xs font-bold text-white">{n}</span>
      )}
    </Link>
  )
}
