/**
 * Fraymus Ultimate: pure rules for the topographic layer (roadmap #47, "topographic map tiles for download", the most
 * voted request). Elevation comes as terrarium tiles from the open Terrain Tiles set (Mapzen, AWS Open Data, no key):
 * a 256×256 PNG per web-mercator tile whose pixel holds metres = R·256 + G + B/256 − 32768 (sea floor included).
 * MapLibre draws them natively (`raster-dem`, encoding `terrarium`) as hillshade, and contour lines are traced from
 * the same tiles in the browser. Nothing here touches the network or the disk.
 */

export type Bounds = { west: number; south: number; east: number; north: number }
export type TileXYZ = { z: number; x: number; y: number }

/** Where the tiles come from; {z}/{x}/{y} are filled in. */
export const TERRARIUM_SOURCE =
  'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'
/** Above z12 a terrarium tile only resamples coarser data in most of the world (~38 m a pixel at z12). */
export const MAX_TERRAIN_ZOOM = 12
/** Default limit on tiles at the deepest zoom for one region (each lower zoom adds about a third more). */
export const DEFAULT_TILE_BUDGET = 2500
/**
 * Average size of a terrarium tile, all zooms of a region together; used only for the size shown before a download.
 * Measured: Arizona 1,874 tiles = 32.3 MB (17.2 KB a tile), Great Britain 2,271 tiles = 34.3 MB (15.1 KB, much of
 * it sea). Rounded up so the estimate errs high.
 */
export const AVG_TILE_BYTES = 20_000

const clampLat = (lat: number) => Math.max(-85.0511, Math.min(85.0511, lat))

/** The tile holding a point at zoom z (web mercator). */
export function lonLatToTile(lon: number, lat: number, z: number): { x: number; y: number } {
  const n = 2 ** z
  const x = Math.floor(((lon + 180) / 360) * n)
  const r = (clampLat(lat) * Math.PI) / 180
  const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)
  return { x: Math.min(n - 1, Math.max(0, x)), y: Math.min(n - 1, Math.max(0, y)) }
}

/** The tile range covering bounds at zoom z (inclusive). A box crossing the antimeridian is not supported. */
export function tileRange(b: Bounds, z: number) {
  const a = lonLatToTile(b.west, b.north, z)
  const c = lonLatToTile(b.east, b.south, z)
  return { z, minX: a.x, maxX: c.x, minY: a.y, maxY: c.y, count: (c.x - a.x + 1) * (c.y - a.y + 1) }
}

/** The deepest zoom ≤ max whose tile count over the bounds stays within budget (at least zoom 0). */
export function chooseZoom(
  b: Bounds,
  budget = DEFAULT_TILE_BUDGET,
  max = MAX_TERRAIN_ZOOM
): number {
  for (let z = max; z > 0; z--) if (tileRange(b, z).count <= budget) return z
  return 0
}

/** Every tile from zoom 0 to maxZoom over the bounds, coarse first (so a partial download is already usable). */
export function* tilesFor(b: Bounds, maxZoom: number): Generator<TileXYZ> {
  for (let z = 0; z <= maxZoom; z++) {
    const r = tileRange(b, z)
    for (let x = r.minX; x <= r.maxX; x++) for (let y = r.minY; y <= r.maxY; y++) yield { z, x, y }
  }
}

/** Tile count from zoom 0 to maxZoom over the bounds. */
export function tileCount(b: Bounds, maxZoom: number): number {
  let n = 0
  for (let z = 0; z <= maxZoom; z++) n += tileRange(b, z).count
  return n
}

/** Bounds from a PMTiles v3 header (127 bytes; min/max lon/lat as int32 × 1e7 at bytes 102–117). */
export function pmtilesBounds(header: Uint8Array): Bounds | null {
  if (header.length < 127) return null
  if (String.fromCharCode(...header.subarray(0, 7)) !== 'PMTiles' || header[7] !== 3) return null
  const v = new DataView(header.buffer, header.byteOffset, header.byteLength)
  const b = {
    west: v.getInt32(102, true) / 1e7,
    south: v.getInt32(106, true) / 1e7,
    east: v.getInt32(110, true) / 1e7,
    north: v.getInt32(114, true) / 1e7,
  }
  const ok =
    b.west >= -180 &&
    b.east <= 180 &&
    b.south >= -90 &&
    b.north <= 90 &&
    b.west < b.east &&
    b.south < b.north
  return ok ? b : null
}

/** The world basemap and other near-global files have no useful terrain budget; they are left out. */
export const isRegional = (b: Bounds) => b.east - b.west < 90 && b.north - b.south < 60

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
/** A file is kept only if it starts as a PNG does (an error page saved as a tile would break the layer). */
export const isPng = (buf: Uint8Array) => buf.length > 64 && PNG.every((b, i) => buf[i] === b)

/** Metres for one terrarium pixel. */
export const terrariumMetres = (r: number, g: number, b: number) => r * 256 + g + b / 256 - 32768

/** The tile URL for a source template. */
export const tileUrl = (template: string, t: TileXYZ) =>
  template.replace('{z}', String(t.z)).replace('{x}', String(t.x)).replace('{y}', String(t.y))

/** Credit the terrain data must carry (Terrain Tiles combine USGS, NASA SRTM, ETOPO1 and other public sources). */
export const TERRAIN_ATTRIBUTION =
  'Elevation: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Terrain Tiles</a> (Mapzen; USGS, NASA SRTM and others)'

type StyleLike = { sources: Record<string, any>; layers: Array<{ id: string; [k: string]: any }> }

/**
 * Add hillshade from downloaded terrain to a generated map style. The style repeats the whole layer stack once per
 * map region (`earth-arizona` … `places_country-arizona`), so each region gets its own elevation source, limited to
 * its bounds (the map never asks for tiles that were never fetched), and its own hillshade layer placed after that
 * region's land and water and before its first road, so roads and labels stay on top. Pure.
 */
export function withTerrain<T extends StyleLike>(
  style: T,
  regions: Array<{ region: string; bounds: Bounds; zoom: number }>,
  tileTemplate: string
): T {
  for (const r of regions) {
    if (!style.sources[r.region]) continue // the region is not in this style (e.g. an older duplicate)
    const source = `terrain-${r.region}`
    style.sources[source] = {
      type: 'raster-dem',
      encoding: 'terrarium',
      tiles: [tileTemplate],
      tileSize: 256,
      minzoom: 0,
      maxzoom: r.zoom,
      bounds: [r.bounds.west, r.bounds.south, r.bounds.east, r.bounds.north],
      attribution: TERRAIN_ATTRIBUTION,
    }
    const suffix = `-${r.region}`
    const own = (id: string) => id.endsWith(suffix)
    let at = style.layers.findIndex((l) => own(l.id) && /^(roads_|buildings)/.test(l.id))
    if (at < 0) at = style.layers.findIndex((l) => own(l.id) && l.type === 'symbol')
    if (at < 0) at = style.layers.length
    style.layers.splice(at, 0, {
      id: `hillshade${suffix}`,
      type: 'hillshade',
      source,
      paint: {
        'hillshade-exaggeration': 0.4,
        'hillshade-shadow-color': '#4a3f2c',
        'hillshade-highlight-color': '#ffffff',
        'hillshade-accent-color': '#5c5440',
      },
    })
  }
  return style
}
