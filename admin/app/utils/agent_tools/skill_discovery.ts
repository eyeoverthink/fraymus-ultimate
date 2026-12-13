/**
 * Fraymus Ultimate (Maestro): skill and tool discovery.
 *
 * Maestro used to ask read_skill for names that do not exist ("tool-discovery", "image-creation") and dead-end. This
 * module gives it one place to look and a forgiving lookup:
 *   - list_capabilities(query?): every skill (read from the real SKILL.md files, so a new skill shows up with no
 *     extra step) and every tool offered in this chat (read from the chat's real tool schemas), one line each
 *   - aliases: common names that resolve to a real skill (image-creation -> creative-media) or to the listing
 *   - closest-match suggestions, by name and description, for any name that is still unknown
 *   - read_skill wrapped so it uses all of the above instead of a bare "no skill named"
 * Discovery only: nothing here changes what a tool does or which tools a chat is offered.
 */
import type { ToolHandler, ToolResult } from './agent_loop.js'
import { AGENT_TOOL_SCHEMAS } from './registry.js'
import { adminWorkspace, listSkills, readSkillTool } from './maestro_skills.js'

export const LIST_CAPABILITIES = 'list_capabilities'

/** Alias (normalized kebab-case) -> real skill name, or LIST_CAPABILITIES for the listing itself. */
export const CAPABILITY_ALIASES: Readonly<Record<string, string>> = {
  // discovery
  'tool-discovery': LIST_CAPABILITIES,
  'skill-discovery': LIST_CAPABILITIES,
  'list-capabilities': LIST_CAPABILITIES,
  'capabilities': LIST_CAPABILITIES,
  'list-skills': LIST_CAPABILITIES,
  'list-tools': LIST_CAPABILITIES,
  'skills': LIST_CAPABILITIES,
  'tools': LIST_CAPABILITIES,
  'discover-tools': LIST_CAPABILITIES,
  'help': LIST_CAPABILITIES,
  // images, speech, media
  'image-creation': 'creative-media',
  'image-generation': 'creative-media',
  'image-gen': 'creative-media',
  'images': 'creative-media',
  'create-image': 'creative-media',
  'make-image': 'creative-media',
  'comfyui': 'creative-media',
  'text-to-speech': 'creative-media',
  'tts': 'creative-media',
  'voice': 'creative-media',
  'video': 'video-creation',
  'video-editing': 'video-creation',
  'make-video': 'video-creation',
  'video-generation': 'cinema-director',
  'storyboard': 'cinema-director',
  'shot-list': 'cinema-director',
  // everything else
  'website': 'web-builder',
  'web-development': 'web-builder',
  'github': 'github-ops',
  'git': 'github-ops',
  'memory': 'hindsight-memory',
  'research': 'deep-research-crawl4ai',
  'web-research': 'deep-research-crawl4ai',
  'debugging': 'systematic-debugging',
  'testing': 'tdd-and-verification',
  'install': 'self-install',
  'create-skill': 'skill-creator',
  'new-skill': 'skill-creator',
  'fine-tuning': 'training-unsloth',
  'training': 'training-unsloth',
  'documents': 'local-documents',
  'dashboard': 'canvas-dashboards',
  'scheduling': 'routines-and-watchers',
  'security': 'security-hygiene',
}

/** Hidden tool-name aliases for the listing (a model that calls tool_discovery(...) directly gets the list). */
export const LIST_TOOL_ALIASES = ['tool_discovery', 'list_tools', 'list_skills', 'skill_discovery'] as const

/** Does a skill's text contain commands to run (python3 /work/tools/x.py, ffmpeg ..., git ...)? */
export function skillHasCommands(text: string): boolean {
  return /(^|\n)[ \t]*(\$ )?(python3?|ffmpeg|ffprobe|npm|npx|node|git|gh|bash|sh|curl|vercel|pip3?|echo)[ \t]+\S/.test(String(text ?? ''))
}

/**
 * The line put at the TOP of a loaded skill (the head survives context trimming): which tool carries out the skill's
 * commands, and to act rather than describe. A small model that reads a skill and then explains it instead of doing
 * it is the failure this prevents. Names a tool only when this chat really has it.
 */
