/**
 * Fraymus Ultimate: the topographic layer (roadmap #47). For each downloaded map region, fetch the terrarium
 * elevation tiles that cover it once, keep them under storage/maps/terrain/{z}/{x}/{y}.png (served like the map
 * files), and let the map draw hillshade and contour lines from them. One download at a time; a download skips the
 * tiles it already has, so a stopped one resumes. Only GET requests to the public Terrain Tiles bucket.
 */
import logger from '@adonisjs/core/services/logger'
import { open, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CollectionManifestService } from './collection_manifest_service.js'
import { listDirectoryContents } from '../utils/fs.js'
import {
  AVG_TILE_BYTES,
  DEFAULT_TILE_BUDGET,
  TERRARIUM_SOURCE,
  chooseZoom,
  isPng,
  isRegional,
  pmtilesBounds,
  tileCount,
  tilesFor,
  tileUrl,
  type Bounds,
  type TileXYZ,
} from '../utils/terrain_tiles.js'

const MAPS_DIR = join(process.cwd(), '/storage/maps')
export const TERRAIN_DIR = join(MAPS_DIR, 'terrain')
const STATE_FILE = join(TERRAIN_DIR, 'regions.json')
const CONCURRENCY = 6
const TIMEOUT_MS = 30_000

export type TerrainRegion = {
  region: string
  file: string
  bounds: Bounds
  zoom: number
  tiles: number
  estimateBytes: number
  done: number
  bytes: number
  complete: boolean
  finishedAt?: string
}
type State = Record<
  string,
  {
    zoom: number
    tiles: number
    done: number
    bytes: number
    complete: boolean
    finishedAt?: string
  }
>
type Running = {
  region: string
  done: number
  total: number
  failed: number
  startedAt: number
  abort: AbortController
}

export class TerrainService {
  private static running: Running | null = null
  private static lastError: { region: string; message: string } | null = null

  private async readState(): Promise<State> {
    try {
      return JSON.parse(await readFile(STATE_FILE, 'utf-8')) as State
    } catch {
      return {}
    }
  }

  private async writeState(state: State) {
    await mkdir(TERRAIN_DIR, { recursive: true })
    await writeFile(`${STATE_FILE}.tmp`, JSON.stringify(state, null, 2))
    await rename(`${STATE_FILE}.tmp`, STATE_FILE)
  }

  /** Bounds of one PMTiles file from its 127-byte header. */
  private async boundsOf(path: string): Promise<Bounds | null> {
    const fh = await open(path, 'r')
    try {
      const buf = new Uint8Array(127)
      await fh.read(buf, 0, 127, 0)
      return pmtilesBounds(buf)
    } finally {
      await fh.close()
    }
  }

  /** Downloaded map regions with their terrain status (the newest file per region; near-global files left out). */
  async regions(budget = DEFAULT_TILE_BUDGET): Promise<TerrainRegion[]> {
    const dir = join(MAPS_DIR, 'pmtiles')
    const listed = await listDirectoryContents(dir).catch(() => [])
    const files = listed.filter((f) => f.type === 'file' && f.name.endsWith('.pmtiles'))
    const newest = new Map<string, string>()
    for (const f of files) {
      const parsed = CollectionManifestService.parseMapFilename(f.name)
      const region = parsed ? parsed.resource_id : f.name.replace(/\.pmtiles$/, '')
      const prev = newest.get(region)
      if (!prev || f.name > prev) newest.set(region, f.name)
    }
    const state = await this.readState()
    const out: TerrainRegion[] = []
    for (const [region, file] of newest) {
      const bounds = await this.boundsOf(join(dir, file)).catch(() => null)
      if (!bounds || !isRegional(bounds)) continue
      const zoom = chooseZoom(bounds, budget)
      const tiles = tileCount(bounds, zoom)
      const s = state[region]
      out.push({
        region,
        file,
        bounds,
        zoom,
        tiles,
        estimateBytes: tiles * AVG_TILE_BYTES,
        done: s?.zoom === zoom ? s.done : 0,
        bytes: s?.zoom === zoom ? s.bytes : 0,
        complete: !!(s?.complete && s.zoom === zoom),
        finishedAt: s?.finishedAt,
      })
    }
    return out.sort((a, b) => a.region.localeCompare(b.region))
  }

