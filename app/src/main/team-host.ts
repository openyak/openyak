import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TeamAccess, TeamHostPatch, TeamHostState } from '../shared/protocol'
import type { TeamSnapshot } from '../shared/team'

type Request = (method: string, params: unknown) => Promise<unknown>
type Grant = { info: TeamAccess & { file: string }; revision: number; close(): void }

function activeRevision(snapshot: TeamSnapshot, scope: TeamAccess) {
  if (snapshot.project_id !== scope.project_id || !snapshot.settings.enabled) return undefined
  return snapshot.bots.find(bot => bot.id === scope.bot_id && !bot.paused && !bot.archived)?.revision
}

// A local caller can read only replies to its own grant. Keep raw messages,
// workspaces, permissions, diagnostic events and private bot memory off this wire.
function status(snapshot: TeamSnapshot, scope: TeamAccess, prefix: string) {
  return {
    goals: snapshot.goals.flatMap(goal =>
      scope.allow_goals && goal.owner_id === scope.bot_id && goal.version === 1 && goal.client_id?.startsWith(prefix)
        ? [{ request_id: goal.client_id.slice(prefix.length), status: goal.status,
          result: goal.status === 'delivered' ? goal.result : undefined, updated_at: goal.updated_at }] : []),
    replies: snapshot.messages.flatMap(msg =>
      !msg.goal_id && msg.bot_id === scope.bot_id && msg.role !== 'user' && msg.client_id?.startsWith(prefix)
        ? [{ request_id: msg.client_id.slice(prefix.length), created_at: msg.created_at,
          ...(msg.role === 'bot' ? { text: msg.text } : { error: 'Check this request in OpenYak' }) }] : []),
  }
}

const maxBytes = 32 * 1024
const requestId = /^[a-zA-Z0-9_-]{1,64}$/

async function readCommand(req: IncomingMessage) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) return null
    chunks.push(chunk)
  }
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  if (input.action === 'status' && Object.keys(input).length === 1)
    return { action: 'status' } as const
  if ((input.action !== 'ask' && input.action !== 'assign') ||
      Object.keys(input).some(key => !['action', 'text', 'request_id'].includes(key)) ||
      typeof input.text !== 'string' || !input.text.trim() || Array.from(input.text).length > 16_000 ||
      typeof input.request_id !== 'string' || !requestId.test(input.request_id))
    return null
  return { action: input.action as 'ask' | 'assign', text: input.text.trim() as string, id: input.request_id as string }
}

function send(res: ServerResponse, code: number, result: object) {
  res.writeHead(code, {
    'content-type': 'application/json',
    'cache-control': 'no-store',
    'connection': 'close',
  }).end(JSON.stringify(result))
}

/** One ephemeral loopback credential for exactly one desktop-approved project and bot.
 * Do not expose an RPC proxy, URLs supplied by callers or reusable credentials in IPC. */