export function skillActionHint(skillText: string, toolNames: readonly string[]): string {
  if (!skillHasCommands(skillText)) return ''
  if (toolNames.includes('run_shell'))
    return (
      '[DO THIS NOW, do not describe it: run the skill\'s commands yourself with run_shell(command) (sandbox; /work is ' +
      'the workspace). Fill any missing value with a sensible default, call run_shell with the COMPLETE command ' +
      'including every --option, check the result (ls, ffprobe), then report the real output and file path. Ask the ' +
      'user only when something essential is missing; never ask "shall I proceed".]\n\n'
    )
  return (
    '[This skill\'s commands need a shell, and this chat has no run_shell tool. Do NOT claim you ran them. Tell the ' +
    'user to turn on "Let the assistant run shell commands" in Settings > Models, then ask again.]\n\n'
  )
}

export type CapabilityEntry = { name: string; kind: 'skill' | 'tool'; description: string }
export type ToolSchemaLike = { function: { name: string; description?: string } }

export function normalizeCapabilityName(raw: unknown): string {
  return String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/^@/, '')
    .replace(/^(\/work|\/workspace|\/fraymus-workspace)?\/?skills\//, '')
    .replace(/\/skill\.md$/, '')
    .replace(/^(functions|function|tools|tool|default_api)[.:]/, '')
    .replace(/[_\s.\/]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
}

/** First sentence, at most 140 characters, on one line. */
export function oneLine(text: string, max = 140): string {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim()
  const m = /^(.+?[.!?])(\s|$)/.exec(t)
  const s = m && m[1].length >= 20 ? m[1] : t
  return s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s
}

export type Resolution =
  | { kind: 'skill'; name: string; via: 'exact' | 'alias' }
  | { kind: 'tool'; name: string }
  | { kind: 'list'; via: 'alias' }
  | { kind: 'unknown'; name: string }

/** Resolve a requested skill name against the real skills, the offered tools and the aliases. */
export function resolveCapability(raw: unknown, skills: readonly string[], tools: readonly string[]): Resolution {
  const n = normalizeCapabilityName(raw)
  if (skills.includes(n)) return { kind: 'skill', name: n, via: 'exact' }
  const asTool = n.replace(/-/g, '_')
  if (asTool === LIST_CAPABILITIES || (LIST_TOOL_ALIASES as readonly string[]).includes(asTool))
    return { kind: 'list', via: 'alias' }
  if (tools.includes(asTool)) return { kind: 'tool', name: asTool }
  const target = CAPABILITY_ALIASES[n]
  if (target === LIST_CAPABILITIES) return { kind: 'list', via: 'alias' }
  if (target && skills.includes(target)) return { kind: 'skill', name: target, via: 'alias' }
  return { kind: 'unknown', name: n }
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++)
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[b.length]
}

const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'your', 'this', 'that', 'skill', 'tool', 'tools', 'make', 'use'])
const words = (s: string) =>
  String(s ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !STOP.has(w))
const stem = (w: string) => w.slice(0, Math.min(5, w.length))

function nameSimilarity(q: string, name: string): number {
  const a = q.replace(/_/g, '-')
  const b = name.replace(/_/g, '-')
  if (!a || !b) return 0
  let s = 1 - levenshtein(a, b) / Math.max(a.length, b.length)
  if (a.length >= 4 && (b.includes(a) || a.includes(b))) s = Math.max(s, 0.75)
  return s
}

function wordOverlap(q: string, entry: CapabilityEntry): number {
  const qw = words(q)
  if (!qw.length) return 0
  const have = new Set(words(entry.name + ' ' + entry.description).map(stem))
  return qw.filter((w) => have.has(stem(w))).length / qw.length
}

export type Suggestion = CapabilityEntry & { score: number; via?: string }

