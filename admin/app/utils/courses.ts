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

export type TopicSize = {
  /** resources (videos, exercises, articles…) under the topic */
  resources: number
  /** of those, how many still need downloading */
  toDownload: number
  /** bytes a download would fetch: each missing file counted once (a file shared by two lessons is fetched once) */
  bytes: number
  files: number
  kinds: Record<string, number>
}
export type SizedChild = { id: string; title: string } & TopicSize

const sizeOf = (leaves: Record<string, any>[]): TopicSize => {
  const files = new Map<string, number>()
  const kinds: Record<string, number> = {}
  let toDownload = 0
  for (const n of leaves) {
    kinds[n.kind] = (kinds[n.kind] || 0) + 1
    if (!n.available) toDownload++
    for (const f of n.files || [])
      if (!f.available && f.checksum) files.set(String(f.checksum), Number(f.file_size) || 0)
  }
  let bytes = 0
  for (const b of files.values()) bytes += b
  return { resources: leaves.length, toDownload, bytes, files: files.size, kinds }
}

/**
 * What downloading a topic would fetch, from Kolibri's `contentnode/?descendant_of=<topic>` listing, overall and for
 * each child topic (so the page can show a unit's lessons with their sizes from one request). Checked 2026-12-02
 * against Kolibri's own import calculation (`get_import_export_data`) on four Khan Academy topics: the same file
 * counts and bytes. Pure.
 */
export function topicSize(
  rootId: string,
  descendants: Record<string, any>[]
): TopicSize & { children: SizedChild[] } {
  const byId = new Map(descendants.map((n) => [n.id, n]))
  const leaves = descendants.filter((n) => n.kind !== 'topic')
  // the root's direct child each leaf sits under
  const branchOf = (n: Record<string, any>): string | null => {
    let cur: Record<string, any> | undefined = n
    for (let i = 0; i < 64 && cur; i++) {
      if (cur.parent === rootId) return cur.id
      cur = byId.get(cur.parent)
    }
    return null
  }
  const groups = new Map<string, Record<string, any>[]>()
  for (const l of leaves) {
    const b = branchOf(l)
    if (!b || b === l.id) continue
    if (!groups.has(b)) groups.set(b, [])
    groups.get(b)!.push(l)
  }
  const children = descendants
    .filter((n) => n.kind === 'topic' && n.parent === rootId)
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map((t) => ({ id: t.id, title: tidy(t.title), ...sizeOf(groups.get(t.id) || []) }))
  return { ...sizeOf(leaves), children }
}

/** Free bytes from the last line of `df -Pk <dir>` (POSIX format: 1K-blocks used available …). Pure. */
export function parseDfFree(text: string): number | null {
  const line = String(text || '')
    .trim()
    .split(/\r?\n/)
    .pop()
  const cols = (line || '').trim().split(/\s+/)
  const avail = Number(cols[3])
  return cols.length >= 6 && Number.isFinite(avail) ? avail * 1024 : null
}

/** Space left free after a download, so a course never fills the disk Kolibri shares with everything else. */
export const KEEP_FREE_BYTES = 2e9

export function fitsOnDisk(bytes: number, freeBytes: number | null) {
  if (freeBytes === null) return { fits: true, unknown: true }
  return { fits: bytes + KEEP_FREE_BYTES <= freeBytes, unknown: false }
}

export function formatBytes(n: number): string {
  if (n < 1e6) return `${Math.max(0, Math.round(n / 1e3))} KB`
  if (n < 1e9) return `${(n / 1e6).toFixed(n < 1e8 ? 1 : 0)} MB`
  return `${(n / 1e9).toFixed(1)} GB`
}
