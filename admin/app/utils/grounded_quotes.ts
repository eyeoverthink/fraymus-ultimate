/**
 * Fraymus Ultimate: grounded quotes. After an answer is written, each cited source is checked against it: a source
 * counts as quoted only when the answer repeats a run of its words or a specific number from it. The sentence of the
 * page that matched is attached to the source as its quote, so the reader can see what the answer took from where.
 * Sources the answer does not use stay listed, marked as consulted only. Nothing is hidden; no model is asked.
 *
 * Why: NOMAD listed every passage the model was shown as a "Source", whether or not the answer used it. In a live test
 * the model answered a dosing question from memory with the NHS page listed beneath it, which reads as the NHS saying
 * so. The rule is the one Chandra-FRAYMUS uses for dreams and facts: a claim is grounded only by a quote found
 * word for word in what it credits. Pure.
 */
import type { ChatSource } from '../../types/chat.js'

const STOP = new Set(
  (
    'a an the and or but if of to in on at by for with from as is are was were be been being it its this that these ' +
    'those there here which who whom whose what when where why how not no can could should would may might will ' +
    'shall do does did done has have had i you he she we they them his her their our your my me us so than then too ' +
    'very just also about into over under up down out more most some any each such only own same other all both ' +
    'few nor per via one'
  ).split(' ')
)

/** Words of a text, lower case; numbers keep their decimal point and lose thousands separators ("4,000" → "4000"). */
export function words(text: string): string[] {
  return (String(text || '').toLowerCase().match(/\d+(?:[.,]\d+)*|[\p{L}]+(?:['’][\p{L}]+)?/gu) ?? []).map((w) =>
    /^\d/.test(w) ? w.replace(/,(?=\d{3}\b)/g, '').replace(/,/g, '.') : w.replace(/’/g, "'")
  )
}

const isNumber = (w: string) => /^\d/.test(w)
/** A number specific enough to count as taken from a page: a decimal, or a whole number of three digits or more. */
const specificNumber = (w: string) => isNumber(w) && (w.includes('.') || w.length >= 3)
/** Measuring units: "15 km" or "40 mg" is specific even with two digits ("24 hours" is not: time is everywhere). */
const UNITS = new Set(
  'km kilometre kilometer kilometres kilometers mi mile miles m metre meter metres meters ft feet foot cm mm mg g kg gram grams ml l litre liter litres liters percent'.split(
    ' '
  )
)
/** The specific numbers of a word list: decimals, long numbers, and numbers followed by a measuring unit. */
export function specificNumbers(ws: string[]): Set<string> {
  const out = new Set<string>()
  ws.forEach((w, i) => {
    if (!isNumber(w)) return
    if (specificNumber(w)) out.add(w)
    else if (UNITS.has(ws[i + 1] ?? '')) out.add(`${w} ${ws[i + 1]}`)
  })
  return out
}
const contentWord = (w: string) => !isNumber(w) && w.length > 2 && !STOP.has(w)

/** Sentences of a passage (headings and list items count as their own sentences). */
export function sentences(text: string): string[] {
  return String(text || '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 12)
}

/** Longest run of words shared, in order, by `a` and `b`; returns its words. */
export function longestSharedRun(a: string[], b: string[]): string[] {
  let best = 0
  let end = 0
  let prev = new Array<number>(b.length + 1).fill(0)
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array<number>(b.length + 1).fill(0)
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] === b[j - 1]) {
        cur[j] = prev[j - 1] + 1
        if (cur[j] > best) {
          best = cur[j]
          end = i
        }
      }
    }
    prev = cur
  }
  return a.slice(end - best, end)
}

/** A run counts as a quote at 5 words or more, at least 3 of them content words. */
export const MIN_RUN_WORDS = 5
export const MIN_RUN_CONTENT = 3
const QUOTE_MAX_CHARS = 280

export type SentenceMatch = { sentence: string; run: string[]; numbers: string[]; grounded: boolean; score: number }

/** How one sentence of a page matches the answer. Numbers the question already contained do not count. */
export function matchSentence(sentence: string, answer: string[], questionNumbers: Set<string>): SentenceMatch {
  const s = words(sentence)
  const run = longestSharedRun(s, answer)
  const runContent = run.filter(contentWord).length
  const answerSet = new Set(answer)
  const answerNumbers = specificNumbers(answer)
  const numbers = [...specificNumbers(s)].filter((n) => answerNumbers.has(n) && !questionNumbers.has(n))
  const sharedContent = new Set(s.filter((w) => contentWord(w) && answerSet.has(w))).size
  const byRun = run.length >= MIN_RUN_WORDS && runContent >= MIN_RUN_CONTENT
  // a specific number with a shared content word in the same sentence is taken from the page
  const byNumber = numbers.length > 0 && sharedContent >= 1
  return {
    sentence,
    run,
    numbers,
    grounded: byRun || byNumber,
    score: runContent * 2 + run.length + numbers.length * 4 + sharedContent * 0.25,
  }
}

const clip = (s: string) => (s.length <= QUOTE_MAX_CHARS ? s : s.slice(0, QUOTE_MAX_CHARS - 1).trimEnd() + '…')

/**
 * The sources with what the answer took from each: `quoted` and the matching sentence as `quote`, or
 * `quoted: false` when the answer repeats nothing from it. Quoted sources come first, otherwise the order is kept.
 */
export function groundSources(
  answer: string,
  question: string,
  docs: Array<{ text: string; metadata?: Record<string, any> }>,
  sources: ChatSource[]
): ChatSource[] {
  const answerWords = words(answer)
  if (!answerWords.length || !sources.length) return sources
  const questionNumbers = specificNumbers(words(question))
  const keyOf = (d: { metadata?: Record<string, any> }) =>
    (d.metadata?.source as string | undefined) ||
    d.metadata?.archive_title ||
    d.metadata?.full_title ||
    d.metadata?.article_title
  const checked = sources.map((src, index) => {
    const key = src.source || src.title
    let best: SentenceMatch | null = null
    for (const doc of docs) {
      if (keyOf(doc) !== key) continue
      for (const sentence of sentences(doc.text)) {
        const m = matchSentence(sentence, answerWords, questionNumbers)
        if (m.grounded && (!best || !best.grounded || m.score > best.score)) best = m
      }
    }
    const out: ChatSource = best?.grounded
      ? { ...src, quoted: true, quote: clip(best.sentence) }
      : { ...src, quoted: false }
    return { out, index }
  })
  return checked
    .sort((a, b) => Number(b.out.quoted) - Number(a.out.quoted) || a.index - b.index)
    .map((c) => c.out)
}
