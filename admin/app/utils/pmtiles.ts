/**
 * Fraymus Ultimate: a dependency-free PMTiles v3 + Mapbox Vector Tile reader, so the assistant can read place names
 * out of the offline maps NOMAD already stores (storage/maps/pmtiles). Reads only the byte ranges it needs through
 * a `readRange(offset, length)` callback; the caller opens the file. Pure apart from that callback.
 *
 * PMTiles v3: github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md. MVT: github.com/mapbox/vector-tile-spec (v2).
 * Ported from Chandra-FRAYMUS server/media/pmtiles-reader.js, where it was tested against Protomaps extracts.
 */
import { gunzipSync, inflateSync } from 'node:zlib'

export type Header = {
  rootOffset: number
  rootLength: number
  leafOffset: number
  dataOffset: number
  internalCompression: number
  tileCompression: number
  minZoom: number
  maxZoom: number
  bounds: { west: number; south: number; east: number; north: number }
}

const u64 = (b: Buffer, o: number) => Number(b.readBigUInt64LE(o))
export function parseHeader(b: Buffer): Header {
  if (b.length < 127 || b.toString('latin1', 0, 7) !== 'PMTiles')
    throw new Error('not a PMTiles archive')
  if (b[7] !== 3) throw new Error(`PMTiles version ${b[7]} is not supported (3 is)`)
  const e7 = (o: number) => b.readInt32LE(o) / 1e7
  return {
    rootOffset: u64(b, 8),
    rootLength: u64(b, 16),
    leafOffset: u64(b, 40),
    dataOffset: u64(b, 56),
    internalCompression: b[97],
    tileCompression: b[98],
    minZoom: b[100],
    maxZoom: b[101],
    bounds: { west: e7(102), south: e7(106), east: e7(110), north: e7(114) },
  }
}

export function decompress(buf: Buffer, kind: number): Buffer {
  if (kind === 0 || kind === 1) return buf
  if (kind === 2) return buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf) : inflateSync(buf)
  throw new Error(`compression ${kind} is not supported (gzip is)`)
}

export type Entry = { tileId: number; runLength: number; length: number; offset: number }
export function parseDirectory(buf: Buffer): Entry[] {
  let pos = 0
  const next = () => {
    let v = 0
    let shift = 0
    let byte: number
    do {
      byte = buf[pos++]
      if (byte === undefined) throw new Error('directory ends inside a number')
      v += (byte & 0x7f) * 2 ** shift
      shift += 7
    } while (byte & 0x80)
    return v
  }
  const n = next()
  const e: Entry[] = Array.from({ length: n }, () => ({
    tileId: 0,
    runLength: 0,
    length: 0,
    offset: 0,
  }))
  let id = 0
  for (const x of e) {
    id += next()
    x.tileId = id
  }
  for (const x of e) x.runLength = next()
  for (const x of e) x.length = next()
  e.forEach((x, i) => {
    const v = next()
    x.offset = v === 0 && i > 0 ? e[i - 1].offset + e[i - 1].length : v - 1
  })
  return e
}

/** Hilbert tile id: all lower zooms first, then the Hilbert index of (x, y) at z. */
export function zxyToTileId(z: number, x: number, y: number): number {
  const n = 2 ** z
  if (x < 0 || y < 0 || x >= n || y >= n)
    throw new Error(`tile ${z}/${x}/${y} is outside the world`)
  const acc = (4 ** z - 1) / 3
  let d = 0
  for (let s = n / 2; s >= 1; s /= 2) {
    const rx = (x & s) > 0 ? 1 : 0
    const ry = (y & s) > 0 ? 1 : 0
    d += s * s * ((3 * rx) ^ ry)
    if (ry === 0) {
      if (rx === 1) {
        x = n - 1 - x
        y = n - 1 - y
      }
      const t = x
      x = y
      y = t
    }
  }
  return acc + d
}

export function findEntry(entries: Entry[], tileId: number): Entry | null {
  let lo = 0
  let hi = entries.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const c = entries[mid].tileId
    if (c === tileId) return entries[mid]
    if (c < tileId) lo = mid + 1
    else hi = mid - 1
  }
  if (hi >= 0) {
    const e = entries[hi]
    if (e.runLength === 0 || tileId - e.tileId < e.runLength) return e
  }
  return null
}

/** An archive behind a byte-range reader, with directory and tile caches. */
export function openArchive(readRange: (offset: number, length: number) => Promise<Buffer>) {
  let header: Promise<Header> | null = null
  const dirs = new Map<string, Promise<Entry[]>>()
  const getHeader = () => (header ??= readRange(0, 127).then(parseHeader))
  const dir = async (offset: number, length: number) => {
    const k = `${offset}:${length}`
    if (!dirs.has(k)) {
      const h = await getHeader()
      dirs.set(
        k,
        readRange(offset, length).then((b) => parseDirectory(decompress(b, h.internalCompression)))
      )
    }
    return dirs.get(k)!
  }
  async function tile(z: number, x: number, y: number): Promise<Buffer | null> {
    const h = await getHeader()
    if (z < h.minZoom || z > h.maxZoom) return null
    const id = zxyToTileId(z, x, y)
    let entries = await dir(h.rootOffset, h.rootLength)
    for (let depth = 0; depth < 4; depth++) {
      const e = findEntry(entries, id)
      if (!e) return null
      if (e.runLength === 0) {
        entries = await dir(h.leafOffset + e.offset, e.length)
        continue
      }
      return decompress(await readRange(h.dataOffset + e.offset, e.length), h.tileCompression)
    }
    return null
  }
  return { header: getHeader, tile }
}

