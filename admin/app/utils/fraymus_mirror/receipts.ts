/**
 * FRAYMUS Mirror: Receipts = hash-chained SHA-256, the SAME chain and format as /work/tools/receipts.py
 * (/work/receipts/chain.jsonl), so `receipts.py verify` checks everything the mirror logs.
 */
import { createHash } from 'node:crypto'
import { appendFile, readFile } from 'node:fs/promises'
import path from 'node:path'
import { adminWorkspace, canon } from '../agent_tools/maestro_skills.js'

export const GENESIS = '0'.repeat(64)
export const sha256 = (s: string | Buffer | Uint8Array) => createHash('sha256').update(s).digest('hex')
export type Item = { path?: string; text?: string; bytes?: number; sha256: string }
export type Receipt = {
  seq: number
  ts: string
  action: string
  inputs: Item[]
  outputs: Item[]
  note: string
  meta: Record<string, string | number | boolean>
  prev_hash: string
  hash: string
}

export const textItem = (t: string): Item => ({ text: t.slice(0, 200), sha256: sha256(t) })
export const dataItem = (label: string, data: string | Buffer | Uint8Array): Item => ({
  path: label,
  bytes: Buffer.byteLength(data as any),
  sha256: sha256(data),
})

/** Pure: verify chain lines. Returns { ok, count, head } or the first bad line. */
export function verifyChain(lines: string[]): { ok: boolean; count: number; head: string; badLine?: number; reason?: string } {
  let prev = GENESIS
  const rows = lines.filter((l) => l.trim())
  for (const [i, line] of rows.entries()) {
    let r: any
    try {
      r = JSON.parse(line)
    } catch {
      return { ok: false, count: i, head: prev, badLine: i, reason: 'not JSON' }
    }
    const { hash, ...rest } = r
    if (rest.prev_hash !== prev) return { ok: false, count: i, head: prev, badLine: i, reason: 'prev_hash mismatch' }
    // Python writes floats like 0.0 that JS re-serializes as 0, so first check the exact bytes on disk minus the hash member
    const raw = typeof hash === 'string' ? line.trim().replace(`"hash":"${hash}",`, '') : ''
    if (sha256(raw) !== hash && sha256(canon(rest)) !== hash) return { ok: false, count: i, head: prev, badLine: i, reason: 'hash mismatch (edited)' }
    prev = hash
  }
  return { ok: true, count: rows.length, head: prev }
}

export class ReceiptChain {
  private tail: Promise<unknown> = Promise.resolve()
  constructor(readonly file = path.join(adminWorkspace(), 'receipts', 'chain.jsonl')) {}

  async lines(): Promise<string[]> {
    try {
      return (await readFile(this.file, 'utf8')).split('\n').filter((l) => l.trim())
    } catch {
      return []
    }
  }

  /** Append one receipt (serialized in this process; receipts.py uses flock on its side). */
  append(action: string, inputs: Item[] = [], outputs: Item[] = [], note = '', meta: Receipt['meta'] = {}): Promise<Receipt> {
    const run = this.tail.then(async () => {
      const lines = await this.lines()
      const prev = lines.length ? JSON.parse(lines[lines.length - 1]).hash : GENESIS
      const base = {
        seq: lines.length,
        ts: new Date().toISOString().slice(0, 19) + '+00:00',
        action,
        inputs,
        outputs,
        note,
        meta,
        prev_hash: prev,
      }
      const r = { ...base, hash: sha256(canon(base)) } as Receipt
      await appendFile(this.file, canon(r) + '\n')
      return r
    })
    this.tail = run.catch(() => undefined)
    return run
  }

  async verify() {
    return verifyChain(await this.lines())
  }

  /** A receipt by hash, only if the chain up to it is intact. */
  async find(hash: string): Promise<Receipt | null> {
    if (!/^[0-9a-f]{64}$/.test(String(hash ?? ''))) return null
    const lines = await this.lines()
    const idx = lines.findIndex((l) => l.includes(`"hash":"${hash}"`))
    if (idx < 0) return null
    const v = verifyChain(lines.slice(0, idx + 1))
    if (!v.ok) return null
    const r = JSON.parse(lines[idx]) as Receipt
    return r.hash === hash ? r : null
  }
}
