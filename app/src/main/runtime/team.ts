import { z } from 'zod/v4'
import { object, string, type OpenParams, type RuntimeSink } from './protocol.ts'

export const TEAM_TOOL = 'team_action'
export const TEAM_DESCRIPTION =
  'Stage exactly one action for this OpenYak work attempt, then end the turn. ' +
  'delegate: use target_id or assignments for a batch (after = zero-based earlier sibling indices). ' +
  'Set requires_write for each assignment. Never give file edits to a read-only member. ' +
  'If you are the writer, save the artifact yourself before delegating read-only checks. ' +
  'ask: consult target_id. reply: answer a consultation. submit: hand in work. deliver: final goal result. ' +
  'Only submit and deliver require evidence (short relative paths or checks, never attach source). ' +
  'A designated reviewer runs automatically after submission. review: set approved and give a reason. ' +
  'For deliver only, owner_summary is an optional plain-language update to the project owner (240 characters max). ' +
  'escalate: ask the user a question with optional options. report: progress only. Use exact roster IDs.'

const id = z.string().trim().min(1).max(256)
const text = z.string().trim().min(1).max(64_000)
export const actionSchema = z.strictObject({
  action: z.enum(['delegate', 'ask', 'reply', 'submit', 'review', 'escalate', 'deliver', 'report']),
  text,
  owner_summary: z.string().trim().min(1).max(240).optional(),
  target_id: id.optional(),
  reviewer_id: id.optional(),
  requires_write: z.boolean().optional(),
  approved: z.boolean().optional(),
  evidence: z.array(z.string().trim().min(1).max(4000)).max(64).optional(),
  options: z.array(z.string().trim().min(1).max(1000)).max(32).optional(),
  assignments: z.array(z.strictObject({
    target_id: id,
    text: z.string().trim().min(1).max(16000),
    reviewer_id: id.optional(),
    requires_write: z.boolean().optional(),
    after: z.array(z.number().int().nonnegative()).max(64).optional(),
  })).min(1).max(16).optional(),
})

// Codex expects an object at the schema root. Keep the cross-field checks
// here as well as in Core so an invalid draft can be corrected in this turn.
const label = z.string().trim().min(1).max(60)
const changeSchema = z.strictObject({
  op: z.enum(['create', 'update']),
  bot_id: id.optional(),
  name: label.optional(),
  role: label.optional(),
  brief: z.string().trim().min(1).max(8000).optional(),
  manager_id: id.optional(),
}).refine(
  change => change.op === 'create'
    ? !change.bot_id && change.name && change.role && change.brief && change.manager_id
    : change.bot_id && (change.name || change.role || change.brief || change.manager_id),
  'Create requires name, role, brief and manager_id only. Update requires bot_id and changed fields.',
)

const scheduleSchema = z.strictObject({
  op: z.enum(['create', 'update', 'pause', 'resume', 'cancel']),
  schedule_id: id.optional(),
  bot_id: id.optional(),
  kind: z.enum(['report', 'goal', 'reminder']).optional(),
  once_at: z.iso.datetime({ offset: true }).optional(),
  instruction: z.string().trim().min(1).max(16000).optional(),
  time: z.string().regex(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/, 'Use local HH:MM time').optional(),
  weekdays: z.array(z.number().int().min(1).max(7)).max(7)
    .refine(days => new Set(days).size === days.length, 'Weekdays must be unique').optional(),
  every_minutes: z.number().int().min(1).max(525600).optional(),
}).refine(
  s => !s.once_at || (!s.time && !s.weekdays && !s.every_minutes && (!s.kind || s.kind === 'reminder')),
  'Use once_at alone for a one-time reminder.',
).refine(
  s => !s.every_minutes || (!s.time && !s.weekdays),
  'Choose either every_minutes or local time and optional weekdays.',
).refine(({ op, schedule_id, ...fields }) => {
  if (op === 'create')
    return !schedule_id && fields.bot_id && fields.kind && fields.instruction && (fields.kind === 'reminder' ? fields.once_at : fields.time || fields.every_minutes)
  const changed = Object.values(fields).some(value => value !== undefined)
  return schedule_id && (op === 'update' ? changed : !changed)
}, 'Create requires bot_id, kind, instruction and time or every_minutes. Update needs schedule_id and changes. Other operations require only op and schedule_id.')

