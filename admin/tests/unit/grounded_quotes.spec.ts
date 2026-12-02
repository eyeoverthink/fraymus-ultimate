/**
 * Fraymus Ultimate: grounded quotes — a source counts as quoted only when the answer repeats its words or a specific
 * number from it. Cases are the live answers from fraymus-home on 2026-12-02. Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  groundSources,
  longestSharedRun,
  sentences,
  specificNumbers,
  words,
} from '../../app/utils/grounded_quotes.js'

test('words keep decimals and drop thousands separators; sentences split without breaking "7.6"', () => {
  assert.deepEqual(words('Bell Rock is 7.6 km S, about 4,000 mg.'), ['bell', 'rock', 'is', '7.6', 'km', 's', 'about', '4000', 'mg'])
  assert.deepEqual(sentences('It is 7.6 km S of Sedona. Named places nearby: Courthouse Butte (peak, 0.9 km SE).'), [
    'It is 7.6 km S of Sedona.',
    'Named places nearby: Courthouse Butte (peak, 0.9 km SE).',
  ])
  assert.deepEqual(longestSharedRun(['a', 'b', 'c', 'd'], ['x', 'b', 'c', 'd', 'y']), ['b', 'c', 'd'])
})

test('a number is specific when decimal, long, or measured; "24 hours" is not', () => {
  assert.deepEqual([...specificNumbers(words('7.6 km, 15 km, 4000 mg, 24 hours, 2 tablets'))].sort(), [
    '15 km',
    '4000',
    '7.6',
  ])
})

const place = {
  text:
    'Bell Rock is a peak at latitude 34.80029, longitude -111.76460 (offline map arizona.pmtiles). ' +
    'It is 7.6 km S of Sedona (straight-line distance; roads are longer). ' +
    'Named places nearby: Courthouse Butte (peak, 0.9 km SE).',
  metadata: { archive_title: 'Bell Rock — offline map (Protomaps © OpenStreetMap contributors)', source: 'place:bell rock' },
}
const nhs = {
  text:
    'How and when to take paracetamol for adults. The usual dose for adults is one or two 500mg tablets up to ' +
    '4 times in 24 hours. Always leave at least 4 hours between doses. Do not take more than 8 tablets in 24 hours.',
  metadata: { archive_title: "How and when to take paracetamol for adults - NHS — NHS' Medicines A to Z", source: 'nhs.zim/paracetamol' },
}
const src = (d: typeof place) => ({ title: d.metadata.archive_title, source: d.metadata.source })

test('live: the distance answer quotes the map, with the sentence it took', () => {
  const [s] = groundSources(
    'The straight-line distance from Bell Rock to Sedona is **7.6 km**.',
    'How far is Bell Rock from Sedona?',
    [place],
    [src(place)]
  )
  assert.equal(s.quoted, true)
  assert.equal(s.quote, 'It is 7.6 km S of Sedona (straight-line distance; roads are longer).')
})

test('live: the dosing answer written from memory does not quote the NHS page, which stays listed', () => {
  const answer =
    'The safe daily dose of paracetamol for an adult is typically **up to 4 grams (4000 mg)** in a 24-hour period. ' +
    'This is usually taken in divided doses, with a maximum of **1 gram (1000 mg)** per dose.'
  const out = groundSources(answer, 'How much paracetamol can an adult safely take in a day?', [nhs], [src(nhs)])
  assert.equal(out.length, 1, 'nothing is hidden')
  assert.equal(out[0].quoted, false)
  assert.equal(out[0].quote, undefined)
})

test('an answer that repeats the page is quoted; the quoted source moves first', () => {
  const answer =
    'For adults the usual dose is one or two 500mg tablets up to 4 times in 24 hours, with at least 4 hours between doses.'
  const out = groundSources(answer, 'paracetamol dose?', [place, nhs], [src(place), src(nhs)])
  assert.deepEqual(out.map((s) => [s.source, s.quoted]), [
    ['nhs.zim/paracetamol', true],
    ['place:bell rock', false],
  ])
  assert.match(out[0].quote!, /^The usual dose for adults is one or two 500mg tablets/)
})

test('numbers the question already contained do not count; an empty answer changes nothing', () => {
  const [s] = groundSources('Yes, 7.6 km.', 'Is it 7.6 km from Sedona?', [place], [src(place)])
  assert.equal(s.quoted, false)
  const sources = [src(place)]
  assert.equal(groundSources('', 'q', [place], sources), sources)
})
