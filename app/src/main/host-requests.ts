import { z } from 'zod/v4'

type Kind = 'permission' | 'elicitation'
type Pending = { kind: Kind; params: unknown; respond: (result: unknown) => void }

// Validate the fields the approval cards render before enqueuing them. A malformed
// provider question would otherwise break the entire inbox on every reload.
const text = z.string().optional()
const fieldValue = z.union([z.string(), z.number()])
const choices = z.array(z.object({ const: fieldValue, title: text, description: text })).optional()
const values = z.array(fieldValue).optional()
const field = z.object({
  title: text, description: text, enum: values, oneOf: choices,
  items: z.object({ enum: values, anyOf: choices }).optional(),
  default: z.union([fieldValue, z.boolean(), z.array(z.string())]).optional(),
})
const question = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('url'), message: z.string(), url: z.url({ protocol: /^https$/ }) }),
  z.object({
    mode: z.literal('form'), message: z.string(),
    requestedSchema: z.object({
      type: z.literal('object'), properties: z.record(z.string(), field).optional(),
      required: z.array(z.string()).optional(),
    }),
  }),
])
const permission = z.object({
  title: z.string(),
  options: z.array(z.object({ id: z.string(), label: z.string(), kind: z.string() })),
  details: z.object({
    reason: text, command: text, cwd: text,
    files: z.array(z.object({ path: z.string(), diff: text, before: text, after: text })),
  }).optional(),
})
export function canPresentRequest(kind: Kind, key: string, params: unknown) {
  const context = params as { request_id?: unknown; task_id?: unknown } | null
  return context?.request_id === key && typeof context.task_id === 'string' &&
    (kind === 'permission' ? permission : question).safeParse(params).success
}

/** Core stays alive when the window hides or reloads. Deliver each live question
 * once per document and invalidate its answer as soon as the runtime closes it. */
export class HostRequests {
  private readonly pending = new Map<string, Pending>()
  private readonly ready = new Set<Kind>()
  private readonly send: (kind: Kind, key: string, params: unknown) => void

  constructor(send: (kind: Kind, key: string, params: unknown) => void) {
    this.send = send
  }

  push(key: string, request: Pending) {
    this.pending.set(key, request)
    if (this.ready.has(request.kind)) this.send(request.kind, key, request.params)
  }

  listen(kind: Kind) {
    if (this.ready.has(kind)) return
    this.ready.add(kind)
    for (const [key, item] of this.pending) {
      if (item.kind === kind) this.send(kind, key, item.params)
    }
  }

  answer(kind: Kind, key: string, result: unknown) {
    const request = this.pending.get(key)
    if (!request || request.kind !== kind || !this.ready.has(kind)) return
    this.pending.delete(key)
    request.respond(result ?? (kind === 'permission' ? { option_id: null } : { action: 'cancel' }))
  }

  cancel(key: string) { this.pending.delete(key) }
  detach() { this.ready.clear() }
  dispose() { this.detach(); this.pending.clear() }
}

// Only desktop-facing RPCs belong here. Worker actions and approval responses
// must arrive on their bound channels and never through this general bridge.
const rendererMethods = new Set([
  'agent.list', 'agent.connect', 'agent.disconnect', 'agent.set_config',
  'project.list', 'project.create', 'project.rename', 'project.update', 'project.delete', 'project.managed',
  'task.list', 'task.create', 'task.context', 'task.rename', 'task.delete', 'runtime.events',
  'chat.history', 'chat.events', 'chat.send', 'chat.edit', 'chat.retry', 'chat.cancel',
  'team.call', 'team.start', 'team.snapshot', 'team.portfolio', 'team.bootstrap', 'team.brief', 'team.configure', 'team.template', 'team.diagnostics',
  'bot.create', 'bot.update', 'bot.archive', 'bot.restore', 'dialog.send', 'decision.resolve', 'proposal.resolve', 'attempt.cancel',
  'goal.create', 'goal.pause', 'goal.resume', 'goal.cancel', 'goal.retry', 'goal.update',
  'schedule.create', 'schedule.update', 'schedule.delete',
])

export function checkRendererMethod(method: string, params: unknown) {
  if (!rendererMethods.has(method)) throw new Error('Unknown desktop request')
  if (method === 'goal.create' || method === 'dialog.send') {
    const p = params as { source?: unknown; client_id?: unknown } | null
    if (p?.source === 'external' || (typeof p?.client_id === 'string' && p.client_id.trimStart().startsWith('external:')))
      throw new Error('Invalid message source')
  }
}