async function startGrant(dir: string, scope: TeamAccess, request: Request): Promise<Grant> {
  const { project_id, bot_id, allow_goals } = scope
  const snapshot = () => request('team.snapshot', { project_id }) as Promise<TeamSnapshot>
  const revision = activeRevision(await snapshot(), scope)
  if (revision === undefined) throw new Error('Choose an active bot in an enabled project')
  let active = true
  const token = randomBytes(32).toString('base64url')
  const auth = Buffer.from('Bearer ' + token)
  const prefix = 'external:' + randomUUID() + ':'
  let budget = 60
  let reset = Date.now() + 60_000
  const serve = async (req: IncomingMessage, res: ServerResponse) => {
    const supplied = Buffer.from(req.headers.authorization ?? '')
    if (!active || req.headers.origin !== undefined || req.headers.host !== '127.0.0.1:' + req.socket.localPort ||
        supplied.length !== auth.length || !timingSafeEqual(supplied, auth))
      return send(res, 403, { error: 'Forbidden' })
    if (req.url !== '/v1/bot' || req.method !== 'POST' || req.headers['content-type'] !== 'application/json')
      return send(res, 400, { error: 'Expected POST /v1/bot with JSON' })
    if (Date.now() >= reset) {
      budget = 60
      reset = Date.now() + 60_000
    }
    if (--budget < 0) return send(res, 429, { error: 'Try again in one minute' })
    if (Number(req.headers['content-length']) > maxBytes) return send(res, 413, { error: 'Message too large' })
    const command = await readCommand(req).catch(() => null)
    if (!command) return send(res, 400, { error: 'Invalid request' })
    if (!active || (command.action === 'assign' && !allow_goals))
      return send(res, 403, { error: 'Operation not allowed' })
    const current = await snapshot()
    if (!active) return
    if (activeRevision(current, scope) !== revision) return send(res, 403, { error: 'Grant expired' })
    if (command.action === 'status') return send(res, 200, status(current, scope, prefix))
    await request(command.action === 'ask' ? 'dialog.send' : 'goal.create', {
      project_id, bot_id, text: command.text, client_id: prefix + command.id, source: 'external',
      expected_bot_revision: revision,
    })
    if (active) send(res, 202, { request_id: command.id })
  }
  const server = createServer({ headersTimeout: 5_000, requestTimeout: 10_000 }, (req, res) => {
    // Never return raw Core errors, which can include directory names or other private state.
    void serve(req, res).catch(() => {
      if (!res.headersSent && !res.destroyed) send(res, 409, { error: 'Check bot availability in OpenYak' })
    })
  })
  server.maxConnections = 8
  server.setTimeout(15_000, socket => socket.destroy())
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  const file = join(dir, '.bot-access-' + randomUUID() + '.json')
  try {
    if (!address || typeof address === 'string') throw new Error('No local endpoint')
    writeFileSync(file, JSON.stringify({ port: address.port, token }), { flag: 'wx', mode: 0o600 })
  } catch (err) {
    server.close()
    throw err
  }
  return {
    info: { project_id, bot_id, allow_goals, file },
    revision,
    close() {
      active = false
      server.close()
      server.closeAllConnections()
      // The dead server invalidates this token even if file cleanup is unavailable.
      try { unlinkSync(file) } catch { /* already removed */ }
    },
  }
}

export class TeamHost {
  private preferences = { background: false, notifications: false }
  private readonly dir: string
  private readonly path: string
  private readonly request: Request
  private readonly custom: boolean
  private grant?: Grant
  private busy = false
  private disposed = false

  constructor(dir: string, custom: boolean, request: Request) {
    this.dir = dir
    this.path = join(dir, 'team-host.json')
    this.request = request
    this.custom = custom
    try {
      const saved = JSON.parse(readFileSync(this.path, 'utf8'))
      this.preferences = { background: saved.background === true, notifications: saved.notifications === true }
    } catch { /* use opt-in defaults on first launch or malformed settings */ }
  }

  get state(): TeamHostState {
    return { ...this.preferences, access: this.grant ? { ...this.grant.info } : null, custom_cli: this.custom }
  }

  async set(patch: TeamHostPatch): Promise<TeamHostState> {
    if (this.busy || this.disposed) throw new Error('Team settings unavailable')
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) ||
        Object.keys(patch).some(key => !['background', 'notifications', 'access'].includes(key)) ||
        (patch.background !== undefined && typeof patch.background !== 'boolean') ||
        (patch.notifications !== undefined && typeof patch.notifications !== 'boolean'))
      throw new Error('Invalid host preferences')
    const access = patch.access
    if (access !== undefined && access !== null && (!access || typeof access.project_id !== 'string' ||
        typeof access.bot_id !== 'string' || typeof access.allow_goals !== 'boolean'))
      throw new Error('Invalid project access')

    this.busy = true
    let next: Grant | undefined
    try {
      if (access) next = await startGrant(this.dir, access, this.request)
      if (this.disposed) throw new Error('Host has stopped')
      if (patch.background !== undefined || patch.notifications !== undefined) {
        const prefs = {
          background: patch.background ?? this.preferences.background,
          notifications: patch.notifications ?? this.preferences.notifications,
        }
        const tmp = this.path + '.' + randomUUID()
        writeFileSync(tmp, JSON.stringify(prefs), { mode: 0o600, flag: 'wx' })
        renameSync(tmp, this.path)
        this.preferences = prefs
      }
      if (access !== undefined) {
        this.revoke()
        this.grant = next
        next = undefined
      }
      return this.state
    } finally {
      next?.close()
      this.busy = false
    }
  }

  /** Recheck the grant when the owner changes the project or deactivates its bot. */
  check(projectId: unknown, snapshot?: TeamSnapshot) {
    const scope = this.grant?.info
    if (scope && projectId === scope.project_id && (!snapshot || activeRevision(snapshot, scope) !== this.grant?.revision)) this.revoke()
  }

  private revoke() {
    this.grant?.close()
    this.grant = undefined
  }

  close() {
    this.disposed = true
    this.revoke()
  }
}