// ── Mapbox Vector Tile: only what place names need (layers, point features, string/number properties) ──────────
function reader(buf: Buffer, start = 0, end = buf.length) {
  let pos = start
  const varint = () => {
    let v = 0
    let shift = 0
    let b: number
    do {
      b = buf[pos++]
      v += (b & 0x7f) * 2 ** shift
      shift += 7
    } while (b & 0x80)
    return v
  }
  return {
    more: () => pos < end,
    tag: () => {
      const t = varint()
      return { field: Math.floor(t / 8), wire: t & 7 }
    },
    varint,
    bytes: (): [number, number] => {
      const n = varint()
      const s = pos
      pos += n
      return [s, s + n]
    },
    fixed32: () => {
      const v = buf.readFloatLE(pos)
      pos += 4
      return v
    },
    fixed64: () => {
      const v = buf.readDoubleLE(pos)
      pos += 8
      return v
    },
    skip: (wire: number) => {
      if (wire === 0) varint()
      else if (wire === 1) pos += 8
      else if (wire === 2) pos += varint()
      else if (wire === 5) pos += 4
      else throw new Error(`unknown wire type ${wire}`)
    },
  }
}
const zz = (n: number) => (n % 2 === 1 ? -(n + 1) / 2 : n / 2)
const packed = (buf: Buffer, [s, e]: [number, number]) => {
  const r = reader(buf, s, e)
  const out: number[] = []
  while (r.more()) out.push(r.varint())
  return out
}
function value(buf: Buffer, [s, e]: [number, number]): string | number | boolean | null {
  const r = reader(buf, s, e)
  let v: string | number | boolean | null = null
  while (r.more()) {
    const { field, wire } = r.tag()
    if (field === 1) {
      const [a, b] = r.bytes()
      v = buf.toString('utf8', a, b)
    } else if (field === 2) v = r.fixed32()
    else if (field === 3) v = r.fixed64()
    else if (field === 4 || field === 5) v = r.varint()
    else if (field === 6) v = zz(r.varint())
    else if (field === 7) v = !!r.varint()
    else r.skip(wire)
  }
  return v
}

export type Point = {
  props: Record<string, string | number | boolean | null>
  x: number
  y: number
}
/** Point features of the named layers: their properties and position in tile units (0..extent). */
export function decodePoints(
  buf: Buffer,
  only: string[]
): Record<string, { extent: number; points: Point[] }> {
  const layers: Record<string, { extent: number; points: Point[] }> = {}
  const r = reader(buf)
  while (r.more()) {
    const { field, wire } = r.tag()
    if (field !== 3) {
      r.skip(wire)
      continue
    }
    const [ls, le] = r.bytes()
    const l = reader(buf, ls, le)
    let name = ''
    let extent = 4096
    const keys: string[] = []
    const values: [number, number][] = []
    const feats: [number, number][] = []
    while (l.more()) {
      const t = l.tag()
      if (t.field === 1) {
        const [a, b] = l.bytes()
        name = buf.toString('utf8', a, b)
      } else if (t.field === 2) feats.push(l.bytes())
      else if (t.field === 3) {
        const [a, b] = l.bytes()
        keys.push(buf.toString('utf8', a, b))
      } else if (t.field === 4) values.push(l.bytes())
      else if (t.field === 5) extent = l.varint()
      else l.skip(t.wire)
    }
    if (!only.includes(name)) continue
    const vals = values.map((v) => value(buf, v))
    const points: Point[] = []
    for (const [fs, fe] of feats) {
      const f = reader(buf, fs, fe)
      let type = 0
      let tags: number[] = []
      let geom: number[] = []
      while (f.more()) {
        const t = f.tag()
        if (t.field === 2) tags = packed(buf, f.bytes())
        else if (t.field === 3) type = f.varint()
        else if (t.field === 4) geom = packed(buf, f.bytes())
        else f.skip(t.wire)
      }
      if (type !== 1 || geom.length < 3 || (geom[0] & 7) !== 1) continue
      const props: Point['props'] = {}
      for (let k = 0; k + 1 < tags.length; k += 2) props[keys[tags[k]]] = vals[tags[k + 1]]
      points.push({ props, x: zz(geom[1]), y: zz(geom[2]) })
    }
    layers[name] = { extent, points }
  }
  return layers
}

export const lonLatToTile = (lon: number, lat: number, z: number) => {
  const n = 2 ** z
  const r = (lat * Math.PI) / 180
  return {
    x: ((lon + 180) / 360) * n,
    y: ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n,
  }
}
export const tileToLonLat = (x: number, y: number, z: number) => {
  const n = 2 ** z
  return {
    lon: (x / n) * 360 - 180,
    lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI,
  }
}