const proposalSchema = z.strictObject({
  action: z.enum(['goal', 'team', 'brief', 'schedule', 'control', 'handoff']),
  target_id: id.optional(),
  version: z.number().int().positive().optional(),
  op: z.enum(['pause','resume','cancel','update']).optional(),
  instruction: z.string().trim().min(1).max(16000).optional(),
  next_step: z.strictObject({
    title: z.string().trim().min(1).max(80),
    objective: z.string().trim().min(1).max(16000),
    reviewer_id: id.optional(),
    read_only: z.boolean().optional(),
  }).optional(),
  text: z.string().trim().min(1).max(4000),
  project_brief: z.string().trim().min(1).max(8000).optional(),
  title: z.string().trim().min(1).max(80).optional(),
  objective: z.string().trim().min(1).max(16000).optional(),
  reviewer_id: id.optional(),
  base_goal_id: id.optional(),
  read_only: z.boolean().optional(),
  changes: z.array(changeSchema).min(1).max(8).optional(),
  schedule: scheduleSchema.optional(),
}).refine(draft => {
  if (draft.action === 'control' || draft.action === 'handoff') {
    if (!draft.target_id || draft.changes || draft.schedule || draft.project_brief || draft.next_step ||
      draft.title || draft.reviewer_id || draft.base_goal_id || draft.read_only !== undefined) return false
    return draft.action === 'handoff'
      ? draft.instruction && !draft.version && !draft.op && !draft.objective
      : draft.version && draft.op && !draft.instruction && (draft.op === 'update') === !!draft.objective
  }
  if (draft.target_id || draft.version || draft.op || draft.instruction || (draft.next_step && draft.action !== 'team')) return false
  if (draft.action === 'goal') return draft.title && draft.objective && !draft.changes && !draft.schedule
  if (draft.title || draft.objective || draft.reviewer_id || draft.base_goal_id || draft.read_only !== undefined) return false
  if (draft.action === 'brief') return draft.project_brief && !draft.changes && !draft.schedule
  return draft.action === 'team' ? draft.changes && !draft.schedule : draft.schedule && !draft.changes && !draft.project_brief
}, 'Provide title and objective for goal, changes for team, project_brief for brief, or schedule alone for recurring requests.')

const workTool = { name: TEAM_TOOL, description: TEAM_DESCRIPTION, schema: actionSchema }
const proposalTool = {
  name: 'team_propose',
  description: 'Draft one proposal for user review. Nothing takes effect until the user confirms. ' +
    'Include a short explanation in text. For goal, supply title and objective. For team, supply changes. ' +
    'For an independent check set reviewer_id to a can_review_goal member, never the producer. ' +
    'For revisions set base_goal_id to the delivered goal ID. Use read_only=true for inspection without edits. ' +
    'Use action=brief with project_brief to propose a shared project description (full replacement, Markdown). ' +
    'You can also include project_brief in a goal or team proposal, never in a schedule. ' +
    'Create uses name, role, brief and manager_id. Update uses bot_id and only the changed fields. ' +
    'Use exact roster IDs, or "owner" for manager_id when reporting directly to the project owner. ' +
    'For a new manager in this batch, use "new:0" for a create at changes[0], "new:1" for changes[1], etc. ' +
    'When staffing for a requested deliverable, include a separate next_step (title, objective, optional reviewer_id or new:0). ' +
    'For existing work use control with target_id, version and op. For secretary handoff supply lead target_id and instruction. ' +
    'For a one-time reminder use schedule kind=reminder with once_at (RFC3339) instead of repeat fields. ' +
    'For recurring requests use action=schedule with a schedule object. For op=create supply bot_id, kind, ' +
    'instruction and local time (HH:MM, default 09:00) with optional weekdays (1=Monday to 7=Sunday, []=daily), ' +
    'or every_minutes instead of time and weekdays. Use kind=report for read-only project updates in the ' +
    'target Bot’s chat, even for another project member. Use kind=goal for recurring work. ' +
    'Use schedule_id from data.schedules for update (changed fields only), pause, resume or cancel.',
  schema: proposalSchema,
}

