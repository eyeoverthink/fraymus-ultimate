/**
 * Fraymus Ultimate: rules behind the Courses page (outline-only imports, lesson search, per-lesson downloads).
 * Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import {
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
