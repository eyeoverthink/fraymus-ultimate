/**
 * FRAYMUS Mirror, Agent 2: Council = Train promotion. Dataset -> Train Queue -> 008-G Evidence Gate -> Export.
 * No trainer is bundled: a job that passes the gate is QUEUED and reported as "trainer NOT CONNECTED"; nothing is
 * claimed to be trained, and no speed-up numbers are ever reported unless measured here.
 */
import { randomUUID } from 'node:crypto'
import type { ReceiptChain } from './receipts.js'
import { textItem } from './receipts.js'
import type { Store } from './store.js'

export const TRAIN_TYPES = ['LoRA', 'QLoRA', 'Full', 'RL', 'GRPO', 'DPO', 'FP8'] as const
export const DATASET_FORMATS = ['PDF', 'CSV', 'JSON'] as const
export const EXPORT_FORMATS = ['GGUF', 'FP8'] as const

export type Evidence = {
  items?: Array<{ kind: string; ref: string; sha256?: string }>
  council?: { approved?: boolean; approvers?: string[] }
  tests?: { passed?: boolean; report?: string }
  failurePreservation?: boolean
}
export type TrainRequest = {
  model?: string
  dataset?: { name?: string; format?: string; sha256?: string }
  type?: string
  rank?: number
  evidence?: Evidence
}

/** 008-G: evidence + council approval + passing tests + failure preservation. Pure. */
export function gate008G(e: Evidence | undefined): { passed: boolean; missing: string[] } {
  const missing: string[] = []
  if (!e?.items?.length || !e.items.every((i) => i && i.kind && i.ref)) missing.push('evidence (at least one item with kind + ref)')
  if (!(e?.council?.approved === true && (e.council.approvers?.length ?? 0) >= 1)) missing.push('council approval (approved: true, >= 1 approver)')
  if (e?.tests?.passed !== true) missing.push('passing tests (tests.passed: true)')
  if (e?.failurePreservation !== true) missing.push('failure preservation (failurePreservation: true)')
  return { passed: missing.length === 0, missing }
}

export function validateTrain(req: TrainRequest): string[] {
  const errs: string[] = []
  if (!req.model) errs.push('model is required')
  if (!req.dataset?.name) errs.push('dataset.name is required')
  if (!DATASET_FORMATS.includes(req.dataset?.format as any)) errs.push(`dataset.format must be one of ${DATASET_FORMATS.join('/')}`)
  if (!TRAIN_TYPES.includes(req.type as any)) errs.push(`type must be one of ${TRAIN_TYPES.join('/')}`)
  if (!Number.isInteger(req.rank) || (req.rank as number) < 8 || (req.rank as number) > 64) errs.push('rank must be an integer 8-64')
  return errs
}

export type Job = {
  id: string
  model: string
  dataset: { name: string; format: string; sha256?: string }
  type: string
  rank: number
  state: 'QUEUED'
  trainer: 'NOT CONNECTED'
  receipt: string
  created: string
  measuredSpeedup: null
}

export class Council {
  constructor(private store: Store, private chain: ReceiptChain) {}

  async train(req: TrainRequest) {
    const errs = validateTrain(req)
    if (errs.length) return { status: 'INVALID' as const, errors: errs }
    const gate = gate008G(req.evidence)
    if (!gate.passed) {
      const r = await this.chain.append('mirror:council:train_blocked', [textItem(JSON.stringify({ model: req.model, type: req.type, rank: req.rank }))], [], '008-G evidence gate failed', { missing: gate.missing.length })
      await this.store.log('council', { ts: new Date().toISOString(), event: 'BLOCKED', missing: gate.missing, receipt: r.hash })
      return { status: 'BLOCKED' as const, gate: '008-G', missing: gate.missing, receipt: r.hash }
    }
    const id = randomUUID()
    const r = await this.chain.append('mirror:council:train_queued', [textItem(JSON.stringify({ id, model: req.model, dataset: req.dataset, type: req.type, rank: req.rank })), textItem(JSON.stringify(req.evidence))], [], `job ${id}`, { job: id })
    const job: Job = {
      id, model: req.model!, dataset: req.dataset as Job['dataset'], type: req.type!, rank: req.rank!,
      state: 'QUEUED', trainer: 'NOT CONNECTED', receipt: r.hash, created: new Date().toISOString(), measuredSpeedup: null,
    }
    const jobs = await this.store.get<Job[]>('jobs', [])
    await this.store.set('jobs', [...jobs, job])
    return { status: 'QUEUED' as const, job, note: 'Passed 008-G. No trainer is connected on this machine, so nothing has been trained yet; no speed-up is claimed.' }
  }

  jobs() {
    return this.store.get<Job[]>('jobs', [])
  }

  /** Export needs the job's train receipt, present and intact in the chain. */
  async export(req: { jobId?: string; format?: string; receipt?: string; artifactSha256?: string }) {
    if (!EXPORT_FORMATS.includes(req.format as any)) return { status: 'INVALID' as const, errors: [`format must be ${EXPORT_FORMATS.join('/')}`] }
    const job = (await this.jobs()).find((j) => j.id === req.jobId)
    const rec = req.receipt ? await this.chain.find(req.receipt) : null
    const reason = !req.receipt
      ? 'no receipt supplied'
      : !rec
        ? 'receipt not found in an intact chain'
        : !job
          ? 'unknown job'
          : rec.action !== 'mirror:council:train_queued' || rec.meta?.job !== job.id
            ? 'receipt is not this job\'s train receipt'
            : null
    if (reason) {
      const r = await this.chain.append('mirror:council:export_blocked', [textItem(JSON.stringify(req))], [], reason)
      return { status: 'BLOCKED' as const, reason, receipt: r.hash }
    }
    const manifest = { job: job!.id, model: job!.model, format: req.format, trainReceipt: rec!.hash, artifact: req.artifactSha256 ?? null }
    const r = await this.chain.append('mirror:council:export', [textItem(rec!.hash)], [textItem(JSON.stringify(manifest))], `export ${req.format}`, { job: job!.id, format: req.format! })
    return {
      status: 'EXPORTED_MANIFEST' as const,
      manifest,
      receipt: r.hash,
      note: req.artifactSha256 ? 'Manifest bound to the supplied artifact hash.' : 'Manifest only: no trained weights exist yet (trainer NOT CONNECTED), so no GGUF/FP8 file was written.',
    }
  }
}
