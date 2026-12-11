/**
 * FRAYMUS Mirror, Agent 3: SVA Gate = Sandbox + permissions + code exec.
 * Nothing runs without a valid signed handoff (HMAC-SHA256 over the canonical handoff, approved, unexpired, nonce
 * used once). Permissions are enforced on the container itself (network none / workspace ro / no workspace), not
 * only by the static guard. Every run, and every rejection, gets a SHA-256 receipt.
 */
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { canon } from '../agent_tools/maestro_skills.js'
import type { ReceiptChain } from './receipts.js'
import { sha256, textItem } from './receipts.js'
import type { Store } from './store.js'

export type Permissions = { read: boolean; write: boolean; network: boolean; browser: boolean; sandbox: true }
export const DEFAULT_PERMISSIONS: Permissions = { read: true, write: false, network: false, browser: false, sandbox: true }
export const HANDOFF_TTL_MS = 15 * 60 * 1000
export const MAX_ATTEMPTS = 3

export function normalizePermissions(p: any): Permissions {
  return {
    read: p?.read === undefined ? DEFAULT_PERMISSIONS.read : p.read === true,
    write: p?.write === true,
    network: p?.network === true,
    browser: p?.browser === true,
    sandbox: true, // cannot be turned off
  }
}

export type Handoff = {
  id: string
  lang: 'bash' | 'python'
  code: string
  permissions: Permissions
  approved: boolean
  approver: string
  issuedAt: string
  nonce: string
  signature?: string
}

/** The handoff key lives in the admin's storage (0600); it is never returned by any endpoint. */
export async function loadKey(dir: string): Promise<Buffer> {
  const f = path.join(dir, 'handoff.key')
  try {
    return Buffer.from((await readFile(f, 'utf8')).trim(), 'hex')
  } catch {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const k = randomBytes(32)
    await writeFile(f, k.toString('hex'), { mode: 0o600, flag: 'wx' }).catch(() => undefined)
    return Buffer.from((await readFile(f, 'utf8')).trim(), 'hex')
  }
}

export const signHandoff = (h: Omit<Handoff, 'signature'>, key: Buffer) =>
  createHmac('sha256', key).update(canon(h)).digest('hex')

export function makeHandoff(
  input: { lang?: string; code?: string; permissions?: any; approved?: boolean; approver?: string },
  key: Buffer,
  now = new Date()
): Handoff {
  const h: Omit<Handoff, 'signature'> = {
    id: randomUUID(),
    lang: input.lang === 'python' ? 'python' : 'bash',
    code: String(input.code ?? ''),
    permissions: normalizePermissions(input.permissions),
    approved: input.approved === true,
    approver: String(input.approver ?? ''),
    issuedAt: now.toISOString(),
    nonce: randomBytes(12).toString('hex'),
  }
  return { ...h, signature: signHandoff(h, key) }
}

/** Pure check of a handoff: why it must be REJECTED, or null. */
export function handoffProblem(h: any, key: Buffer, usedNonces: Set<string>, now = Date.now()): string | null {
  if (!h || typeof h !== 'object') return 'no handoff'
  if (typeof h.signature !== 'string' || !/^[0-9a-f]{64}$/.test(h.signature)) return 'unsigned handoff'
  const { signature, ...rest } = h
  const want = Buffer.from(signHandoff(rest, key), 'hex')
  const got = Buffer.from(signature, 'hex')
  if (want.length !== got.length || !timingSafeEqual(want, got)) return 'bad signature (handoff altered or not signed by this server)'
  if (h.approved !== true || !h.approver) return 'handoff not approved'
  if (h.permissions?.sandbox !== true) return 'sandbox cannot be disabled'
  const age = now - Date.parse(h.issuedAt)
  if (!(age >= 0 && age <= HANDOFF_TTL_MS)) return 'handoff expired'
  if (usedNonces.has(h.nonce)) return 'handoff already used (replay)'
  return null
}

