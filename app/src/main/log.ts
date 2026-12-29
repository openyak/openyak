import { appendFileSync, chmodSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'

const maxBytes = 2 * 1024 * 1024
const kept = 3

/** Local diagnostics only. Nothing here is ever uploaded. Logs can include
 * paths and provider errors, so they are readable by this user alone. */
export class LogFile {
  readonly dir: string
  readonly file: string
  private size = 0

  constructor(dir: string) {
    this.dir = dir
    this.file = join(dir, 'openyak.log')
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      this.size = statSync(this.file).size
      chmodSync(this.file, 0o600)
    } catch { /* the first write creates the file */ }
  }

  write(source: string, text: string) {
    const lines = text.split('\n').filter(line => line.trim())
    if (!lines.length) return
    const stamp = new Date().toISOString()
    const entry = lines.map(line => `${stamp} [${source}] ${line.slice(0, 4000)}\n`).join('')
    try {
      if (this.size + entry.length > maxBytes) this.rotate()
      appendFileSync(this.file, entry, { mode: 0o600 })
      this.size += Buffer.byteLength(entry)
    } catch { /* a full disk must not take the app down with it */ }
  }

  private rotate() {
    for (let n = kept - 1; n >= 0; n--) {
      const from = n ? `${this.file}.${n}` : this.file
      try { renameSync(from, `${this.file}.${n + 1}`) } catch { /* not written yet */ }
    }
    this.size = 0
  }
}
