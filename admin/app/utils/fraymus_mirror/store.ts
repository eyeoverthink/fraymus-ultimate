/** FRAYMUS Mirror: small JSON state + JSONL logs in the admin's storage (never in git, never in the sandbox). */
import { appendFile, mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import path from 'node:path'

export class Store {
  constructor(readonly dir = process.env.FRAYMUS_MIRROR_DIR || '/app/storage/fraymus-mirror') {}
  private async ensure() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
  }
  async get<T>(name: string, def: T): Promise<T> {
    try {
      return JSON.parse(await readFile(path.join(this.dir, `${name}.json`), 'utf8')) as T
    } catch {
      return def
    }
  }
  async set(name: string, value: unknown): Promise<void> {
    await this.ensure()
    const f = path.join(this.dir, `${name}.json`)
    await writeFile(f + '.tmp', JSON.stringify(value, null, 2), { mode: 0o600 })
    await rename(f + '.tmp', f)
  }
  async log(name: string, entry: unknown): Promise<void> {
    await this.ensure()
    await appendFile(path.join(this.dir, `${name}.jsonl`), JSON.stringify(entry) + '\n', { mode: 0o600 })
  }
  async readLog(name: string, limit = 50): Promise<unknown[]> {
    try {
      const lines = (await readFile(path.join(this.dir, `${name}.jsonl`), 'utf8')).split('\n').filter(Boolean)
      return lines.slice(-limit).map((l) => JSON.parse(l))
    } catch {
      return []
    }
  }
}
