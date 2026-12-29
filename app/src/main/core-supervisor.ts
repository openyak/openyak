import type { CoreClient } from './core-client.ts'
import type { CoreState } from '../shared/protocol.ts'

interface Hooks {
  /** Start one Core process with its listeners attached. */
  spawn: () => Promise<CoreClient> | CoreClient
  /** A process ended. Anything it asked for can no longer be answered. */
  lost: () => void
  changed: (state: CoreState, restarted: boolean) => void
  log?: (message: string) => void
}

/** Core saves every change before it is announced, so restarting is safe.
 * Interrupted work is marked by Core and waits for the owner to retry it. */
const delays = [500, 1000, 2000, 5000, 10_000, 30_000]

export class CoreSupervisor {
  private readonly hooks: Hooks
  private readonly wait: readonly number[]
  private readonly stableMs: number
  private current: CoreState = { status: 'starting' }
  private client: CoreClient | null = null
  private failures = 0
  private served = false
  private disposed = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private stable: ReturnType<typeof setTimeout> | undefined
  private waiting = new Set<{ resolve: () => void; reject: (error: Error) => void }>()

  constructor(hooks: Hooks, { wait = delays, stableMs = 60_000 } = {}) {
    this.hooks = hooks
    this.wait = wait
    this.stableMs = stableMs
  }

  get state(): CoreState {
    return this.current
  }

  start() {
    void this.launch()
  }

  /** The owner asked again, or the computer woke up. Forget earlier failures. */
  retry() {
    if (this.disposed || this.current.status !== 'stopped') return
    this.failures = 0
    this.set({ status: 'restarting' })
    void this.launch()
  }

  /** Requests made while Core restarts are held, never replayed: nothing is
   * sent twice, and one that was already in flight fails visibly. */
  async request(method: string, params?: unknown): Promise<unknown> {
    if (this.current.status !== 'running') await this.available()
    if (!this.client) throw new Error('core is not running')
    return this.client.request(method, params)
  }

  async dispose(): Promise<void> {
    this.disposed = true
    clearTimeout(this.timer)
    clearTimeout(this.stable)
    this.release(new Error('OpenYak is closing'))
    const client = this.client
    if (!client) return
    await new Promise<void>(resolve => {
      client.once('exit', () => resolve())
      client.kill()
    })
  }

  private available() {
    if (this.disposed || this.current.status === 'stopped')
      return Promise.reject(new Error(this.current.detail || 'core is not running'))
    return new Promise<void>((resolve, reject) => {
      this.waiting.add({ resolve, reject })
    })
  }

  private release(error?: Error) {
    const waiting = [...this.waiting]
    this.waiting.clear()
    for (const item of waiting) {
      if (error) item.reject(error)
      else item.resolve()
    }
  }

  private set(state: CoreState, restarted = false) {
    this.current = state
    this.hooks.changed(state, restarted)
  }

  private async launch() {
    let client: CoreClient
    try {
      client = await this.hooks.spawn()
    } catch (error) {
      if (!this.disposed) this.failed(error instanceof Error ? error.message : String(error))
      return
    }
    if (this.disposed) return client.kill()
    this.client = client
    client.once('exit', (code: number | null, signal: string | null) => {
      if (this.client !== client) return
      this.client = null
      clearTimeout(this.stable)
      if (this.disposed) return
      this.hooks.log?.(`core exited: code=${code} signal=${signal}`)
      this.hooks.lost()
      this.failed(client.lastError || `code ${code ?? '-'}, signal ${signal ?? '-'}`)
    })
    try {
      // Core opens the database before reading requests. One answer proves it is ready.
      await client.request('project.list')
    } catch (error) {
      // An exit is handled above. A Core that answers with an error or not at all cannot serve.
      if (this.client === client) {
        this.hooks.log?.(`core is not responding: ${String(error)}`)
        client.kill()
      }
      return
    }
    if (this.client !== client || this.disposed) return
    this.stable = setTimeout(() => { this.failures = 0 }, this.stableMs)
    this.stable.unref?.()
    const restarted = this.served
    this.served = true
    this.set({ status: 'running' }, restarted)
    this.release()
  }

  private failed(detail: string) {
    const delay = this.wait[this.failures++]
    if (delay === undefined) {
      this.set({ status: 'stopped', detail })
      this.release(new Error(detail))
      return
    }
    this.set({ status: 'restarting', detail })
    this.timer = setTimeout(() => void this.launch(), delay)
  }
}