/** Closest skills and tools to an unknown name, by name similarity, alias names and description words. */
export function suggestCapabilities(raw: unknown, entries: readonly CapabilityEntry[], limit = 3): Suggestion[] {
  const q = normalizeCapabilityName(raw)
  if (!q) return []
  const best = new Map<string, Suggestion>()
  const offer = (e: CapabilityEntry, score: number, via?: string) => {
    const key = e.kind + ':' + e.name
    const cur = best.get(key)
    if (!cur || score > cur.score) best.set(key, { ...e, score, ...(via ? { via } : {}) })
  }
  for (const e of entries) offer(e, Math.max(nameSimilarity(q, e.name), 0.7 * wordOverlap(q, e)))
  for (const [alias, target] of Object.entries(CAPABILITY_ALIASES)) {
    const e =
      target === LIST_CAPABILITIES
        ? entries.find((x) => x.kind === 'tool' && x.name === LIST_CAPABILITIES)
        : entries.find((x) => x.kind === 'skill' && x.name === target)
    if (e) offer(e, nameSimilarity(q, alias) * 0.98, alias)
  }
  return [...best.values()]
    .filter((s) => s.score >= 0.4)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, limit)
}

export type DiscoveryOptions = {
  root?: string
  /** the tool schemas offered in this chat; read at call time so tools added later are included */
  schemas: () => readonly ToolSchemaLike[]
}

/** The real skills (SKILL.md files) and the tools offered in this chat, one line each. */
export async function capabilityEntries(opts: DiscoveryOptions): Promise<CapabilityEntry[]> {
  const skills = await listSkills(opts.root ?? adminWorkspace())
  const seen = new Set<string>()
  const tools: CapabilityEntry[] = []
  for (const s of opts.schemas()) {
    const name = s?.function?.name
    if (!name || seen.has(name)) continue
    seen.add(name)
    tools.push({ name, kind: 'tool', description: oneLine(s.function.description ?? '') })
  }
  return [
    ...skills.map((s) => ({ name: s.name, kind: 'skill' as const, description: oneLine(s.description) })),
    ...tools.sort((a, b) => a.name.localeCompare(b.name)),
  ]
}

/** The text list_capabilities returns. */
export function formatCapabilities(entries: readonly CapabilityEntry[], query = ''): string {
  let shown = entries
  const q = normalizeCapabilityName(query)
  let head = ''
  if (q) {
    const hits = suggestCapabilities(q, entries, 8)
    if (hits.length) {
      shown = hits
      head = 'Matches for "' + q + '" (best first):'
    } else head = 'Nothing matched "' + q + '"; here is everything.'
  }
  const skills = shown.filter((e) => e.kind === 'skill')
  const tools = shown.filter((e) => e.kind === 'tool')
  const out: string[] = []
  if (head) out.push(head, '')
  out.push('SKILLS (' + skills.length + ') - instructions; load one with read_skill(name):')
  out.push(...(skills.length ? skills.map((s) => '- ' + s.name + ': ' + s.description) : ['- (none)']))
  out.push('', 'TOOLS IN THIS CHAT (' + tools.length + ') - call these directly; they are not skills:')
  out.push(...(tools.length ? tools.map((t) => '- ' + t.name + ': ' + t.description) : ['- (none)']))
  if (tools.some((t) => t.name === 'run_shell'))
    out.push('', 'To carry out a skill\'s commands (python3 /work/tools/..., ffmpeg ...) call run_shell(command) yourself.')
  if (!q) {
    const offered = new Set(entries.filter((e) => e.kind === 'tool').map((e) => e.name))
    const off = AGENT_TOOL_SCHEMAS.map((s) => s.function.name).filter((n) => !offered.has(n))
    if (off.length) out.push('', 'Built in but not enabled in this chat: ' + off.join(', ') + '.')
    out.push(
      '',
      'Aliases read_skill accepts: image-creation/image-generation -> creative-media, video -> video-creation, ' +
        'video-generation -> cinema-director, tool-discovery -> this list. Unknown names get the closest matches.'
    )
  }
  return out.join('\n')
}

