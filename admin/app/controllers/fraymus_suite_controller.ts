import type { HttpContext } from '@adonisjs/core/http'
import Docker from 'dockerode'
import {
  FRAYMUS_MEDIA_APPS,
  FRAYMUS_MEDIA_CONTAINERS,
  FRAYMUS_MEDIA_NETWORK,
  FRAYMUS_SPINE_APPS,
  FRAYMUS_TRAIN_APPS,
  FRAYMUS_TRAIN_CONTAINERS,
  FRAYMUS_TRAIN_NETWORK,
  FRAYMUS_SPINE_CONTAINERS,
  FRAYMUS_SPINE_NETWORK,
  FRAYMUS_SUPPLY_APPS,
  FRAYMUS_SUPPLY_CONTAINERS,
  FRAYMUS_SUPPLY_NETWORK,
  containerHealth,
  type FraymusSuiteApp,
} from '../../constants/fraymus_suite.js'

/**
 * Fraymus Ultimate: read-only status of the fraymus-supply compose stack (Gitea, Code-Server, Uptime Kuma,
 * FileBrowser, Excalidraw) and, under 'spine', the Phase 1 fraymus-spine stack (LiteLLM, pgvector, Crawl4AI,
 * Browserless), plus 'media' (ComfyUI, Speaches, Blender/FFmpeg worker) and 'train' (Unsloth, cloudflared), for the
 * Fraymus Suite row and Supply Depot. It only lists containers by name; it never
 * starts, stops or creates anything (the stack is owned by fraymus-supply/docker-compose.yml).
 *   GET /api/fraymus-suite/status
 */
export default class FraymusSuiteController {
  async status({ response }: HttpContext) {
    const docker = new Docker({ socketPath: '/var/run/docker.sock' })
    try {
      const list = await docker.listContainers({ all: true })
      const byName = new Map<string, Docker.ContainerInfo>()
      for (const c of list) for (const n of c.Names || []) byName.set(n.replace(/^\//, ''), c)
      const row = (app: FraymusSuiteApp) => {
        const c = byName.get(app.container!)
        return {
          id: app.id,
          container: app.container,
          port: app.port,
          present: Boolean(c),
          running: c?.State === 'running',
          state: c?.State ?? 'not installed',
          status: c?.Status ?? null,
          health: containerHealth(c?.Status),
          networks: c ? Object.keys(c.NetworkSettings?.Networks || {}) : [],
        }
      }
      const apps = FRAYMUS_SUPPLY_APPS.map(row)
      const spineApps = FRAYMUS_SPINE_APPS.map(row)
      const spine = {
        network: FRAYMUS_SPINE_NETWORK,
        containers: FRAYMUS_SPINE_CONTAINERS,
        healthy: spineApps.filter((a) => a.running && a.health !== 'unhealthy' && a.health !== 'starting').length,
        total: spineApps.length,
        apps: spineApps,
      }
      const stack = (network: string, containers: string[], list: FraymusSuiteApp[]) => {
        const rows = list.map(row)
        return { network, containers, running: rows.filter((a) => a.running).length, total: rows.length, apps: rows }
      }
      const media = stack(FRAYMUS_MEDIA_NETWORK, FRAYMUS_MEDIA_CONTAINERS, FRAYMUS_MEDIA_APPS)
      const train = stack(FRAYMUS_TRAIN_NETWORK, FRAYMUS_TRAIN_CONTAINERS, FRAYMUS_TRAIN_APPS)
      return response.ok({ docker: true, network: FRAYMUS_SUPPLY_NETWORK, containers: FRAYMUS_SUPPLY_CONTAINERS, apps, spine, media, train })
    } catch (e: any) {
      return response.ok({ docker: false, network: FRAYMUS_SUPPLY_NETWORK, error: 'Docker not reachable', apps: [], spine: { network: FRAYMUS_SPINE_NETWORK, apps: [] } })
    }
  }
}
