/**
 * Outpost: pure text helpers for LibrarySearchService (kept apart so plain-node unit tests can load them without the
 * AdonisJS app).
 */
const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  minus: '−',
}
export const decodeEntities = (s: string) =>
  String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n =
        e[1] === 'x' || e[1] === 'X'
          ? Number.parseInt(e.slice(2), 16)
          : Number.parseInt(e.slice(1), 10)
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })

const SKIP = new Set(['table', 'style', 'script', 'sup', 'figure', 'math'])
/** Paragraph text before the first <h2>, skipping tables, references, figures and maths. Pure. */
export function openingText(html: string): string {
  const src = String(html).replace(/<!--[\s\S]*?-->/g, '')
  const paras: string[] = []
  let cur: string[] = []
  let inP = false
  let skip = 0
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*?(\/?)>|([^<]+)|</g
  let m: RegExpExecArray | null
  while ((m = re.exec(src))) {
    const [, end, rawTag, selfClose, text] = m
    if (text !== undefined || !rawTag) {
      if (inP && !skip) cur.push(text ?? '<')
      continue
    }
    const tag = rawTag.toLowerCase()
    if (!end) {
      if (tag === 'h2' && paras.length) break
      if (SKIP.has(tag)) {
        if (!selfClose) skip++
      } else if (tag === 'p' && !skip) {
        inP = true
        cur = []
      }
    } else if (SKIP.has(tag) && skip) skip--
    else if (tag === 'p' && inP) {
      inP = false
      const t = decodeEntities(cur.join('')).replace(/\s+/g, ' ').trim()
      if (t.length > 40) paras.push(t)
    }
  }
  return paras.join(' ')
}

// Words of a question that say nothing about its subject.
const FILLER = new Set(
  (
    'a an the and or but if then so to of in on at by for with from into about as is are was were be been being do does did ' +
    'have has had i me my we us our you your he she it its they them their someone something what which who whom whose ' +
    'when where why how should would could can will may might must right now just really very please tell explain show ' +
    'give help need want know find get make way best good some any there here this that these those like more most also ' +
    'only not much many whether'
  ).split(' ')
)
/** The words of a question that carry its subject. Pure. */
export function contentWords(q: string): string[] {
  return (
    (
      String(q)
        .toLowerCase()
        .match(/[a-z0-9][a-z0-9'+#.-]*/g) || []
    )
      .map((w) => w.replace(/'s$/, '').replace(/[.]+$/, ''))
      // a number of up to three digits says nothing about a subject ("17 times 23" matched "2022–23 … Volleyball
      // League"); four digits stay, since a year names one ("1066", "1918 flu")
      .filter((w) => w.length > 1 && !FILLER.has(w) && !/^\d{1,3}$/.test(w))
  )
}

// Fraymus Ultimate: a request to make something (a poem, a joke) or to work something out (17 × 23) is not a
// question about a subject, and a library page cannot improve the answer — seen live: "a poem about my cat" was
// given Hemingway's "Cat in the Rain" as a source, "17 times 23" a volleyball league.
const MAKE_REQUEST = new RegExp(
  String.raw`^\s*(?:please\s+|can you\s+|could you\s+)?(?:write|compose|make up|draft|create|generate|invent)\b[\s\S]*\b(?:poems?|haikus?|limericks?|sonnets?|songs?|lyrics|raps?|stor(?:y|ies)|jokes?|riddles?|slogans?|names?)\b`,
  'i'
)
const MATH_WORDS = new Set(
  'times plus minus divided multiplied by over squared cubed root percent sum product difference calculate compute equals x'.split(
    ' '
  )
)
/** Whether a question is worth a library lookup at all (not a request to make or calculate something). Pure. */
export function wantsLibraryLookup(q: string): boolean {
  if (MAKE_REQUEST.test(String(q))) return false
  const words = contentWords(q)
  if (/\d/.test(String(q)) && words.every((w) => MATH_WORDS.has(w))) return false
  return words.length > 0
}
const stem = (w: string) => w.replace(/(ies|es|s)$/, '')
/** How many of the question's content words a title holds (by stem). Pure. */
export function titleOverlap(title: string, words: string[]): number {
  const t = new Set(contentWords(title).map(stem))
  return new Set(words.map(stem).filter((w) => t.has(w))).size
}

/**
 * Among search hits, the one whose title holds the most of the question's content words — at least one, else null.
 * Ties keep the library's own ranking. Pure.
 */
export function pickBest<T extends { title: string }>(
  hits: T[],
  words: string[]
): { h: T; o: number } | null {
  let best: { h: T; o: number } | null = null
  for (const h of hits) {
    const o = titleOverlap(h.title, words)
    if (o >= 1 && (!best || o > best.o)) best = { h, o }
  }
  return best
}
