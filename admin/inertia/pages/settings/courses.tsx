// Fraymus Ultimate: Courses — add a course's outline without its videos, search every lesson, download a lesson or a whole topic, with its size shown first.
import { Head } from '@inertiajs/react'
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import SettingsLayout from '~/layouts/SettingsLayout'
import StyledButton from '~/components/StyledButton'
import StyledSectionHeader from '~/components/StyledSectionHeader'
import Input from '~/components/inputs/Input'
import Alert from '~/components/Alert'
import { useNotifications } from '~/context/NotificationContext'

type Installed = { id: string; name: string; description: string }
type Channel = {
  id: string
  name: string
  language: string | null
  sizeGB: number
  resources: number
  description: string
}
type LessonHit = { id: string; title: string; path: string[] }
type Lesson = {
  id: string
  title: string
  path: string[]
  description: string
  items: { kind: string; title: string; description: string; onDevice: boolean }[]
  onDevice: number
  children: ({ id: string; title: string } & Size)[]
  size: Size & { freeBytes: number | null; fits: boolean; label: string }
}
type Size = {
  resources: number
  toDownload: number
  bytes: number
  files: number
  kinds: Record<string, number>
}

function formatBytes(n: number): string {
  if (n < 1e6) return `${Math.max(0, Math.round(n / 1e3))} KB`
  if (n < 1e9) return `${(n / 1e6).toFixed(n < 1e8 ? 1 : 0)} MB`
  return `${(n / 1e9).toFixed(1)} GB`
}
const KIND_NAMES: Record<string, [string, string]> = {
  video: ['video', 'videos'],
  exercise: ['exercise', 'exercises'],
  document: ['document', 'documents'],
  html5: ['interactive', 'interactives'],
  audio: ['audio clip', 'audio clips'],
  slideshow: ['slideshow', 'slideshows'],
}
function describeKinds(kinds: Record<string, number>): string {
  return Object.entries(kinds)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${n} ${(KIND_NAMES[k] || [k, k + 's'])[n === 1 ? 0 : 1]}`)
    .join(', ')
}
function sizeNote(s: Size): string {
  if (s.resources === 0) return 'nothing to download'
  if (s.toDownload === 0) return 'on this machine'
  const what = describeKinds(s.kinds)
  return s.toDownload === s.resources
    ? `${what} · ${formatBytes(s.bytes)}`
    : `${what} · ${s.resources - s.toDownload} already here · ${formatBytes(s.bytes)} to download`
}
type Job = {
  id: string
  kind: 'outline' | 'lesson'
  title: string
  status: 'running' | 'done' | 'failed'
  startedAt: number
  finishedAt?: number
  tail: string
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/courses${path}`, {
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    ...init,
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body?.message || `HTTP ${res.status}`)
  return body as T
}

