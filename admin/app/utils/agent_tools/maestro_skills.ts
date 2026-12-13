/**
 * Fraymus Ultimate (Maestro): skills, @mentions, read_skill and AGENTS.md, read from the persistent workspace.
 *
 * Clean-room behavioral equivalent of the agent-skill features of Unsloth Studio / Scott-Studio (written from their
 * documented behavior, no code copied), so a skill folder works in both:
 *   - skills are /work/skills/<name>/SKILL.md (lowercase kebab-case name, YAML frontmatter `name` + `description`)
 *   - an explicit `@skill-name` in the LATEST user message loads that SKILL.md into the system prompt BEFORE the
 *     first generation (not dependent on the model calling a tool); mentions inside code, block quotes, quotation
 *     marks, e-mail addresses and URL/path suffixes do not count; unknown names are plain text; an oversized manifest
 *     is refused whole, never truncated; total budget 32 KiB
 *   - read_skill(name) loads any skill on demand
 *   - /work/AGENTS.md (when present) is added to the system prompt, cut at 32 KiB with a note
 * Every successful load is logged in the workspace SHA-256 receipt chain (/work/receipts/chain.jsonl, same format as
 * /work/tools/receipts.py, so `receipts.py verify` checks both).
 *
 * nomad_admin sees the workspace at FRAYMUS_WORKSPACE_ADMIN (default /fraymus-workspace); the sandbox sees it at /work.
 */
