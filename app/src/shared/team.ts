// Team RPC contracts. All mutations below take project_id and return the updated TeamSnapshot.
// team.changed notifications { project_id, seq, kind?, text? } invalidate the snapshot.
export type TeamEngine = 'codex' | 'claude' | 'custom'

// Transient team.activity updates are linked to the actual runtime task.
// Never include a tool title, path, command, output or model-generated text.
export interface WorkActivity {
  task_id: string
  part_index: number
  kind: 'start' | 'working' | 'plan' | 'read' | 'edit' | 'check' | 'command' |
    'delegate' | 'ask' | 'reply' | 'submit' | 'deliver' | 'review' | 'report' | 'escalate'
  status: 'in_progress' | 'completed' | 'failed'
  at: number
}

export interface Bot {
  id: string
  system_role?: 'lead' | 'secretary' | null
  name: string
  role: string
  brief: string
  manager_id: string | null
  engine: TeamEngine
  model: string
  write: boolean
  paused: boolean
  archived: boolean
  memory: string
  revision: number
  // Project owner may authorize extra assignees outside the direct reports.
  delegates: string[]
  max_turns: number
}
export interface TeamSettings {
  default_bot_id: string | null
  enabled: boolean
  memory: string
  concurrency: number
  max_turns: number
  max_minutes: number
  /** Thousands of new tokens per goal; 0 means no limit. */
  max_ktokens: number
  max_rework: number
  max_depth: number
}
export interface TeamMessage {
  client_id?: string
  id: string
  bot_id: string
  goal_id: string | null
  role: 'user' | 'bot' | 'system'
  text: string
  created_at: string
}
// Transient team.prediction notification, never a message or a command.
export interface TeamPrediction {
  project_id: string
  bot_id: string
  client_id: string
  text: string
}
export interface Goal {
  client_id?: string
  id: string
  owner_id: string
  title: string
  objective: string
  status: 'queued' | 'running' | 'waiting' | 'paused' | 'failed' | 'cancelled' | 'delivered'
  summary: string
  result: string
  priority: number
  turns: number
  version: number
  created_at: string
  updated_at: string
  workspace: string
  source_revision?: number
  read_only?: boolean
  base_goal_id?: string | null
  artifacts?: string[]
  artifact_hashes?: Record<string, string>
  delivery_hash?: string
  /** Hidden, private or linked files left out of this delivery. */
  omitted?: string[]
  /** How many were left out, when `omitted` names only the first ones. */
  omitted_count?: number
  /** Delivered files that `artifacts` does not name. */
  unlisted?: number
  reviewer_id: string | null
  /** Runs and events were archived. Read them with team.goal_history. */
  history_archived?: boolean
}
export interface WorkItem {
  id: string
  goal_id: string
  parent_id: string | null
  bot_id: string
  reviewer_id: string | null
  text: string
  status: 'queued' | 'running' | 'waiting' | 'review' | 'accepted' | 'failed' | 'cancelled'
  result: string
  evidence: string[]
  version: number
  review_note?: string
  requires_write?: boolean
  candidate_hash?: string
  candidate_format?: number
  rework: number
  depends_on: string[]
}
export interface TeamDecision {
  id: string
  goal_id: string
  bot_id: string
  question: string
  options: string[]
  answer: string | null
  status: 'open' | 'answered' | 'cancelled'
  created_at: string
}
export interface MemberChange {
  op: 'create' | 'update'
  bot_id: string | null
  name: string | null
  role: string | null
  brief: string | null
  // null means unchanged, 'owner' means report directly to the project owner.
  manager_id: string | null
}
export type TeamProposal = {
  id: string // ID of the Bot message containing this proposal
  project_brief?: string
  bot_id: string
  text: string
  created_at: string
  status: 'pending' | 'applied' | 'dismissed' | 'outdated' | 'superseded'
  goal_id: string | null // assigned on approval of a new goal
} & (
  | { action: 'brief'; project_brief: string }
  | {
      action: 'goal'
      title: string
      objective: string
      read_only?: boolean
      reviewer_id?: string | null
      base_goal_id?: string | null
    }
  | { action: 'team'; changes: MemberChange[]; next_step?: {title: string; objective: string; reviewer_id?: string | null; read_only: boolean} }
  | { action: 'handoff'; target_id: string; instruction: string }
  | { action: 'control'; target_id: string; version: number; op: 'pause' | 'update' | 'resume' | 'cancel'; objective?: string }
  | {
      action: 'schedule'
      schedule: {
        op: 'create' | 'update' | 'pause' | 'resume' | 'cancel'
        schedule_id?: string | null
        bot_id?: string | null
        kind?: 'report' | 'goal' | 'reminder' | null
        once_at?: string | null
        instruction?: string | null
        time?: string | null
        weekdays?: number[] | null
        every_minutes?: number | null
      }
      // Always render the resolved plan, including unchanged fields on an update.
      schedule_preview: TeamSchedule
    }
)
export interface TeamAttempt {
  client_id?: string
  hold_for_attempt_id?: string
  steer_attempt_id?: string
  call?: { call_id: string; mode: 'say' | 'respond' | 'poll' | 'minutes' | 'review' | 'plan' }
  id: string
  predictions?: boolean
  task_id: string | null
  goal_id: string | null
  bot_id: string
  work_id: string | null
  kind: 'dialog' | 'work' | 'review' | 'ask'
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled'
  created_at: string
  started_at: string | null
  finished_at: string | null
  superseded_at?: string
  write?: boolean
  error: string
  usage: unknown
}
export interface TeamEvent {
  id: string
  goal_id: string | null
  bot_id: string | null
  kind: string
  text: string
  created_at: string
}
export interface TeamSchedule {
  id: string
  bot_id: string
  text: string
  every_minutes: number
  time?: string | null // local HH:MM, absent for interval-based schedules
  weekdays?: number[] // ISO weekdays (Monday = 1), empty for daily
  next_at: string
  enabled: boolean
  kind: 'digest' | 'report' | 'goal' | 'reminder'
}
export interface TeamSnapshot {
  // Joined by the desktop renderer only. Never persisted or sent as model input.
  activity?: WorkActivity[]
  managed?: boolean
  source_revision?: number
  project_id: string
  project_brief: string
  brief_revision: number
  seq: number
  engines: TeamEngine[]
  settings: TeamSettings
  bots: Bot[]
  /** The recent part of each chat. team.history returns the rest. */
  messages: TeamMessage[]
  /** Older messages per Bot. */
  archived?: Record<string, number>
  goals: Goal[]
  work: WorkItem[]
  decisions: TeamDecision[]
  proposals: TeamProposal[]
  attempts: TeamAttempt[]
  events: TeamEvent[]
  schedules: TeamSchedule[]
  calls?: TeamCall[]
}
/** One page of older chat, oldest first. Pass `before` back for the next page. */
export interface ChatHistory {
  messages: TeamMessage[]
  proposals: TeamProposal[]
  before: number | null
}
export interface GoalHistory {
  attempts: TeamAttempt[]
  events: TeamEvent[]
}
// team.history {bot_id,before?} => ChatHistory. team.goal_history {goal_id} => GoalHistory.
// team.start {name,text,client_id,predictions?} => Project with its first dialog queued atomically.
// project.managed {name} => Project. team.snapshot {project_id} => TeamSnapshot.
// team.portfolio {} => { project_id: string, name: string, bots: Bot[], goals: GoalSummary[], pending: number, ringing: boolean }[]
// team.configure {settings: Partial<TeamSettings>}
// team.bootstrap {} adds the two default contacts only when the project has never had a team.
// team.brief {project_brief,revision} edits the shared project brief, including clearing it.
// team.template {template:'solo'|'engineering'|'editorial',engine} or {source_project_id} copies org only
// bot.create {bot: Partial<Bot> & {name,role,brief,engine}}
// bot.update {bot_id, bot: Partial<Bot>, revision?} includes paused, memory etc.
// bot.archive / bot.restore {bot_id,revision?}
// dialog.send {bot_id,text,client_id,goal_id?,base_goal_id?,predictions?} read-only Q&A, may return a draft
// proposal.resolve {proposal_id,approve} only a pending proposal can be applied/dismissed
// goal.create {bot_id,text,client_id,title?,reviewer_id?,priority?,read_only?,base_goal_id?} assign work
// goal.pause / goal.resume / goal.cancel / goal.retry {goal_id}
// goal.update {goal_id,priority?,owner_id?,text?} text revises scope
// decision.resolve {decision_id,answer}
// schedule.create {bot_id,text,every_minutes,kind,next_at?}
// schedule.update {schedule_id,enabled} / schedule.delete {schedule_id}
// attempt.cancel {attempt_id}
// team.diagnostics {project_id,task_id} => Message[] for troubleshooting

export interface CallLine {
  voice_id?: string
  interrupted?: boolean
  at: string
  bot_id: string | null
  name: string
  text: string
}

export interface TeamCall {
  organizer_id?: string
  invitation_id?: string
  plan?: { id: string; topic: string; ids: string[]; time: string; repeat: 'once' | 'daily' | 'weekly' } | null
  id: string
  topic: string
  at: string
  repeat: 'once' | 'daily' | 'weekly'
  status: 'scheduled' | 'ringing' | 'live' | 'ended' | 'missed'
  members: { bot_id: string; from: number }[]
  lines: CallLine[]
  hands: CallLine[]
  minutes: CallLine | null
  review: CallLine | null
  confirmed: boolean
}

export type LiveEvent = { id: string } & (
  | { type: 'answer'; sdp: string }
  | { type: 'dictationBoundary' }
  | { type: 'transcript'; role: 'user' | 'assistant'; text: string; done: boolean }
  | { type: 'error' | 'closed' | 'handoff' }
)
