/**
 * Fraymus Ultimate: pure rules for answering place questions from the offline maps — which questions are about a
 * place, which names to look up, how a found place is matched and described. Used by PlaceLookupService; kept apart
 * so plain-node unit tests can load them. Ported from Chandra-FRAYMUS map-ground.js / map-tools.js, where the
 * matching rules were set by live mistakes (an organisation matched as a neighbourhood; roads km away listed).
 */

export type PlaceAsk = { kind: 'where' | 'distance' | 'around'; name: string; near: string | null }

const clean = (s: string) =>
  s
    .replace(/[?!.]+$/g, '')
    .replace(/^(the|a|an)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim()

/**
 * The place a question asks about, or null. Recognised shapes:
 * "where is X [in|near Y]", "how far is X from Y", "distance (from|between) X (to|and) Y",
 * "what is (around|near) X", "what's near X", "directions to X from Y". Pure.
 */
export function parsePlaceQuestion(question: string): PlaceAsk | null {
  const q = String(question || '').trim()
  if (q.length < 6 || q.length > 300) return null
  let m = q.match(/\bhow far (?:is|are)\s+(.+?)\s+from\s+(.+?)\s*(?:\?|,|$|\band\b)/i)
  if (m) return { kind: 'distance', name: clean(m[1]), near: clean(m[2]) }
  m = q.match(/\bdistance\s+(?:from|between)\s+(.+?)\s+(?:to|and)\s+(.+?)\s*(?:\?|$)/i)
  if (m) return { kind: 'distance', name: clean(m[2]), near: clean(m[1]) }
  m = q.match(/\bdirections?\s+to\s+(.+?)\s+from\s+(.+?)\s*(?:\?|$)/i)
  if (m) return { kind: 'distance', name: clean(m[1]), near: clean(m[2]) }
  m = q.match(/\bwhat(?:'s|\s+is|\s+are)?\s+(?:around|near|close to|nearby)\s+(.+?)\s*(?:\?|$)/i)
  if (m) {
    // "what's around Old Town near Edinburgh" — the place, then where to look for it (seen live: not split before)
    const parts = m[1].match(/^(.+?)\s+(?:in|near|by)\s+(.+)$/i)
    return parts
      ? { kind: 'around', name: clean(parts[1]), near: clean(parts[2]) }
      : { kind: 'around', name: clean(m[1]), near: null }
  }
  m = q.match(/\bwhere(?:'s|\s+is|\s+are)\s+(.+?)(?:\s+(?:in|near|by)\s+(.+?))?\s*(?:\?|$)/i)
  if (m) {
    const name = clean(m[1])
    // "where is the nearest hospital" is a search, not a named place
    if (/^(nearest|closest|a|an|some|my|our|your|it|this|that)\b/i.test(name)) return null
    return { kind: 'where', name, near: m[2] ? clean(m[2]) : null }
  }
  return null
}

/** Names compared: lower case, no accents, no "the", no punctuation. Pure. */
export const normName = (s: string) =>
  String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\bthe\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

export type NamedPlace = { name: string; kind: string; lat: number; lon: number }
/**
 * A name among the map's names: the same; or (two words or more) a map name that adds words to it
 * ("Princes Street Gardens" ⇐ "West Princes Street Gardens"). Words are compared whole. Pure.
 */
export function matchName<T extends { name: string }>(name: string, names: T[]): T | null {
  const n = normName(name)
  if (!n) return null
  const exact = names.find((m) => normName(m.name) === n)
  if (exact) return exact
  if (n.split(' ').length < 2) return null
  return (
    names.find((m) => {
      const mn = normName(m.name)
      return mn.split(' ').length >= 2 && ` ${mn} `.includes(` ${n} `)
    }) || null
  )
}

const KM_PER_DEG = 111.32
/** Distance and compass direction from a to b, e.g. "7.7 km S". Pure. */
export function bearing(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const e = (b.lon - a.lon) * KM_PER_DEG * Math.cos((a.lat * Math.PI) / 180)
  const n = (b.lat - a.lat) * KM_PER_DEG
  const km = Math.hypot(e, n)
  if (km < 0.05) return { km: 0, text: 'here' }
  const dirs = [
    'N',
    'NNE',
    'NE',
    'ENE',
    'E',
    'ESE',
    'SE',
    'SSE',
    'S',
    'SSW',
    'SW',
    'WSW',
    'W',
    'WNW',
    'NW',
    'NNW',
  ]
  const deg = ((Math.atan2(e, n) * 180) / Math.PI + 360) % 360
  return {
    km: Math.round(km * 10) / 10,
    text: `${km.toFixed(1)} km ${dirs[Math.round(deg / 22.5) % 16]}`,
  }
}

const KIND_WORDS: Record<string, string> = {
  locality: 'town',
  neighbourhood: 'neighbourhood',
  macrohood: 'district',
  peak: 'peak',
  park: 'park',
  attraction: 'landmark',
  castle: 'castle',
  station: 'station',
}
/**
 * Kinds worth naming as "nearby": places people navigate by. Seen live: unfiltered, the list around Bell Rock was car
 * parks, hotels and a hardware shop. Pure.
 */
export const LANDMARK_KINDS = new Set([
  'locality',
  'neighbourhood',
  'macrohood',
  'hamlet',
  'village',
  'suburb',
  'peak',
  'volcano',
  'park',
  'nature_reserve',
  'national_park',
  'attraction',
  'castle',
  'monument',
  'memorial',
  'museum',
  'viewpoint',
  'beach',
  'station',
  'aerodrome',
  'airport',
  'hospital',
  'university',
  'stadium',
  'lighthouse',
  'ruins',
  'archaeological_site',
  'place_of_worship',
  'cathedral',
  'church',
  'water',
  'lake',
  'bay',
  'cape',
  'island',
  'waterfall',
  'garden',
  'zoo',
  'theatre',
])
const kindWord = (k: string) => KIND_WORDS[k] || k.replace(/_/g, ' ')

/** What the assistant is given about a found place, in plain sentences it can quote. Pure. */
export function describePlace(
  found: NamedPlace & { source: string },
  from: { name: string; lat: number; lon: number } | null,
  nearby: NamedPlace[]
): string {
  const lines = [
    `${found.name} is a ${kindWord(found.kind)} at latitude ${found.lat.toFixed(5)}, longitude ${found.lon.toFixed(5)} (${found.source}).`,
  ]
  if (from) {
    const b = bearing(from, found)
    lines.push(
      b.km === 0
        ? `It is at ${from.name}.`
        : `It is ${b.text} of ${from.name} (straight-line distance; roads are longer).`
    )
  }
  const near = nearby
    .filter((p) => normName(p.name) !== normName(found.name) && LANDMARK_KINDS.has(p.kind))
    .map((p) => ({ p, b: bearing(found, p) }))
    .filter((x) => x.b.km > 0 && x.b.km <= 5)
    .sort((a, b) => a.b.km - b.b.km)
    .slice(0, 8)
  if (near.length)
    lines.push(
      `Named places nearby: ${near.map((x) => `${x.p.name} (${kindWord(x.p.kind)}, ${x.b.text})`).join('; ')}.`
    )
  return lines.join(' ')
}
