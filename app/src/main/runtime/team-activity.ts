import type { WorkActivity } from '../../shared/team'
import { array, object, string, type ObjectValue } from './protocol.ts'

// Prefer the parsed command actions from Codex. When those are unavailable,
// only recognize a few explicit commands. A generic command is not a check.
function commandKind(input: ObjectValue): WorkActivity['kind'] {
  const actions = array(input.commandActions)
  if (actions.length && actions.every(a => a.type === 'read' || a.type === 'listFiles' || a.type === 'search'))
    return 'read'
  const command = string(input.command).trim().replace(/^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+['"]?/, '')
  if (/^(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|check|lint|typecheck)|cargo\s+(?:test|check|clippy)|go\s+test|node\s+--(?:test|check)|(?:python3?\s+-m\s+)?pytest|(?:npx\s+)?(?:vitest|tsc|jest|eslint))\b/.test(command)) return 'check'
  if (/^(?:cat|ls|rg|grep|head|tail|find|wc|pwd|tree)\b/.test(command) && !/[<>;&]/.test(command)) return 'read'
  return 'command'
}

function activityKind(part: ObjectValue): WorkActivity['kind'] | undefined {
  if (part.type === 'event') {
    if (part.kind === 'team.work.started') return 'start'
    if (part.kind === 'team.work.continued') return 'working'
    if (part.kind === 'plan.updated') return 'plan'
    if (part.kind !== 'team.work.staged') return
    const { action } = object(part.data)
    switch (action) {
      case 'delegate': case 'ask': case 'reply': case 'submit':
      case 'deliver': case 'review': case 'report': case 'escalate': return action
    }
  }
  if (part.type !== 'tool_call') return
  switch (part.kind) {
    case 'read': case 'search': return 'read'
    case 'edit': return 'edit'
    case 'execute': return commandKind(object(part.raw_input))
  }
}

// Team workers have a unique task ID for each attempt. Their private parts
// still belong to Core diagnostics. Send the window only category transitions,
// not each output delta. Plain text from live dialogs remains a caption.
export function teamNotifications() {
  const turns = new Map<string, Map<number, WorkActivity['status']> | 'dialog'>()
  return (method: string, params: unknown) => {
    const event = { method, params }
    if (method !== 'chat.update' && method !== 'chat.event') return event
    const { task_id, part_index, part: raw } = object(params)
    if (typeof task_id !== 'string' || !task_id.startsWith('team-')) return event
    if (method !== 'chat.update' || typeof part_index !== 'number') return
    const part = object(raw)
    // Only an explicitly identified dialog can supply caption text. An
    // unknown, expired or out-of-order task must not leak private content.
    if (turns.size >= 512 && !turns.has(task_id)) turns.delete(turns.keys().next().value!)
    if (part.type === 'event' && part.kind === 'team.dialog.started') {
      turns.set(task_id, 'dialog')
      return
    }
    const turn = turns.get(task_id)
    if (turn === 'dialog') return part.type === 'text' ? event : undefined
    const status = part.status === 'completed' || part.status === 'failed' ? part.status : 'in_progress'
    if (turn?.get(part_index) === status) return
    const kind = activityKind(part)
    if (!kind || (!turn && kind !== 'start')) return
    // Parallel commands can emit interleaved output. Dedupe per part,
    // retaining only a bounded window of recent operations per task.
    const recent = turn ?? new Map<number, WorkActivity['status']>()
    recent.set(part_index, status)
    if (recent.size > 32) recent.delete(recent.keys().next().value!)
    turns.set(task_id, recent)
    const update: WorkActivity = { task_id, part_index, kind, status, at: Date.now() }
    return { method: 'team.activity', params: update }
  }
}
