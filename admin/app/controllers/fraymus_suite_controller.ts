import type { HttpContext } from '@adonisjs/core/http'
import Docker from 'dockerode'
import {
  FRAYMUS_SUPPLY_APPS,
  FRAYMUS_SUPPLY_CONTAINERS,
  FRAYMUS_SUPPLY_NETWORK,
} from '../../constants/fraymus_suite.js'

/**
 * Fraymus Ultimate: read-only status of the fraymus-supply compose stack (Gitea, Code-Server, Uptime Kuma,
 * FileBrowser, Excalidraw) for the Fraymus Suite row and Supply Depot. It only lists containers by name; it never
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
      const apps = FRAYMUS_SUPPLY_APPS.map((app) => {
        const c = byName.get(app.container!)
        return {
          id: app.id,
          container: app.container,
          port: app.port,
          present: Boolean(c),
          running: c?.State === 'running',
          state: c?.State ?? 'not installed',
          status: c?.Status ?? null,
          networks: c ? Object.keys(c.NetworkSettings?.Networks || {}) : [],
        }
      })
      return response.ok({ docker: true, network: FRAYMUS_SUPPLY_NETWORK, containers: FRAYMUS_SUPPLY_CONTAINERS, apps })
    } catch (e: any) {
      return response.ok({ docker: false, network: FRAYMUS_SUPPLY_NETWORK, error: 'Docker not reachable', apps: [] })
    }
  }
}
