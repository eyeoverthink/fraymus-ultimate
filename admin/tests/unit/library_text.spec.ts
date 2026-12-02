/**
 * Outpost: the pure text rules behind answering from the offline library (LibrarySearchService).
 * Plain-node suite: npm run test:unit
 */
import * as assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  openingText,
  contentWords,
  titleOverlap,
  pickBest,
  decodeEntities,
} from '../../app/utils/library_text.js'

test('the opening of an article: paragraphs before the first section, without tables, references or maths', () => {
  const html = `<p>Short.</p><table><tr><td><p>Infobox text that is long enough to count as a paragraph here.</p></td></tr></table>
    <p>Paracetamol is a medicine used to treat pain and fever<sup>[1]</sup>. It is typically used for mild to moderate pain.</p>
    <p>Common side effects include nausea, and taking more than the recommended dose can damage the liver &amp; kill.</p>
    <h2>Medical uses</h2><p>This paragraph is after the first section heading and must not be included at all.</p>`
  const t = openingText(html)
  assert.match(t, /^Paracetamol is a medicine used to treat pain and fever\. It is/)
  assert.match(t, /liver & kill\.$/)
  assert.doesNotMatch(t, /Infobox|\[1\]|first section|Short\./)
})

test('a question is reduced to the words that carry its subject', () => {
  assert.deepEqual(
    contentWords('What should I do right now if someone has a deep cut on the forearm?'),
    ['deep', 'cut', 'forearm']
  )
  assert.deepEqual(contentWords('How much paracetamol can an adult take?'), [
    'paracetamol',
    'adult',
    'take',
  ])
  assert.deepEqual(contentWords('what is it?'), [])
  assert.equal(decodeEntities('A &amp; B &#233; &#x41;'), 'A & B é A')
})

test('a page is chosen only when its title shares a subject word; the best overlap wins, ties keep the library order', () => {
  const words = contentWords('how do I purify water from a river?')
  assert.equal(titleOverlap('River water treatment', words), 2)
  assert.equal(titleOverlap('Bleeding time', words), 0)
  const hits = [
    { title: 'Bleeding time' },
    { title: 'Water' },
    { title: 'River water treatment' },
    { title: 'Water (disambiguation)' },
  ]
  assert.equal(pickBest(hits, words)?.h.title, 'River water treatment')
  assert.equal(
    pickBest([{ title: 'Ode to a nightingale' }], contentWords('write me a short poem about cats')),
    null,
    'no shared word, no page'
  )
  assert.equal(
    pickBest([{ title: 'Cats' }, { title: 'Cat' }], ['cat'])?.h.title,
    'Cats',
    'stems match; the first of equals wins'
  )
})
