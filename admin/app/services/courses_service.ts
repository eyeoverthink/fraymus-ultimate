/**
 * Fraymus Ultimate: the Courses page's backend. Find a course in Kolibri Studio's free catalogue, add its outline to
 * the Education Platform (Kolibri) without its videos, search and read every lesson, and download one lesson's
 * content when wanted. Rules in app/utils/courses.ts.
 *
 * Imports run inside Kolibri's own container with `kolibri manage` (argument lists, ids checked first), the same way
 * NOMAD already runs commands in its containers. The catalogue needs the internet; browsing and searching what is
 * installed does not.
 */
import logger from '@adonisjs/core/services/logger'
import { DockerService } from '#services/docker_service'
import Service from '#models/service'
import { SERVICE_NAMES } from '../../constants/service_names.js'
import {
  importLessonCmd,
  importOutlineCmd,
  isNodeId,
  lessonOf,
  parseCatalog,
  rankLessons,
  type CatalogChannel,
  type Lesson,
} from '../utils/courses.js'

const STUDIO = 'https://studio.learningequality.org/api/public/v1/channels'
const ALL = 'no_available_filtering=true'
const KOLIBRI = SERVICE_NAMES.KOLIBRI_GEN2

export type CourseJob = {
  id: string
  kind: 'outline' | 'lesson'
  channelId: string
  nodeId?: string
  title: string
  status: 'running' | 'done' | 'failed'
  startedAt: number
  finishedAt?: number
  exitCode?: number | null
  tail: string
}
const jobs = new Map<string, CourseJob>()

export class CoursesService {
  private docker = new DockerService()

  /** Kolibri's address from inside this container: its container name and its own exposed web port. */
  private async kolibriUrl(): Promise<string> {
    if (process.env.ULTIMATE_KOLIBRI_URL) return process.env.ULTIMATE_KOLIBRI_URL
    if (process.env.NODE_ENV !== 'production') {
      const u = await this.docker.getServiceURL(KOLIBRI)
      if (u) return u
    }
    const svc = await Service.query()
      .where('service_name', KOLIBRI)
      .andWhere('installed', true)
      .first()
    if (!svc)
      throw Object.assign(new Error('the Education Platform (Kolibri) is not installed'), {
        status: 409,
      })
    let port = '8080'
    try {
      const exposed = Object.keys(JSON.parse(svc.container_config || '{}')?.ExposedPorts || {})[0]
      if (exposed) port = exposed.split('/')[0]
    } catch {
      // keep Kolibri's default web port
    }
    // by IP, not by name: Kolibri runs on Django, which answers 400 to a Host with an underscore, and the container is
    // nomad_kolibri_2 (seen live: 400 by name, 200 by IP)
    const containers = await this.docker.docker.listContainers({ all: false })
    const info = containers.find((c) => c.Names.includes(`/${KOLIBRI}`))
    const ip = Object.values(info?.NetworkSettings?.Networks || {})
      .map((n: any) => n?.IPAddress)
      .find(Boolean)
    if (!ip)
      throw Object.assign(new Error('the Education Platform (Kolibri) is not running'), {
        status: 409,
      })
    return `http://${ip}:${port}`
  }

