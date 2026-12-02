/**
 * Fraymus Ultimate: rules behind the Courses page (outline-only imports, lesson search, per-lesson downloads).
 * Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import {
  fitsOnDisk,
  formatBytes,
  KEEP_FREE_BYTES,
  parseDfFree,
  topicSize,
  importLessonCmd,
  importOutlineCmd,
  isNodeId,
  lessonOf,
  parseCatalog,
  rankLessons,
} from '../../app/utils/courses.js'

const KHAN = 'c9d7f950ab6b5a1199e3d6c10d7f0103'
const LESSON = '0228ccfd4925579a9f6b51ef26dbdd27'

test('commands are argument lists, and only accept real ids', () => {
  assert.deepEqual(importOutlineCmd(KHAN), ['kolibri', 'manage', 'importchannel', 'network', KHAN])
  assert.deepEqual(importLessonCmd(KHAN, LESSON), [
    'kolibri',
    'manage',
    'importcontent',
    '--node_ids',
    LESSON,
    'network',
    KHAN,
  ])

  assert.throws(() => importOutlineCmd('abc; rm -rf /'), /32 hex/)
  assert.throws(() => importLessonCmd(KHAN, `${LESSON} --all`), /32 hex/)
  assert.equal(isNodeId(KHAN.toUpperCase()), false, 'Kolibri ids are lower case')
})

test('the catalogue shows each course with its full size; malformed rows are dropped', () => {
  const rows = parseCatalog([
    {
      id: KHAN,
      name: 'Khan Academy (English - US curriculum)',
      language: 'en',
      published_size: 67.81e9,
      total_resource_count: 27701,
    },
    {
      id: 'f5b71417b1f657fca4d1aaecd23e4067',
      name: 'Khan Academy (Khmer)',
      language: 'km',
      published_size: 0.81e9,
      total_resource_count: 547,
    },
    { id: 'not-an-id', name: 'bad' },
  ])
  assert.equal(rows.length, 2)
  assert.equal(rows[0].id, KHAN, 'largest first')
  assert.equal(rows[0].sizeGB, 67.81)
  assert.deepEqual(parseCatalog({ error: 'x' }), [])
})

test('a lesson keeps its teaching and drops practice-set boilerplate', () => {
  const l = lessonOf(
    {
      id: LESSON,
      title: 'The water cycle',
      description: 'Describe how water moves through Earth’s systems.',
      ancestors: [{ title: 'Khan Academy' }, { title: 'Science' }],
    },
    [
      {
        kind: 'video',
        title: 'The water cycle',
        description: 'Water moves between the surface and the atmosphere.',
        available: false,
      },
      {
        kind: 'exercise',
        title: 'Understand: the water cycle',
        description: 'Check your understanding … practice questions',
        available: false,
      },
      { kind: 'topic', title: 'A sub-unit' },
    ]
  )
  assert.equal(l.items.length, 1)
  assert.equal(l.onDevice, 0)
  assert.deepEqual(l.path, ['Khan Academy', 'Science'])
})

test('search ranks the lesson that names the subject above the units around it', () => {
  const anc = [
    { id: 'a'.repeat(32), title: 'Khan Academy' },
    { id: 'b'.repeat(32), title: 'Science' },
  ]
  const ranked = rankLessons(
    [
      { kind: 'topic', id: 'c'.repeat(32), title: 'Middle school biology', ancestors: anc },
      {
        kind: 'video',
        id: 'e'.repeat(32),
        parent: 'd'.repeat(32),
        title: 'Photosynthesis video',
        ancestors: [...anc, { id: 'd'.repeat(32), title: 'Photosynthesis in organisms' }],
      },
    ],
    'photosynthesis'
  )
  assert.deepEqual(
    ranked.map((r) => r.title),
    ['Photosynthesis in organisms', 'Middle school biology']
  )
})

test('Fraymus Ultimate: the size of a topic matches what Kolibri itself would download', () => {
  // the real listing of Khan Academy "Middle school biology - NGSS", fetched 2026-12-02; Kolibri's own
  // get_import_export_data gave 83 resources, 166 files, 118.9 MB for it
  const nodes = JSON.parse(
    readFileSync(
      new URL('../fixtures/kolibri-ms-biology-descendants.json', import.meta.url),
      'utf8'
    )
  )
  const s = topicSize('2089b7201014571bba4c4ed6d2e46f8d', nodes)
  assert.equal(s.resources, 83)
  assert.equal(s.toDownload, 83)
  assert.equal(s.files, 166)
  assert.equal(Math.round(s.bytes / 1e5) / 10, 118.9)
  assert.deepEqual(s.kinds, { video: 39, exercise: 44 })
  // every resource falls under exactly one of the course's units, and the units are in course order
  assert.ok(s.children.length >= 3)
  assert.equal(
    s.children.reduce((n, c) => n + c.resources, 0),
    83
  )
  assert.match(s.children[0].title, /cells|organisms/i)
})

test('Fraymus Ultimate: a shared file is fetched once, and what is already here is not counted', () => {
  const R = 'a'.repeat(32)
  const T1 = 'b'.repeat(32)
  const T2 = 'c'.repeat(32)
  const nodes = [
    { id: T1, parent: R, kind: 'topic', title: 'One', sort_order: 1 },
    { id: T2, parent: R, kind: 'topic', title: 'Two', sort_order: 2 },
    {
      id: '1'.repeat(32),
      parent: T1,
      kind: 'video',
      available: false,
      files: [{ checksum: 'x', file_size: 100, available: false }],
    },
    // the same video file in a second place: counted once overall
    {
      id: '2'.repeat(32),
      parent: T2,
      kind: 'video',
      available: false,
      files: [{ checksum: 'x', file_size: 100, available: false }],
    },
    // already downloaded: neither its resource nor its bytes count
    {
      id: '3'.repeat(32),
      parent: T2,
      kind: 'exercise',
      available: true,
      files: [{ checksum: 'y', file_size: 50, available: true }],
    },
  ]
  const s = topicSize(R, nodes)
  assert.equal(s.resources, 3)
  assert.equal(s.toDownload, 2)
  assert.equal(s.bytes, 100)
  assert.equal(s.files, 1)
  assert.deepEqual(
    s.children.map((c) => [c.title, c.resources, c.toDownload, c.bytes]),
    [
      ['One', 1, 1, 100],
      ['Two', 2, 1, 100],
    ]
  )
})

test('Fraymus Ultimate: free space comes from df, and a download must leave 2 GB free', () => {
  // the real line from Kolibri's container on fraymus-home
  const df =
    'Filesystem     1024-blocks      Used Available Capacity Mounted on' +
    '\n/dev/sdd        1055762868 337746356 664313040      34% /kolibri'
  assert.equal(parseDfFree(df), 664313040 * 1024)
  assert.equal(parseDfFree('garbage'), null)
  assert.deepEqual(fitsOnDisk(1e9, 10e9), { fits: true, unknown: false })
  assert.deepEqual(fitsOnDisk(9e9, 10e9), { fits: false, unknown: false })
  assert.equal(fitsOnDisk(10e9 - KEEP_FREE_BYTES, 10e9).fits, true)
  // when df cannot be read, nothing is refused (Kolibri reports its own disk errors)
  assert.deepEqual(fitsOnDisk(1e12, null), { fits: true, unknown: true })
  assert.equal(formatBytes(118_912_345), '119 MB')
  assert.equal(formatBytes(2_412_000), '2.4 MB')
  assert.equal(formatBytes(664e9), '664.0 GB')
})