import { createHash } from 'node:crypto'
import { appendFile, lstat, readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import type { ToolHandler, ToolResult } from './agent_loop.js'

export const MAX_SKILL_CONTEXT_BYTES = 32 * 1024
export const MAX_AGENTS_MD_BYTES = 32 * 1024
export const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const GENESIS = '0'.repeat(64)

export function adminWorkspace(env: NodeJS.ProcessEnv = process.env): string {
  return (env.FRAYMUS_WORKSPACE_ADMIN || '/fraymus-workspace').replace(/\/+$/, '')
}
const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex')

/** Canonical JSON exactly like Python's json.dumps(sort_keys=True, separators=(",", ":"), ensure_ascii=False). */
export function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`
  if (v && typeof v === 'object')
    return `{${Object.keys(v as object)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canon((v as any)[k])}`)
      .join(',')}}`
  return JSON.stringify(v ?? null)
}

/** Append one receipt to the workspace chain (only when the chain file already exists, owned by the sandbox user). */
export async function appendWorkspaceReceipt(
  action: string,
  inputs: Array<{ path?: string; text?: string; bytes?: number; sha256: string }>,
  note = '',
  meta: Record<string, string | number> = {},
  root = adminWorkspace()
): Promise<{ hash: string; seq: number } | null> {
  const file = path.join(root, 'receipts', 'chain.jsonl')
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch {
    return null
  }
  const lines = text.split('\n').filter((l) => l.trim())
  let prev = GENESIS
  if (lines.length) prev = JSON.parse(lines[lines.length - 1]).hash
  const r: Record<string, unknown> = {
    seq: lines.length,
    ts: new Date().toISOString().slice(0, 19) + '+00:00',
    action,
    inputs,
    outputs: [],
    note,
    meta,
    prev_hash: prev,
  }
  const hash = sha256(canon(r))
  await appendFile(file, canon({ ...r, hash }) + '\n')
  return { hash, seq: lines.length }
}

/** One-line catalog description: first sentence, at most 90 characters (the full text is in list_capabilities / the skill). */
export function shortDescription(text: string, max = 90): string {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim()
  const m = /^(.+?[.!?])(\s|$)/.exec(t)
  const s = m && m[1].length >= 20 ? m[1] : t
  return s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s
}

export type Skill = { name: string; description: string; text: string; sha256: string; bytes: number }

export function parseFrontmatter(text: string): Record<string, string> {
  const meta: Record<string, string> = {}
  // Windows workspace checkouts use CRLF. Normalize only for parsing; receipt hashes use raw bytes.
  text = text.replace(/\r\n/g, '\n')
  if (!text.startsWith('---\n')) return meta
  const end = text.indexOf('\n---', 4)
  if (end < 0) return meta
  for (const line of text.slice(4, end).split('\n')) {
    const m = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line)
    if (m) meta[m[1]] = m[2].trim().replace(/^["']|["']$/g, '')
  }
  return meta
}

/** Read one skill; refuses symlinks, bad names and a frontmatter name that differs from the folder. */
export async function readSkill(name: string, root = adminWorkspace()): Promise<Skill | null> {
  if (!SKILL_NAME_RE.test(name) || name.length > 64) return null
  const file = path.join(root, 'skills', name, 'SKILL.md')
  try {
    const st = await lstat(file)
    if (!st.isFile() || st.size > 1024 * 1024) return null
    const buf = await readFile(file)
    const text = buf.toString('utf8')
    const meta = parseFrontmatter(text)
    if (meta.name && meta.name !== name) return null
    return { name, description: meta.description ?? '', text, sha256: sha256(buf), bytes: buf.length }
  } catch {
    return null
  }
}

export async function listSkills(root = adminWorkspace()): Promise<Skill[]> {
  let names: string[] = []
  try {
    names = (await readdir(path.join(root, 'skills'), { withFileTypes: true }))
      .filter((d) => d.isDirectory() && SKILL_NAME_RE.test(d.name))
      .map((d) => d.name)
      .sort()
  } catch {
    return []
  }
  const out: Skill[] = []
  for (const n of names) {
    const s = await readSkill(n, root)
    if (s) out.push(s)
  }
  return out
}

/**
 * `@skill-name` tokens in one user message, in first-mention order, without duplicates. Ignored: fenced, indented
 * and inline code, block quotes, "double" / “curly” quoted spans, e-mail addresses, and URL/path suffixes (an @ must
 * start the text or follow whitespace or an opening bracket). Optional trailing sentence punctuation is allowed.
 */
export function findSkillMentions(message: string): string[] {
  let t = String(message ?? '').replace(/\r\n?/g, '\n')
  t = t.replace(/(^|\n)(```|~~~)[^\n]*\n[\s\S]*?(\n\2[^\n]*(?=\n|$)|$)/g, '$1')
  t = t
    .split('\n')
    .filter((l) => !/^ {4,}|^\t/.test(l) && !/^\s{0,3}>/.test(l))
    .join('\n')
  t = t.replace(/(`+)[\s\S]*?\1/g, ' ')
  t = t.replace(/(^|[^\w\\])"(?:\\.|[^"\\\n])*"/g, '$1 ').replace(/“[^”\n]*”/g, ' ')
  const out: string[] = []
  const re = /(^|[\s(\[{])@([a-z0-9]+(?:-[a-z0-9]+)*)(?=[.,!?;:)\]}]*(?:\s|$))/g
  for (const m of t.matchAll(re)) if (!out.includes(m[2])) out.push(m[2])
  return out
}

/** /work/AGENTS.md, as Codex / Studio read it: whole file up to 32 KiB, a note when cut; null when absent. */
export async function readAgentsMd(root = adminWorkspace()) {
  const file = path.join(root, 'AGENTS.md')
  try {
    const st = await lstat(file)
    if (!st.isFile()) return null
    const buf = await readFile(file)
    const cut = buf.length > MAX_AGENTS_MD_BYTES
    const text =
      buf.subarray(0, MAX_AGENTS_MD_BYTES).toString('utf8').replace(/\uFFFD$/, '') +
      (cut ? '\n[AGENTS.md truncated at 32 KiB]' : '')
    return { text, sha256: sha256(buf), bytes: buf.length, truncated: cut }
  } catch {
    return null
  }
}

export type MaestroContext = {
  system: string
  loaded: Array<{ name: string; sha256: string; receipt: string | null }>
  refused: Array<{ name: string; reason: string }>
  agentsMd: { sha256: string; bytes: number } | null
}

/** The extra system block for one turn: AGENTS.md, the skill catalog, and every @mentioned skill in full. */
export async function buildMaestroContext(
  latestUserMessage: string,
  root = adminWorkspace(),
  opts: { tools?: readonly string[] } = {}
): Promise<MaestroContext> {
  const ctx: MaestroContext = { system: '', loaded: [], refused: [], agentsMd: null }
  const parts: string[] = []
  const agents = await readAgentsMd(root)
  if (agents) {
    ctx.agentsMd = { sha256: agents.sha256, bytes: agents.bytes }
    parts.push('## MAESTRO WORKSPACE INSTRUCTIONS (/work/AGENTS.md)', agents.text.trim(), '')
  }
  const catalog = await listSkills(root)
  if (catalog.length) {
    parts.push(
      '## MAESTRO SKILLS (/work/skills; load one with read_skill(name), or the user writes @name)',
      ...catalog.map((s) => '- ' + s.name + ': ' + shortDescription(s.description)),
      ''
    )
  }
  if (opts.tools?.length) {
    parts.push(
      '## FINDING SKILLS AND TOOLS',
      'Tools in this chat (call them directly; they are not skills): ' + opts.tools.join(', ') + '.',
      'Only the skills listed above exist. If you are unsure of a name, call list_capabilities (it lists every skill ' +
        'and tool, one line each) instead of guessing; read_skill also resolves common aliases ' +
        '(image-creation -> creative-media) and suggests the closest matches for unknown names.',
      ...(opts.tools.includes('run_shell')
        ? ['After read_skill, DO the task: run the commands from the skill yourself with run_shell. Never just describe them or ask "shall I proceed".']
        : []),
      ''
    )
  }
  let used = 0
  const loadedBlocks: string[] = []
  for (const name of findSkillMentions(latestUserMessage)) {
    const s = catalog.find((c) => c.name === name)
    // unknown @name, or an agent-only skill (user-invocable: false), is plain text
    if (!s || parseFrontmatter(s.text)['user-invocable'] === 'false') continue
    if (used + s.bytes > MAX_SKILL_CONTEXT_BYTES) {
      ctx.refused.push({ name, reason: `over the ${MAX_SKILL_CONTEXT_BYTES / 1024} KiB skill budget` })
      loadedBlocks.push(
        `### @${name}: NOT LOADED (${s.bytes} bytes would exceed the ${MAX_SKILL_CONTEXT_BYTES / 1024} KiB skill budget). Tell the user it was not loaded.`
      )
      continue
    }
    used += s.bytes
    const rec = await appendWorkspaceReceipt(
      'fraymus_load_skill',
      [{ path: `/work/skills/${name}/SKILL.md`, bytes: s.bytes, sha256: s.sha256 }],
      'explicit @mention, loaded before generation',
      {},
      root
    ).catch(() => null)
    ctx.loaded.push({ name, sha256: s.sha256, receipt: rec?.hash ?? null })
    loadedBlocks.push(`### @${name} (sha256 ${s.sha256.slice(0, 16)})`, s.text.trim(), '')
  }
  if (loadedBlocks.length)
    parts.push(
      '## SKILLS THE USER INVOKED FOR THIS MESSAGE (follow them)',
      ...loadedBlocks
    )
  ctx.system = parts.join('\n').trim()
  return ctx
}

export const READ_SKILL_SCHEMA = {
  type: 'function',
  function: {
    name: 'read_skill',
    description:
      "Load one of Maestro's skills (/work/skills/<name>/SKILL.md) in full: step-by-step instructions for a task " +
      '(video, websites, GitHub, installing tools, creating new skills...). Call it before doing a task a skill covers.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Skill name, lowercase kebab-case, e.g. video-creation' } },
      required: ['name'],
    },
  },
} as const