  private async get(path: string): Promise<any> {
    const base = await this.kolibriUrl()
    const res = await fetch(`${base}${path}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    })
    if (!res.ok) throw new Error(`the Education Platform answered ${res.status}`)
    return res.json()
  }

  /** Courses already on this machine (outline or more). */
  async installed(): Promise<{ id: string; name: string; description: string; version: number }[]> {
    const list = await this.get('/api/content/channel/')
    return (Array.isArray(list) ? list : []).map((c: any) => ({
      id: c.id,
      name: c.name,
      description: String(c.description || '').slice(0, 300),
      version: c.version,
    }))
  }

  /** Kolibri Studio's free catalogue (needs the internet). */
  async catalog(keyword: string): Promise<CatalogChannel[]> {
    const url = `${STUDIO}?keyword=${encodeURIComponent(String(keyword || '').slice(0, 80))}`
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) })
    if (!res.ok) throw new Error(`the course catalogue answered ${res.status}`)
    return parseCatalog(await res.json())
  }

  async search(query: string, limit = 12) {
    const q = String(query || '')
      .trim()
      .slice(0, 120)
    if (q.length < 2) return []
    const d = await this.get(
      `/api/content/contentnode_search/?search=${encodeURIComponent(q)}&max_results=40&${ALL}`
    )
    return rankLessons(d.results || [], q, limit)
  }

  async lesson(
    id: string
  ): Promise<Lesson & { channelId: string; children: { id: string; title: string }[] }> {
    if (!isNodeId(id))
      throw Object.assign(new Error('a lesson id is 32 hex characters'), { status: 400 })
    const node = await this.get(`/api/content/contentnode/${id}/?${ALL}`)
    const page = await this.get(`/api/content/contentnode/?parent=${id}&max_results=200&${ALL}`)
    const kids = page.results || []
    return {
      ...lessonOf(node, kids),
      channelId: node.channel_id,
      children: kids
        .filter((k: any) => k.kind === 'topic')
        .map((k: any) => ({ id: k.id, title: String(k.title || '') })),
    }
  }

  /** Run `kolibri manage …` in Kolibri's container as a background job. */
  private async run(job: CourseJob, cmd: string[]): Promise<CourseJob> {
    const containers = await this.docker.docker.listContainers({ all: false })
    const info = containers.find((c) => c.Names.includes(`/${KOLIBRI}`))
    if (!info)
      throw Object.assign(new Error('the Education Platform (Kolibri) is not running'), {
        status: 409,
      })
    const container = this.docker.docker.getContainer(info.Id)
    const exec = await container.exec({
      Cmd: cmd,
      AttachStdout: true,
      AttachStderr: true,
      Tty: true,
    })
    const stream = await exec.start({ Tty: true })
    jobs.set(job.id, job)
    stream.on('data', (chunk: Buffer) => {
      job.tail = (job.tail + chunk.toString()).slice(-2000)
    })
    stream.on('end', async () => {
      try {
        const state = await exec.inspect()
        job.exitCode = state.ExitCode
      } catch {
        job.exitCode = null
      }
      job.status = job.exitCode === 0 ? 'done' : 'failed'
      job.finishedAt = Date.now()
      logger.info(
        `[Courses] ${job.kind} ${job.title}: ${job.status} in ${Math.round((job.finishedAt - job.startedAt) / 1000)} s`
      )
    })
    return job
  }

  /** Add a course's outline (its database only; no videos). */
  async importOutline(channelId: string, title = channelId): Promise<CourseJob> {
    const cmd = importOutlineCmd(channelId)
    const running = [...jobs.values()].find(
      (j) => j.status === 'running' && j.channelId === channelId && j.kind === 'outline'
    )
    if (running) return running
    return this.run(
      {
        id: `outline-${channelId}-${Date.now()}`,
        kind: 'outline',
        channelId,
        title,
        status: 'running',
        startedAt: Date.now(),
        tail: '',
      },
      cmd
    )
  }

  /** Download one lesson's content (its videos, articles, exercises), so learners see it. */
  async importLesson(nodeId: string): Promise<CourseJob> {
    const l = await this.lesson(nodeId)
    const cmd = importLessonCmd(l.channelId, nodeId)
    const running = [...jobs.values()].find((j) => j.status === 'running' && j.nodeId === nodeId)
    if (running) return running
    return this.run(
      {
        id: `lesson-${nodeId}-${Date.now()}`,
        kind: 'lesson',
        channelId: l.channelId,
        nodeId,
        title: l.title,
        status: 'running',
        startedAt: Date.now(),
        tail: '',
      },
      cmd
    )
  }

  jobs(): CourseJob[] {
    return [...jobs.values()].sort((a, b) => b.startedAt - a.startedAt).slice(0, 20)
  }
}
