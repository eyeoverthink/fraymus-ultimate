/**
 * Fraymus Ultimate: the topographic layer's pure rules. Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  chooseZoom,
  isPng,
  isRegional,
  lonLatToTile,
  pmtilesBounds,
  terrariumMetres,
  tileCount,
  tileRange,
  tilesFor,
  tileUrl,
  TERRARIUM_SOURCE,
  withTerrain,
} from '../../app/utils/terrain_tiles.js'

test('tile math matches the web-mercator scheme', () => {
  assert.deepEqual(lonLatToTile(0, 0, 1), { x: 1, y: 1 })
  // Ben Nevis (-5.0035, 56.7969) at z12, worked by hand: x = 174.9965/360·4096 = 1991.07,
  // y = (1 − ln(tan φ + sec φ)/π)/2 · 4096 = 1258.7
  assert.deepEqual(lonLatToTile(-5.0035, 56.7969, 12), { x: 1991, y: 1259 })
  assert.equal(tileRange({ west: -180, south: -85, east: 179.99, north: 85 }, 2).count, 16)
})

test('the deepest zoom that fits the budget is chosen, and lower zooms are counted too', () => {
  const arizona = { west: -114.82, south: 31.33, east: -109.04, north: 37.0 }
  const z = chooseZoom(arizona, 2500)
  assert.ok(tileRange(arizona, z).count <= 2500)
  assert.ok(z === 12 || tileRange(arizona, z + 1).count > 2500)
  const small = { west: -3.25, south: 55.9, east: -3.1, north: 56.0 } // Edinburgh
  assert.equal(chooseZoom(small, 2500), 12)
  assert.equal(tileCount(small, 1), 2)
  const all = [...tilesFor(small, 3)]
  assert.equal(all.length, tileCount(small, 3))
  assert.deepEqual(all[0], { z: 0, x: 0, y: 0 }, 'coarse tiles first')
})

test('bounds are read from a PMTiles v3 header; anything else is refused', () => {
  const h = new Uint8Array(127)
  h.set([...'PMTiles'].map((c) => c.charCodeAt(0)))
  h[7] = 3
  const v = new DataView(h.buffer)
  v.setInt32(102, -114.82e7, true)
  v.setInt32(106, 31.33e7, true)
  v.setInt32(110, -109.04e7, true)
  v.setInt32(114, 37.0e7, true)
  const b = pmtilesBounds(h)!
  assert.ok(Math.abs(b.west + 114.82) < 1e-6 && Math.abs(b.north - 37) < 1e-6)
  assert.equal(isRegional(b), true)
  assert.equal(isRegional({ west: -180, south: -85, east: 180, north: 85 }), false)
  h[7] = 2
  assert.equal(pmtilesBounds(h), null)
})

test('terrarium decoding, the PNG check and the tile URL', () => {
  assert.equal(terrariumMetres(128, 0, 0), 0) // sea level
  assert.equal(terrariumMetres(133, 87, 0), 1367)
  assert.ok(terrariumMetres(127, 0, 0) < 0, 'the sea floor is below zero')
  const png = new Uint8Array(100)
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.equal(isPng(png), true)
  assert.equal(
    isPng(
      new TextEncoder().encode('<?xml version="1.0"?><Error>AccessDenied</Error>' + ' '.repeat(40))
    ),
    false
  )
  assert.equal(
    tileUrl(TERRARIUM_SOURCE, { z: 12, x: 1991, y: 1259 }),
    'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/12/1991/1259.png'
  )
})

test('hillshade goes into each region’s own stack, after its land and water and before its roads', () => {
  const stack = (r: string) =>
    [
      'earth',
      'landcover',
      'water',
      'roads_tunnels_other_casing',
      'buildings',
      'roads_major',
      'places_locality',
    ].map((id) => ({
      id: `${id}-${r}`,
      type: id.startsWith('places') ? 'symbol' : 'fill',
      source: r,
    }))
  const style = {
    sources: { arizona: { type: 'vector' }, utah: { type: 'vector' } } as Record<string, any>,
    layers: [{ id: 'background', type: 'background' }, ...stack('arizona'), ...stack('utah')],
  }
  const az = { west: -114.82, south: 31.33, east: -109.04, north: 37 }
  withTerrain(
    style,
    [
      { region: 'arizona', bounds: az, zoom: 10 },
      { region: 'nevada', bounds: az, zoom: 9 },
    ],
    'http://h/terrain/{z}/{x}/{y}.png'
  )
  const ids = style.layers.map((l) => l.id)
  assert.equal(ids.indexOf('hillshade-arizona'), ids.indexOf('water-arizona') + 1)
  assert.ok(ids.indexOf('hillshade-arizona') < ids.indexOf('roads_tunnels_other_casing-arizona'))
  assert.ok(!ids.includes('hillshade-utah'), 'no terrain downloaded for utah')
  assert.ok(
    !ids.includes('hillshade-nevada') && !style.sources['terrain-nevada'],
    'nevada is not on this map'
  )
  const src = style.sources['terrain-arizona']
  assert.equal(src.type, 'raster-dem')
  assert.equal(src.encoding, 'terrarium')
  assert.deepEqual(src.bounds, [-114.82, 31.33, -109.04, 37])
  assert.equal(src.maxzoom, 10)
})