  status() {
    const r = TerrainService.running
    return {
      running: r
        ? {
            region: r.region,
            done: r.done,
            total: r.total,
            failed: r.failed,
            seconds: Math.round((Date.now() - r.startedAt) / 1000),
          }
        : null,
      lastError: TerrainService.lastError,
    }
  }

  cancel(): boolean {
    if (!TerrainService.running) return false
    TerrainService.running.abort.abort()
    return true
  }

  /** Start fetching one region's tiles in the background. Refuses while another download runs. */
  async start(region: string): Promise<{ started: boolean; message: string }> {
    if (TerrainService.running) {
      return {
        started: false,
        message: `Terrain for ${TerrainService.running.region} is downloading; one region at a time.`,
      }
    }
    const all = await this.regions()
    const target = all.find((r) => r.region === region)
    if (!target) return { started: false, message: `No downloaded map region named "${region}".` }
    const running: Running = {
      region,
      done: 0,
      total: target.tiles,
      failed: 0,
      startedAt: Date.now(),
      abort: new AbortController(),
    }
    TerrainService.running = running
    TerrainService.lastError = null
    this.download(target, running)
      .catch((err) => {
        TerrainService.lastError = {
          region,
          message: err instanceof Error ? err.message : String(err),
        }
        logger.warn(`[Terrain] ${region}: ${TerrainService.lastError.message}`)
      })
      .finally(() => {
        TerrainService.running = null
      })
    return {
      started: true,
      message: `Downloading terrain for ${region}: ${target.tiles} tiles to zoom ${target.zoom}.`,
    }
  }

  private async fetchTile(t: TileXYZ, signal: AbortSignal): Promise<number> {
    const path = join(TERRAIN_DIR, String(t.z), String(t.x), `${t.y}.png`)
    const have = await stat(path).catch(() => null)
    if (have && have.size > 64) return have.size
    let lastErr: unknown
    for (let attempt = 0; attempt < 3; attempt++) {
      if (signal.aborted) throw new Error('cancelled')
      try {
        const res = await fetch(tileUrl(TERRARIUM_SOURCE, t), {
          signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
        })
        if (res.status === 404) return 0 // no data there (open sea at a deep zoom): nothing to draw
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const buf = new Uint8Array(await res.arrayBuffer())
        if (!isPng(buf)) throw new Error('not a PNG')
        await mkdir(join(TERRAIN_DIR, String(t.z), String(t.x)), { recursive: true })
        await writeFile(`${path}.part`, buf)
        await rename(`${path}.part`, path)
        return buf.length
      } catch (err) {
        lastErr = err
        if (signal.aborted) throw new Error('cancelled')
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
  }

  private async download(target: TerrainRegion, running: Running) {
    const it = tilesFor(target.bounds, target.zoom)
    let bytes = 0
    const worker = async () => {
      for (;;) {
        const next = it.next()
        if (next.done) return
        try {
          bytes += await this.fetchTile(next.value, running.abort.signal)
        } catch (err) {
          if (running.abort.signal.aborted) return
          running.failed++
          logger.warn(
            `[Terrain] ${target.region} ${next.value.z}/${next.value.x}/${next.value.y}: ${err instanceof Error ? err.message : err}`
          )
        }
        running.done++
      }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, worker))
    const state = await this.readState()
    const complete = !running.abort.signal.aborted && running.failed === 0
    state[target.region] = {
      zoom: target.zoom,
      tiles: target.tiles,
      done: running.done - running.failed,
      bytes,
      complete,
      finishedAt: complete ? new Date().toISOString() : undefined,
    }
    await this.writeState(state)
    if (running.failed)
      throw new Error(`${running.failed} tiles failed; download again to fetch them.`)
    if (running.abort.signal.aborted) throw new Error('cancelled; download again to resume.')
  }

  /** Regions whose terrain is present (complete or partly), for the map style. */
  async drawable(): Promise<TerrainRegion[]> {
    const all = await this.regions()
    return all.filter((r) => r.done > 0)
  }
}
