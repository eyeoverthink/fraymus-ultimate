/**
 * Fraymus Ultimate: pure rules for the Courses page — add a Kolibri course's outline without its videos, browse and
 * search every lesson, and download one lesson's content when wanted. Kept apart from CoursesService so plain-node
 * unit tests can load them.
 *
 * Why outlines: a course's whole content can be huge (Khan Academy English – US: 67.8 GB, 27,701 resources), but
 * its outline — topics, titles, the teachers' descriptions — is a small database (120 MB for that course, measured
 * 2026-12-01). Kolibri hides lessons whose files are not on the device; its API shows the whole outline with
 * `no_available_filtering=true`.
 */

export const NODE_ID = /^[0-9a-f]{32}$/
export const isNodeId = (s: unknown): s is string => typeof s === 'string' && NODE_ID.test(s)

/** `kolibri manage` argument lists, so no shell ever sees a user-supplied string. Ids are checked first. Pure. */
export function importOutlineCmd(channelId: string): string[] {
  if (!isNodeId(channelId)) throw new Error('a channel id is 32 hex characters')
  return ['kolibri', 'manage', 'importchannel', 'network', channelId]
}
export function importLessonCmd(channelId: string, nodeId: string): string[] {
  if (!isNodeId(channelId) || !isNodeId(nodeId))
    throw new Error('channel and lesson ids are 32 hex characters')
  // the option goes before the subcommand (Kolibri 0.19: "importcontent --node_ids <ids> network <channel>";
  // after it, argparse refuses it — seen live)
  return ['kolibri', 'manage', 'importcontent', '--node_ids', nodeId, 'network', channelId]
}

export type CatalogChannel = {
  id: string
  name: string
  language: string | null
  sizeGB: number
  resources: number
  description: string
}
/** Kolibri Studio's public channel list → what the Courses page shows. Pure. */
export function parseCatalog(body: unknown): CatalogChannel[] {
  if (!Array.isArray(body)) return []
  return body
    .filter((c): c is Record<string, any> => !!c && isNodeId(c.id))
    .map((c) => ({
      id: c.id,
      name: String(c.name || '').trim(),
      language: c.language ?? null,
      sizeGB: Math.round(((Number(c.published_size) || 0) / 1e9) * 100) / 100,
      resources: Number(c.total_resource_count) || 0,
      description: String(c.description || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 300),
    }))
    .sort((a, b) => b.resources - a.resources)
}

const BOILERPLATE =
  /practice questions|check your understanding|apply your understanding|test your (knowledge|understanding)|quiz|unit test/i
const LEAF = new Set(['video', 'document', 'html5', 'audio', 'slideshow', 'exercise'])
const tidy = (s: unknown) =>
  String(s ?? '')
    .replace(/\s+/g, ' ')
    .trim()

export type Lesson = {
  id: string
  title: string
  path: string[]
  description: string
  items: { kind: string; title: string; description: string; onDevice: boolean }[]
  onDevice: number
}
/** A topic and its children from Kolibri's API → a lesson outline; practice-set boilerplate dropped. Pure. */
export function lessonOf(node: Record<string, any>, children: Record<string, any>[]): Lesson {
  const items = children
    .filter(
      (c) =>
        LEAF.has(c.kind) &&
        !(c.kind === 'exercise' && BOILERPLATE.test(`${c.title} ${c.description}`))
    )
    .map((c) => ({
      kind: String(c.kind),
      title: tidy(c.title),
      description: tidy(c.description).slice(0, 600),
      onDevice: !!c.available,
    }))
  return {
    id: node.id,
    title: tidy(node.title),
    path: (node.ancestors || []).map((a: any) => tidy(a.title)).filter(Boolean),
    description: tidy(node.description).slice(0, 800),
    items,
    onDevice: items.filter((i) => i.onDevice).length,
  }
}

const stems = (s: string) =>
  (s.toLowerCase().match(/[a-z0-9]+/g) || [])
    .filter((w) => w.length > 2 && !['the', 'and', 'for', 'with'].includes(w))
    .map((w) => w.replace(/(ies|es|s)$/, ''))
/**
 * Lessons for a query from Kolibri's search results: topic hits, then the topic a leaf hit belongs to; a lesson
 * whose title names the subject first, then the more specific (deeper). Kolibri also returns the units above a hit
 * ("Middle school biology" for photosynthesis), which this puts last. Pure.
 */
export function rankLessons(results: Record<string, any>[], query: string, limit = 12) {
  const out = new Map<string, { id: string; title: string; path: string[] }>()
  for (const n of results)
    if (n.kind === 'topic' && isNodeId(n.id))
      out.set(n.id, {
        id: n.id,
        title: tidy(n.title),
        path: (n.ancestors || []).map((a: any) => tidy(a.title)),
      })
  for (const n of results) {
    if (n.kind === 'topic' || !isNodeId(n.parent) || out.has(n.parent)) continue
    const anc = n.ancestors || []
    const parent = anc[anc.length - 1]
    if (parent?.id === n.parent)
      out.set(parent.id, {
        id: parent.id,
        title: tidy(parent.title),
        path: anc.slice(0, -1).map((a: any) => tidy(a.title)),
      })
  }
  const q = new Set(stems(query))
  const hits = (t: string) => stems(t).filter((w) => q.has(w)).length
  return [...out.values()]
    .sort((a, b) => hits(b.title) - hits(a.title) || b.path.length - a.path.length)
    .slice(0, limit)
}
