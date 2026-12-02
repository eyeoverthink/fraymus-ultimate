/**
 * Fraymus Ultimate: answer place questions ("where is X", "how far is X from Y", "what is around X") from the offline
 * maps NOMAD already stores (storage/maps/pmtiles, Protomaps © OpenStreetMap contributors) and the coordinates in
 * the offline encyclopedia. The answer is handed to the chat as a retrieved chunk, so it is cited like any source.
 *
 * Lookup order for a name: (1) with "near Y": the map's own names around Y (finds peaks, parks, neighbourhoods);
 * (2) towns on every installed map (zoom 8, read once and kept); (3) the encyclopedia article's coordinates.
 * Nothing leaves the machine. Rules in app/utils/places.ts; the reader in app/utils/pmtiles.ts.
 */
import { open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import logger from '@adonisjs/core/services/logger'
import { LibrarySearchService } from '#services/library_search_service'
import type { RetrievedChunk } from '../../types/rag.js'
import {
  decodePoints,
  lonLatToTile,
  openArchive,
  tileToLonLat,
  type Header,
} from '../utils/pmtiles.js'
import {
  describePlace,
  matchName,
  normName,
  parsePlaceQuestion,
  type NamedPlace,
} from '../utils/places.js'

const MAPS_DIR = join(process.cwd(), 'storage', 'maps', 'pmtiles')
const TOWN_ZOOM = 8
const MAX_TILES = 64

type Archive = {
  name: string
  header: Header
  tile: (z: number, x: number, y: number) => Promise<Buffer | null>
}
let archives: Promise<Archive[]> | null = null
const towns = new Map<string, Promise<NamedPlace[]>>()

const RANK: Record<string, number> = {
  locality: 1,
  neighbourhood: 2,
  macrohood: 2,
  peak: 2,
  castle: 2,
  attraction: 3,
  park: 3,
}

export class PlaceLookupService {
  constructor(
    private mapsDir = MAPS_DIR,
    private library: Pick<LibrarySearchService, 'coords'> = new LibrarySearchService()
  ) {}

  private archives(): Promise<Archive[]> {
    archives ??= (async () => {
      let files: string[] = []
      try {
        const all = await readdir(this.mapsDir)
        files = all.filter((f) => f.endsWith('.pmtiles'))
      } catch {
        return []
      }
      const out: Archive[] = []
      for (const name of files) {
        try {
          const fh = await open(join(this.mapsDir, name), 'r')
          const a = openArchive(async (offset, length) => {
            const buf = Buffer.alloc(length)
            await fh.read(buf, 0, length, offset)
            return buf
          })
          out.push({ name, header: await a.header(), tile: a.tile })
        } catch (error) {
          logger.warn(`[Places] ${name}: ${error instanceof Error ? error.message : error}`)
        }
      }
      return out
    })()
    return archives
  }

  /** The most specific installed map holding a point (a detailed one before the world basemap). */
  private async archiveFor(lat: number, lon: number): Promise<Archive | null> {
    const list = await this.archives()
    const holds = (a: Archive) =>
      lon >= a.header.bounds.west &&
      lon <= a.header.bounds.east &&
      lat >= a.header.bounds.south &&
      lat <= a.header.bounds.north
    const area = (a: Archive) =>
      (a.header.bounds.east - a.header.bounds.west) *
      (a.header.bounds.north - a.header.bounds.south)
    return (
      list
        .filter(holds)
        .sort(
          (a, b) =>
            Number(b.header.maxZoom >= 10) - Number(a.header.maxZoom >= 10) || area(a) - area(b)
        )[0] || null
    )
  }

  private async pointsIn(
    a: Archive,
    z: number,
    x0: number,
    x1: number,
    y0: number,
    y1: number
  ): Promise<NamedPlace[]> {
    const out = new Map<string, NamedPlace & { rank: number }>()
    for (let y = y0; y <= y1; y++)
      for (let x = x0; x <= x1; x++) {
        const raw = await a.tile(z, x, y)
        if (!raw) continue
        const layers = decodePoints(raw, ['places', 'pois'])
        for (const L of Object.values(layers))
          for (const p of L.points) {
            const name = (p.props['name:en'] || p.props.name) as string | undefined
            if (!name) continue
            const ll = tileToLonLat(x + p.x / L.extent, y + p.y / L.extent, z)
            const kind = String(p.props.kind || 'place')
            const rank = RANK[kind] ?? 5
            const key = normName(name)
            const prev = out.get(key)
            if (!prev || rank < prev.rank)
              out.set(key, { name: String(name), kind, lat: ll.lat, lon: ll.lon, rank })
          }
      }
    return [...out.values()].sort((p, q) => p.rank - q.rank).map(({ rank: _rank, ...p }) => p)
  }

  /** Named places within roughly `radiusKm` of a point, at the most detailed zoom that stays within MAX_TILES. */
  async namesAround(
    c: { lat: number; lon: number },
    radiusKm: number
  ): Promise<{ names: NamedPlace[]; archive: string } | null> {
    const a = await this.archiveFor(c.lat, c.lon)
    if (!a) return null
    const dLat = radiusKm / 111.32
    const dLon = radiusKm / (111.32 * Math.cos((c.lat * Math.PI) / 180))
    for (let z = Math.min(14, a.header.maxZoom); z >= 7; z--) {
      const p0 = lonLatToTile(c.lon - dLon, c.lat + dLat, z)
      const p1 = lonLatToTile(c.lon + dLon, c.lat - dLat, z)
      const [x0, x1, y0, y1] = [
        Math.floor(p0.x),
        Math.floor(p1.x),
        Math.floor(p0.y),
        Math.floor(p1.y),
      ]
      if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_TILES) continue
      return { names: await this.pointsIn(a, z, x0, x1, y0, y1), archive: a.name }
    }
    return null
  }

  private async townsOf(a: Archive): Promise<NamedPlace[]> {
    if (!towns.has(a.name)) {
      towns.set(
        a.name,
        (async () => {
          if (a.header.maxZoom < TOWN_ZOOM) return []
          const b = a.header.bounds
          const p0 = lonLatToTile(b.west, b.north, TOWN_ZOOM)
          const p1 = lonLatToTile(b.east, b.south, TOWN_ZOOM)
          const [x0, x1, y0, y1] = [
            Math.floor(p0.x),
            Math.floor(p1.x),
            Math.floor(p0.y),
            Math.floor(p1.y),
          ]
          if ((x1 - x0 + 1) * (y1 - y0 + 1) > 400) return []
          const all = await this.pointsIn(a, TOWN_ZOOM, x0, x1, y0, y1)
          return all.filter((p) => p.kind === 'locality')
        })()
      )
    }
    return towns.get(a.name)!
  }

  /** Where a place is, by the lookup order above; null when nothing knows it. */
  async resolve(
    name: string,
    near: { lat: number; lon: number } | null = null
  ): Promise<(NamedPlace & { source: string }) | null> {
    if (near) {
      const around = await this.namesAround(near, 15)
      const m = around && matchName(name, around.names)
      if (m) return { ...m, source: `offline map ${around!.archive}` }
    }
    for (const a of await this.archives()) {
      const m = matchName(name, await this.townsOf(a))
      if (m) return { ...m, source: `offline map ${a.name}` }
    }
    const c = await this.library.coords(name)
    return c
      ? { name: c.title, kind: 'place', lat: c.lat, lon: c.lon, source: `the ${c.book} article` }
      : null
  }

  /** A place question as a retrieved chunk for the chat, or null when it is not one or nothing was found. */
  async ground(question: string): Promise<RetrievedChunk | null> {
    const t0 = Date.now()
    try {
      const ask = parsePlaceQuestion(question)
      if (!ask) return null
      const nearPlace = ask.near ? await this.resolve(ask.near) : null
      const found = await this.resolve(ask.name, nearPlace)
      if (!found) return null
      const around = await this.namesAround(found, ask.kind === 'around' ? 2 : 3)
      const text = describePlace(
        found,
        nearPlace ? { name: nearPlace.name, lat: nearPlace.lat, lon: nearPlace.lon } : null,
        around?.names ?? []
      )
      logger.debug(
        `[Places] "${ask.name}" → ${found.name} (${found.source}) in ${Date.now() - t0} ms`
      )
      return {
        text,
        score: 0.9,
        metadata: {
          article_title: found.name,
          archive_title: `${found.name} — offline map (Protomaps © OpenStreetMap contributors)`,
          source: `place:${normName(found.name)}`,
          origin: 'places',
        },
      }
    } catch (error) {
      logger.warn(`[Places] no place answer: ${error instanceof Error ? error.message : error}`)
      return null
    }
  }
}