export const LIST_CAPABILITIES_SCHEMA = {
  type: 'function',
  function: {
    name: LIST_CAPABILITIES,
    description:
      'List every skill and every tool you have, one line each (also answers "tool-discovery"). Call it when you ' +
      'are not sure a skill or tool exists or what it is called, before guessing a name. Optional query narrows it.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional. What you want to do, e.g. "images" or "video"; best matches first.' },
      },
    },
  },
} as const

export function listCapabilitiesTool(opts: DiscoveryOptions): ToolHandler {
  return async (args): Promise<ToolResult> => {
    const entries = await capabilityEntries(opts)
    const query = typeof args?.query === 'string' ? args.query : ''
    const skills = entries.filter((e) => e.kind === 'skill').length
    return {
      ok: true,
      content: formatCapabilities(entries, query),
      summary: 'listed ' + skills + ' skills and ' + (entries.length - skills) + ' tools' + (query ? ' for "' + query + '"' : ''),
    }
  }
}

/** read_skill with aliases, tool-name hints and closest-match suggestions; real skills load exactly as before. */
export function discoveringReadSkillTool(opts: DiscoveryOptions): ToolHandler {
  const root = opts.root ?? adminWorkspace()
  const load = readSkillTool(root)
  const list = listCapabilitiesTool(opts)
  return async (args, ctx): Promise<ToolResult> => {
    const asked = String(args?.name ?? '').trim()
    const entries = await capabilityEntries(opts)
    const r = resolveCapability(
      asked,
      entries.filter((e) => e.kind === 'skill').map((e) => e.name),
      entries.filter((e) => e.kind === 'tool').map((e) => e.name)
    )
    if (r.kind === 'skill') {
      const res = await load({ ...args, name: r.name }, ctx)
      if (!res.ok) return res
      const hint = skillActionHint(res.content, entries.filter((e) => e.kind === 'tool').map((e) => e.name))
      const alias = r.via === 'alias' ? '["' + asked + '" is an alias: loaded skill ' + r.name + ']\n' : ''
      return {
        ...res,
        content: alias + hint + res.content,
        summary: res.summary + (r.via === 'alias' ? ' (alias ' + asked + ')' : ''),
      }
    }
    if (r.kind === 'list') {
      const res = await list({}, ctx)
      return { ...res, content: '["' + asked + '" is not a skill; it means the capability list]\n\n' + res.content }
    }
    if (r.kind === 'tool') {
      const t = entries.find((e) => e.kind === 'tool' && e.name === r.name)
      return {
        ok: true,
        content: r.name + ' is a tool, not a skill: call ' + r.name + '(...) directly. ' + (t?.description ?? ''),
        summary: r.name + ' is a tool',
      }
    }
    const hits = suggestCapabilities(asked, entries, 3)
    const lines = hits.map(
      (h) => '- ' + h.name + ' (' + h.kind + (h.kind === 'skill' ? ', read_skill("' + h.name + '")' : ', call it directly') + '): ' + h.description
    )
    return {
      ok: false,
      content:
        'No skill or tool named "' + (r.name || asked) + '".' +
        (hits.length ? ' Closest matches:\n' + lines.join('\n') : ' Nothing close.') +
        '\nCall list_capabilities to see every skill and tool.',
      summary: 'no skill ' + (r.name || asked) + (hits.length ? '; suggested ' + hits.map((h) => h.name).join(', ') : ''),
    }
  }
}

/**
 * Wire discovery into a chat: read_skill (forgiving), list_capabilities, and (optionally) hidden tool-name aliases
 * for the listing. Schemas are read lazily, so tools added to the chat afterwards are listed too.
 */
export function addDiscoveryTools(
  tools: Record<string, ToolHandler>,
  schemas: unknown[],
  opts: { root?: string; hiddenAliases?: boolean } = {}
) {
  const d: DiscoveryOptions = { root: opts.root, schemas: () => schemas as ToolSchemaLike[] }
  tools.read_skill = discoveringReadSkillTool(d)
  tools[LIST_CAPABILITIES] = listCapabilitiesTool(d)
  if (opts.hiddenAliases) for (const a of LIST_TOOL_ALIASES) tools[a] = tools[LIST_CAPABILITIES]
}
