/**
 * Fraymus Ultimate: place questions answered from the offline maps — the question rules, name matching, the map
 * reader. Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { bearing, describePlace, matchName, parsePlaceQuestion } from '../../app/utils/places.js'
import {
  decodePoints,
  findEntry,
  openArchive,
  parseDirectory,
  zxyToTileId,
} from '../../app/utils/pmtiles.js'

test('place questions are recognised; searches and other questions are not', () => {
  assert.deepEqual(parsePlaceQuestion('Where is Bell Rock near Sedona?'), {
    kind: 'where',
    name: 'Bell Rock',
    near: 'Sedona',
  })
  assert.deepEqual(
    parsePlaceQuestion('How far is Bell Rock from Sedona, and in which direction?'),
    { kind: 'distance', name: 'Bell Rock', near: 'Sedona' }
  )
  assert.deepEqual(parsePlaceQuestion('distance between Edinburgh and Glasgow'), {
    kind: 'distance',
    name: 'Glasgow',
    near: 'Edinburgh',
  })
  assert.deepEqual(parsePlaceQuestion("What's around the Old Town?"), {
    kind: 'around',
    name: 'Old Town',
    near: null,
  })
  assert.deepEqual(parsePlaceQuestion("What's around Old Town near Edinburgh?"), {
    kind: 'around',
    name: 'Old Town',
    near: 'Edinburgh',
  })
  assert.equal(
    parsePlaceQuestion('Where is the nearest hospital?'),
    null,
    'a search, not a named place'
  )
  assert.equal(parsePlaceQuestion('How much paracetamol can an adult take?'), null)
  assert.equal(parsePlaceQuestion('Write a poem about cats'), null)
})

test('names match exactly, or a longer map name that contains every word', () => {
  const names = [
    { name: 'West Princes Street Gardens' },
    { name: 'Old Town' },
    { name: "Arthur's Seat" },
    { name: 'Leith' },
  ]
  assert.equal(matchName('Princes Street Gardens', names)?.name, 'West Princes Street Gardens')
  assert.equal(matchName('the old town', names)?.name, 'Old Town')
  assert.equal(matchName('Arthurs Seat', names)?.name, "Arthur's Seat")
  assert.equal(matchName('Town', names), null, 'one word only matches exactly')
  assert.equal(
    matchName('Edinburgh Old Town Renewal', names),
    null,
    'an organisation is not the neighbourhood'
  )
})

test('distance and direction, and the sentences the assistant is given', () => {
  const sedona = { lat: 34.8697, lon: -111.761 }
  const bell = { name: 'Bell Rock', kind: 'peak', lat: 34.80029, lon: -111.764603 }
  assert.match(bearing(sedona, bell).text, /^7\.\d km S$/)
  const text = describePlace(
    { ...bell, source: 'offline map arizona.pmtiles' },
    { name: 'Sedona', ...sedona },
    [
      { name: 'Courthouse Butte', kind: 'peak', lat: 34.8085, lon: -111.7575 },
      { name: 'Far Away', kind: 'peak', lat: 35.5, lon: -111.7 },
      { name: 'Courthouse Vista', kind: 'parking', lat: 34.806, lon: -111.767 },
    ]
  )
  assert.match(text, /^Bell Rock is a peak at latitude 34\.80029/)
  assert.match(text, /km S of Sedona \(straight-line distance/)
  assert.match(text, /Courthouse Butte \(peak, /)
  assert.doesNotMatch(text, /Far Away/, 'only places within 5 km')
  assert.doesNotMatch(text, /Courthouse Vista/, 'a car park is not a landmark')
})

// ── the map reader, against bytes built by hand ──
const vint = (n: number) => {
  const o: number[] = []
  do {
    let b = n % 128
    n = Math.floor(n / 128)
    if (n) b |= 128
    o.push(b)
  } while (n)
  return o
}
const zig = (n: number) => (n < 0 ? -2 * n - 1 : 2 * n)
const field = (f: number, wire: number, bytes: number[]) => [
  ...vint(f * 8 + wire),
  ...(wire === 2 ? vint(bytes.length) : []),
  ...bytes,
]
const str = (s: string) => [...Buffer.from(s, 'utf8')]

test('tile ids follow the PMTiles spec and directories decode', () => {
  assert.equal(zxyToTileId(0, 0, 0), 0)
  assert.deepEqual(
    [
      [0, 0],
      [0, 1],
      [1, 1],
      [1, 0],
    ].map(([x, y]) => zxyToTileId(1, x, y)),
    [1, 2, 3, 4]
  )
  const d = parseDirectory(
    Buffer.from([
      ...vint(2),
      ...vint(5),
      ...vint(1),
      ...vint(1),
      ...vint(3),
      ...vint(10),
      ...vint(7),
      ...vint(1),
      ...vint(0),
    ])
  )
  assert.deepEqual(d, [
    { tileId: 5, runLength: 1, length: 10, offset: 0 },
    { tileId: 6, runLength: 3, length: 7, offset: 10 },
  ])
  assert.equal(findEntry(d, 8)?.offset, 10)
  assert.equal(findEntry(d, 9), null)
})

test('an archive read by byte ranges gives a tile whose named points decode', async () => {
  const value = (s: string) => field(4, 2, field(1, 2, str(s)))
  const pt = field(2, 2, [
    ...field(2, 2, [0, 0]),
    ...field(3, 0, [1]),
    ...field(4, 2, [...vint(9), ...vint(zig(2048)), ...vint(zig(1024))]),
  ])
  const layer = field(3, 2, [
    ...field(15, 0, [2]),
    ...field(1, 2, str('places')),
    ...pt,
    ...field(3, 2, str('name')),
    ...value('Old Town'),
    ...field(5, 0, vint(4096)),
  ])
  const tileBytes = gzipSync(Buffer.from(layer))
  const root = gzipSync(
    Buffer.from([
      ...vint(1),
      ...vint(zxyToTileId(1, 1, 0)),
      ...vint(1),
      ...vint(tileBytes.length),
      ...vint(1),
    ])
  )
  const h = Buffer.alloc(127)
  h.write('PMTiles', 0, 'latin1')
  h[7] = 3
  h.writeBigUInt64LE(BigInt(127), 8)
  h.writeBigUInt64LE(BigInt(root.length), 16)
  h.writeBigUInt64LE(BigInt(127 + root.length), 56)
  h[97] = 2
  h[98] = 2
  h[100] = 0
  h[101] = 1
  const file = Buffer.concat([h, root, tileBytes])
  const a = openArchive(async (o, l) => file.subarray(o, o + l))
  const raw = await a.tile(1, 1, 0)
  assert.ok(raw)
  const L = decodePoints(raw!, ['places'])
  assert.equal(L.places.points[0].props.name, 'Old Town')
  assert.deepEqual([L.places.points[0].x, L.places.points[0].y], [2048, 1024])
  assert.equal(await a.tile(1, 0, 0), null)
})