export type TeamProfile = NonNullable<OpenParams['team']>

// Per-attempt tools live inside the worker. No public endpoint, credential or
// caller-supplied bot identity is needed. Core checks authority and stages the
// result, and only commits it when the worker successfully ends this turn.
export class TeamTurn {
  readonly write: boolean
  readonly tools: boolean
  readonly callReply: boolean
  readonly dynamicTool?: typeof workTool | typeof proposalTool
  private sink: RuntimeSink
  private controller?: AbortController
  private busy = false
  private staged = false
  private readonly predictions: boolean

  constructor(profile: TeamProfile, sink: RuntimeSink) {
    if (profile.proposals && (profile.tools || profile.write))
      throw new Error('Proposals require a read-only dialog')
    if (profile.callReply && (profile.tools || profile.write || profile.proposals || profile.predictions))
      throw new Error('Live replies require a read-only turn without actions')
    this.callReply = profile.callReply === true
    this.predictions = profile.predictions === true && profile.proposals === true
    this.tools = profile.tools === true
    this.write = this.tools && profile.write === true
    this.dynamicTool = this.tools ? workTool : profile.proposals === true ? proposalTool : undefined
    this.sink = sink
  }

  begin() {
    if (this.controller) throw new Error('Team attempts are single-use')
    this.controller = new AbortController()
    this.sink.event(this.tools ? 'team.work.started' : 'team.dialog.started', {})
  }

  end() {
    this.controller?.abort()
  }

  get canSteer() {
    return this.controller?.signal.aborted === false && !this.busy && !this.staged
  }

  get canPreviewReply() {
    return !this.tools && this.canSteer
  }

  get wantsPrediction() {
    return this.predictions && this.canPreviewReply
  }

  async stage(input: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
    const signal = this.controller?.signal
    if (!this.dynamicTool || !signal || signal.aborted)
      return { ok: false, error: 'No active team action permission' }
    if (this.busy || this.staged)
      return { ok: false, error: 'An action has already been sent for this turn' }
    // A decision consists of a question and options. Attachments are never
    // consumed for it and must not block routing a short, actionable question.
    const request = object(input)
    if (this.tools && request.action === 'escalate' && Array.isArray(request.evidence)) {
      const decision = { ...request }
      delete decision.evidence
      input = decision
    }
    const parsed = this.dynamicTool.schema.safeParse(input)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      const field = issue.path.length ? issue.path.join('.') + ': ' : ''
      return { ok: false, error: field + issue.message + '. Correct the request and retry in this turn.' }
    }
    this.busy = true
    try {
      const result = object(await this.sink.request('team.action', parsed.data, signal))
      if (signal.aborted || result.ok !== true)
        return { ok: false, error: string(result.error) || 'Team action rejected' }
      this.staged = true
      // A proposal's explanation is its public reply. Its arguments are never
      // a preview, even when text happens to occur in a nested change.
      if (!this.tools) this.sink.event('team.reply', { text: parsed.data.text, preparing: true })
      else this.sink.event('team.work.staged', { action: parsed.data.action })
      return { ok: true }
    } finally {
      this.busy = false
    }
  }
}

// Keep host registration secrets, IPC settings and unrelated provider keys
// out of the subprocess. Preserve each native provider's own sign-in.
export function teamEnvironment(provider: 'codex' | 'claude' | 'custom'): NodeJS.ProcessEnv {
  const common = [
    'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL',
    // Networks that need a proxy or a company certificate.
    'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy',
    'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
    'SystemRoot', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'PATHEXT', 'ComSpec',
  ]
  const extra = {
    codex: ['CODEX_HOME', 'OPENAI_API_KEY'],
    claude: ['CLAUDE_CONFIG_DIR', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_AUTH_TOKEN'],
    custom: [],
  }
  return Object.fromEntries([...common, ...extra[provider]].flatMap(key =>
    process.env[key] === undefined ? [] : [[key, process.env[key]]]))
}