export function readSkillTool(root = adminWorkspace()): ToolHandler {
  return async (args): Promise<ToolResult> => {
    const name = String(args.name ?? '')
      .trim()
      .replace(/^@/, '')
      .toLowerCase()
    const s = await readSkill(name, root)
    if (!s) {
      const all = (await listSkills(root)).map((x) => x.name)
      return {
        ok: false,
        content: `Error: no skill named "${name}". Skills: ${all.join(', ') || '(none)'}.`,
        summary: `no skill ${name}`,
      }
    }
    if (s.bytes > MAX_SKILL_CONTEXT_BYTES)
      return { ok: false, content: `Error: ${name} is ${s.bytes} bytes, over the 32 KiB limit; not loaded.`, summary: `${name} too large` }
    const rec = await appendWorkspaceReceipt(
      'fraymus_read_skill',
      [{ path: `/work/skills/${name}/SKILL.md`, bytes: s.bytes, sha256: s.sha256 }],
      'read_skill tool call',
      {},
      root
    ).catch(() => null)
    return {
      ok: true,
      content: `${s.text}\n\n[skill ${name} sha256 ${s.sha256}${rec ? ` receipt ${rec.hash}` : ''}]`,
      summary: `loaded skill ${name} (sha256 ${s.sha256.slice(0, 12)})`,
    }
  }
}
