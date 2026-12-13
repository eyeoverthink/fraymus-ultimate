/**
 * Fraymus Ultimate (Maestro): copy NEW seed skills into the live workspace at startup.
 *
 * The image carries the repo's install/sandbox/workspace/skills at FRAYMUS_SKILL_SEED_DIR (default
 * /opt/fraymus-seed/skills). A seed skill folder is copied only when the live workspace has no folder of that name:
 * existing skills (including ones the user edited) are never overwritten, and nothing is ever deleted. For each
 * skill it copies, a row is appended to the live skills/README.md table when that README has no row for it yet (the
 * rest of the README is left exactly as it is). Copied files get the owner of the live skills folder (the sandbox
 * user), so the sandbox can still edit them. FRAYMUS_SKILL_SEED=0 turns this off.
 */
import { chown, cp, lstat, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { SKILL_NAME_RE, adminWorkspace, parseFrontmatter } from './maestro_skills.js'
import { oneLine } from './skill_discovery.js'

export type SeedSyncResult = { copied: string[]; kept: number; readmeRows: string[]; skippedReason?: string }

async function chownTree(p: string, uid: number, gid: number): Promise<void> {
  await chown(p, uid, gid)
  const st = await lstat(p)
  if (st.isDirectory()) for (const e of await readdir(p)) await chownTree(path.join(p, e), uid, gid)
}

const README_ROW = /^\| \[([a-z0-9-]+)\]\(\1\/SKILL\.md\) \|/

/** Append table rows for the given skills to README text (after the last skill row); unchanged when all present. */
export function addReadmeRows(readme: string, rows: Array<{ name: string; description: string }>): { text: string; added: string[] } {
  const lines = readme.split('\n')
  const present = new Set(lines.map((l) => README_ROW.exec(l)?.[1]).filter(Boolean) as string[])
  const missing = rows.filter((r) => !present.has(r.name))
  if (!missing.length) return { text: readme, added: [] }
  let at = -1
  lines.forEach((l, i) => {
    if (README_ROW.test(l)) at = i
  })
  const newRows = missing.map((r) => '| [' + r.name + '](' + r.name + '/SKILL.md) | ' + oneLine(r.description, 200).replace(/\|/g, '\\|') + ' |')
  if (at < 0) lines.push('', '| Skill | What it does |', '|---|---|', ...newRows)
  else lines.splice(at + 1, 0, ...newRows)
  return { text: lines.join('\n'), added: missing.map((r) => r.name) }
}

export async function syncSeedSkills(
  seedDir = process.env.FRAYMUS_SKILL_SEED_DIR || '/opt/fraymus-seed/skills',
  root = adminWorkspace()
): Promise<SeedSyncResult> {
  const res: SeedSyncResult = { copied: [], kept: 0, readmeRows: [] }
  if (process.env.FRAYMUS_SKILL_SEED === '0') return { ...res, skippedReason: 'FRAYMUS_SKILL_SEED=0' }
  const live = path.join(root, 'skills')
  let liveStat
  try {
    liveStat = await stat(live)
    if (!liveStat.isDirectory()) return { ...res, skippedReason: 'no live skills folder' }
    await stat(seedDir)
  } catch {
    return { ...res, skippedReason: 'no live skills folder or no seed folder' }
  }
  const copiedMeta: Array<{ name: string; description: string }> = []
  for (const d of await readdir(seedDir, { withFileTypes: true })) {
    if (!d.isDirectory() || !SKILL_NAME_RE.test(d.name)) continue
    const src = path.join(seedDir, d.name)
    let text: string
    try {
      const f = await lstat(path.join(src, 'SKILL.md'))
      if (!f.isFile()) continue
      text = await readFile(path.join(src, 'SKILL.md'), 'utf8')
    } catch {
      continue
    }
    const dest = path.join(live, d.name)
    try {
      await lstat(dest)
      res.kept++
      continue // anything already there (folder, file or link) is the user's: never overwrite
    } catch {}
    await cp(src, dest, { recursive: true, force: false, errorOnExist: true, dereference: false })
    if (typeof process.getuid === 'function' && process.getuid() === 0)
      await chownTree(dest, liveStat.uid, liveStat.gid).catch(() => {})
    res.copied.push(d.name)
    copiedMeta.push({ name: d.name, description: parseFrontmatter(text).description ?? '' })
  }
  if (copiedMeta.length) {
    const readmePath = path.join(live, 'README.md')
    let readme: string | null = null
    try {
      if ((await lstat(readmePath)).isFile()) readme = await readFile(readmePath, 'utf8')
    } catch {}
    if (readme !== null) {
      const { text, added } = addReadmeRows(readme, copiedMeta)
      if (added.length) {
        const st = await stat(readmePath)
        const tmp = readmePath + '.tmp-' + process.pid
        await writeFile(tmp, text, { mode: st.mode & 0o777 })
        if (typeof process.getuid === 'function' && process.getuid() === 0) await chown(tmp, st.uid, st.gid).catch(() => {})
        await rename(tmp, readmePath)
        res.readmeRows = added
      }
    }
  }
  return res
}