/** Static guard: destructive deletes, path traversal / host paths, and network use without permission. */
export function staticGuard(code: string, perms: Permissions): string[] {
  const hits: string[] = []
  const c = String(code)
  if (/\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|(--recursive\s+--force|--force\s+--recursive))\b/.test(c) || /\brm\s+-r\s+-f\b|\brm\s+-f\s+-r\b/.test(c))
    hits.push('rm -rf')
  if (/shutil\.rmtree\(\s*['"]\/['"]?|\bmkfs\b|\bdd\s+if=.*of=\/dev\//.test(c)) hits.push('destructive filesystem call')
  if (/(^|[\s'"=(/])\.\.\//.test(c) || /\.\.\\/.test(c)) hits.push('path traversal (../)')
  for (const p of ['/etc', '/var/run/docker.sock', '/run/docker.sock', '/proc', '/sys', '/root', '/dev/tcp'])
    if (new RegExp(`(^|[\\s'"=(:])${p.replace(/\//g, '\\/').replace(/\./g, '\\.')}(\\/|\\b|$)`).test(c)) hits.push(`host path ${p}`)
  if (!perms.network) {
    const net = /\b(curl|wget|nc|ncat|netcat|ssh|scp|rsync|ftp|telnet)\b|\bgit\s+(clone|push|fetch|pull)\b|\bpip\d?\s+install\b|\bnpm\s+(i|install|publish)\b|\bimport\s+(socket|requests|urllib|http\.client|httpx|aiohttp)\b|\bfrom\s+(socket|requests|urllib|http|httpx|aiohttp)\b|\burlopen\(|\bfetch\(/
    if (net.test(c)) hits.push('network use without network permission (exfil guard)')
  }
  return hits
}

/** Detect -> repair for the common failures; null when nothing safe to try. */
export function repair(code: string, lang: string, out: { stdout: string; stderr: string; exit: number | null }): { code: string; fix: string } | null {
  const err = `${out.stderr}\n${out.stdout}`
  if (/\r/.test(code)) return { code: code.replace(/\r/g, ''), fix: 'stripped CR line endings' }
  if (/[“”‘’]/.test(code)) return { code: code.replace(/[“”]/g, '"').replace(/[‘’]/g, "'"), fix: 'replaced smart quotes' }
  if (lang === 'bash' && /python: (command )?not found|python: not found/.test(err)) return { code: code.replace(/\bpython\b(?!3)/g, 'python3'), fix: 'python -> python3' }
  if (lang === 'bash' && /pip: (command )?not found/.test(err)) return { code: code.replace(/\bpip\b(?!3)/g, 'python3 -m pip'), fix: 'pip -> python3 -m pip' }
  if (lang === 'python' && /IndentationError: unexpected indent/.test(err)) {
    const lines = code.split('\n')
    const ind = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^\s*/)![0].length))
    if (ind > 0) return { code: lines.map((l) => l.slice(ind)).join('\n'), fix: 'dedented code' }
  }
  if (lang === 'python' && /NameError: name '(true|false|null)' is not defined/.test(err))
    return { code: code.replace(/\btrue\b/g, 'True').replace(/\bfalse\b/g, 'False').replace(/\bnull\b/g, 'None'), fix: 'JSON literals -> Python' }
  return null
}

export type ExecResult = { stdout: string; stderr: string; exit: number | null; timedOut: boolean }
export type Executor = (cmd: string, perms: Permissions) => Promise<ExecResult>

export const commandFor = (lang: string, code: string) =>
  lang === 'python' ? `python3 - <<'FRAYMUS_PY'\n${code}\nFRAYMUS_PY` : code

export class SvaGate {
  private used = new Set<string>()
  constructor(private store: Store, private chain: ReceiptChain, private key: () => Promise<Buffer>, private exec: Executor) {}

  /** Operator approval in the Mirror panel: signs a handoff with the server key. */
  async sign(input: { lang?: string; code?: string; permissions?: any; approved?: boolean; approver?: string }) {
    const h = makeHandoff(input, await this.key())
    const r = await this.chain.append('mirror:sva:handoff_signed', [textItem(h.code)], [], `handoff ${h.id}`, { approved: h.approved, network: h.permissions.network, write: h.permissions.write })
    return { handoff: h, receipt: r.hash }
  }

  private async reject(reason: string, h: any) {
    const r = await this.chain.append('mirror:sva:rejected', [textItem(String(h?.code ?? ''))], [], reason, { handoff: String(h?.id ?? 'none') })
    await this.store.log('sva-gate', { ts: new Date().toISOString(), event: 'REJECTED', reason, handoff: h?.id ?? null, receipt: r.hash })
    return { status: 'REJECTED' as const, reason, receipt: r.hash }
  }

  async run(handoff: any) {
    const problem = handoffProblem(handoff, await this.key(), this.used)
    if (problem) return this.reject(problem, handoff)
    const h = handoff as Handoff
    const guard = staticGuard(h.code, h.permissions)
    if (guard.length) return this.reject(`static guard: ${guard.join('; ')}`, h)
    this.used.add(h.nonce)
    const attempts: Array<{ code_sha256: string; exit: number | null; fix?: string }> = []
    const seen = new Set<string>()
    let code = h.code
    let last: ExecResult = { stdout: '', stderr: '', exit: null, timedOut: false }
    let fix: string | undefined
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      const digest = sha256(code)
      if (seen.has(digest)) break // dedup: never run the same code twice
      seen.add(digest)
      if (i > 0 && staticGuard(code, h.permissions).length) break
      last = await this.exec(commandFor(h.lang, code), h.permissions)
      attempts.push({ code_sha256: digest, exit: last.exit, ...(fix ? { fix } : {}) })
      if (last.exit === 0 && !last.timedOut) break
      const rep = repair(code, h.lang, last)
      if (!rep) break
      code = rep.code
      fix = rep.fix
    }
    const ok = last.exit === 0 && !last.timedOut
    const r = await this.chain.append('mirror:sva:run', [textItem(h.code)], [textItem(last.stdout), textItem(last.stderr)], ok ? 'ok' : 'failed', {
      handoff: h.id, attempts: attempts.length, exit: last.exit ?? -1, network: h.permissions.network, write: h.permissions.write,
    })
    return { status: ok ? ('OK' as const) : ('FAILED' as const), exit: last.exit, timedOut: last.timedOut, stdout: last.stdout.slice(0, 8000), stderr: last.stderr.slice(0, 3000), attempts, receipt: r.hash }
  }
}