export default function Courses() {
  const queryClient = useQueryClient()
  const { addNotification } = useNotifications()
  const [catalogQuery, setCatalogQuery] = useState('')
  const [channels, setChannels] = useState<Channel[] | null>(null)
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const [catalogLoading, setCatalogLoading] = useState(false)
  const [lessonQuery, setLessonQuery] = useState('')
  const [hits, setHits] = useState<LessonHit[] | null>(null)
  const [lesson, setLesson] = useState<Lesson | null>(null)

  const installed = useQuery({
    queryKey: ['courses-installed'],
    queryFn: () => call<{ courses: Installed[] }>('/installed'),
  })
  const jobs = useQuery({
    queryKey: ['courses-jobs'],
    queryFn: () => call<{ jobs: Job[] }>('/jobs'),
    refetchInterval: (q) =>
      (q.state.data?.jobs || []).some((j) => j.status === 'running') ? 3000 : false,
  })

  async function findCourses() {
    setCatalogLoading(true)
    setCatalogError(null)
    try {
      setChannels(
        (await call<{ channels: Channel[] }>(`/catalog?q=${encodeURIComponent(catalogQuery)}`))
          .channels
      )
    } catch (e) {
      setCatalogError(e instanceof Error ? e.message : String(e))
    } finally {
      setCatalogLoading(false)
    }
  }

  async function addOutline(c: Channel) {
    try {
      await call('/outline', {
        method: 'POST',
        body: JSON.stringify({ channelId: c.id, title: c.name }),
      })
      addNotification({
        message: `Adding the outline of ${c.name}. Its lessons can be searched once it finishes.`,
        type: 'success',
      })
      queryClient.invalidateQueries({ queryKey: ['courses-jobs'] })
    } catch (e) {
      addNotification({ message: e instanceof Error ? e.message : String(e), type: 'error' })
    }
  }

  async function findLessons() {
    try {
      setHits(
        (await call<{ lessons: LessonHit[] }>(`/search?q=${encodeURIComponent(lessonQuery)}`))
          .lessons
      )
    } catch (e) {
      addNotification({ message: e instanceof Error ? e.message : String(e), type: 'error' })
    }
  }

  async function openLesson(id: string) {
    try {
      setLesson(await call<Lesson>(`/lessons/${id}`))
    } catch (e) {
      addNotification({ message: e instanceof Error ? e.message : String(e), type: 'error' })
    }
  }

  async function downloadLesson(l: Lesson) {
    if (
      l.size.bytes > 1e9 &&
      !window.confirm(
        `Download "${l.title}"? It is ${l.size.label} (${describeKinds(l.size.kinds)}).`
      )
    )
      return
    try {
      await call(`/lessons/${l.id}/download`, { method: 'POST' })
      addNotification({
        message: `Downloading "${l.title}". Learners see it in the Education Platform when it finishes.`,
        type: 'success',
      })
      queryClient.invalidateQueries({ queryKey: ['courses-jobs'] })
    } catch (e) {
      addNotification({ message: e instanceof Error ? e.message : String(e), type: 'error' })
    }
  }

  return (
    <SettingsLayout>
      <Head title="Courses" />
      <div className="xl:pl-72 w-full">
        <main className="px-12 py-6">
          <h1 className="text-4xl font-semibold mb-2">Courses</h1>
          <p className="text-text-secondary mb-6">
            Add a course's outline without its videos, so every lesson can be searched and read, and
            download only the lessons you want learners to use. Khan Academy's English course, for
            example, is 67.8 GB with every video and about 120 MB as an outline.
          </p>

          <StyledSectionHeader title="On this machine" className="mb-3" />
          {installed.error ? (
            <Alert
              type="warning"
              variant="bordered"
              title="Education Platform"
              message={(installed.error as Error).message}
            />
          ) : (
            <ul className="mb-6 space-y-1">
              {(installed.data?.courses || []).map((c) => (
                <li key={c.id} className="text-sm">
                  <span className="font-semibold">{c.name}</span>
                </li>
              ))}
              {installed.data && installed.data.courses.length === 0 && (
                <li className="text-sm text-text-secondary">No courses yet.</li>
              )}
            </ul>
          )}

          {(jobs.data?.jobs || []).length > 0 && (
            <>
              <StyledSectionHeader title="Imports" className="mb-3" />
              <ul className="mb-6 space-y-1">
                {jobs.data!.jobs.map((j) => (
                  <li key={j.id} className="text-sm">
                    {j.kind === 'outline' ? 'Outline' : 'Lesson'}:{' '}
                    <span className="font-semibold">{j.title}</span> — {j.status}
                    {j.finishedAt ? ` in ${Math.round((j.finishedAt - j.startedAt) / 1000)} s` : ''}
                  </li>
                ))}
              </ul>
            </>
          )}

          <StyledSectionHeader title="Add a course outline" className="mb-3" />
          <div className="flex items-end gap-3 mb-3">
            <div className="flex-1">
              <Input
                name="catalogQuery"
                label="Search the free course catalogue (needs the internet)"
                placeholder="khan academy"
                value={catalogQuery}
                onChange={(e) => setCatalogQuery(e.target.value)}
              />
            </div>
            <StyledButton
              variant="primary"
              onClick={findCourses}
              loading={catalogLoading}
              disabled={catalogLoading}
            >
              Search
            </StyledButton>
          </div>
          {catalogError && <p className="text-sm text-red-600 mb-3">{catalogError}</p>}
          {channels && (
            <ul className="mb-8 space-y-2">
              {channels.slice(0, 30).map((c) => (
                <li key={c.id} className="text-sm flex flex-wrap items-center gap-3">
                  <span className="font-semibold">{c.name}</span>
                  <span className="text-text-secondary">
                    {c.language || '—'} · {c.resources.toLocaleString()} resources · {c.sizeGB} GB
                    with everything
                  </span>
                  <StyledButton variant="secondary" onClick={() => addOutline(c)}>
                    Add outline only
                  </StyledButton>
                </li>
              ))}
              {channels.length === 0 && (
                <li className="text-sm text-text-secondary">Nothing found.</li>
              )}
            </ul>
          )}

          <StyledSectionHeader title="Find a lesson" className="mb-3" />
          <div className="flex items-end gap-3 mb-3">
            <div className="flex-1">
              <Input
                name="lessonQuery"
                label="Search every lesson on this machine"
                placeholder="photosynthesis"
                value={lessonQuery}
                onChange={(e) => setLessonQuery(e.target.value)}
              />
            </div>
            <StyledButton
              variant="primary"
              onClick={findLessons}
              disabled={lessonQuery.trim().length < 2}
            >
              Search
            </StyledButton>
          </div>
          {hits && (
            <ul className="mb-6 space-y-1">
              {hits.map((h) => (
                <li key={h.id} className="text-sm">
                  <button className="underline" onClick={() => openLesson(h.id)}>
                    {h.title}
                  </button>{' '}
                  <span className="text-text-secondary">{h.path.slice(1).join(' › ')}</span>
                </li>
              ))}
              {hits.length === 0 && (
                <li className="text-sm text-text-secondary">No lessons found.</li>
              )}
            </ul>
          )}

          {lesson && (
            <div className="bg-surface-primary rounded-lg border-2 border-border-subtle p-6 mb-8">
              <p className="text-sm text-text-secondary">{lesson.path.slice(1).join(' › ')}</p>
              <h2 className="text-2xl font-semibold mb-2">{lesson.title}</h2>
              {lesson.description && <p className="mb-3">{lesson.description}</p>}
              <ul className="mb-4 space-y-2">
                {lesson.items.map((i, k) => (
                  <li key={k} className="text-sm">
                    <span className="font-semibold">{i.title}</span>{' '}
                    <span className="text-text-secondary">
                      ({i.kind}
                      {i.onDevice ? ', on this machine' : ''})
                    </span>
                    {i.description && <div className="text-text-secondary">{i.description}</div>}
                  </li>
                ))}
                {lesson.children.map((c) => (
                  <li key={c.id} className="text-sm">
                    <button className="underline" onClick={() => openLesson(c.id)}>
                      {c.title}
                    </button>{' '}
                    <span className="text-text-secondary">({sizeNote(c)})</span>
                  </li>
                ))}
              </ul>
              {lesson.size.resources > 0 && lesson.size.toDownload === 0 ? (
                <p className="text-sm">Everything in "{lesson.title}" is on this machine.</p>
              ) : (
                <>
                  <p className="text-sm mb-2">
                    {lesson.children.length > 0
                      ? 'This topic and everything under it: '
                      : 'This lesson: '}
                    {sizeNote(lesson.size)}
                    {lesson.size.freeBytes !== null &&
                      ` · ${formatBytes(lesson.size.freeBytes)} free`}
                  </p>
                  {!lesson.size.fits && (
                    <Alert
                      type="error"
                      title="Not enough space"
                      message={`This needs ${lesson.size.label}, and 2 GB is always left free. Pick a smaller topic.`}
                    />
                  )}
                  <StyledButton
                    variant="primary"
                    disabled={!lesson.size.fits}
                    onClick={() => downloadLesson(lesson)}
                  >
                    {lesson.children.length > 0
                      ? `Download this topic (${lesson.size.label})`
                      : `Download this lesson (${lesson.size.label})`}
                  </StyledButton>
                </>
              )}
            </div>
          )}
        </main>
      </div>
    </SettingsLayout>
  )
}
