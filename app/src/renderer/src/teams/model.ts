import { localizedTable, t, isEnglish } from '../locale.ts'
import type { ReactNode } from 'react'
import type { Agent, AgentId, ElicitationResponse, Project } from '../../../shared/protocol'
import type { Bot, Goal, TeamAttempt, TeamEngine, TeamMessage, TeamSchedule, TeamSnapshot, WorkActivity, WorkItem } from '../../../shared/team'
import type { PendingElicitation, PendingPermission } from '../App'

/** The first line of the objective is enough to name a goal. */
export type GoalSummary = Pick<Goal, 'id' | 'title' | 'objective' | 'status' | 'priority' | 'updated_at'>

export interface PortfolioProject {
  ringing?: boolean
  project_id: string
  name: string
  bots: Pick<Bot, 'id' | 'archived'>[]
  goals: GoalSummary[]
  pending: number
}

export interface RuntimeRequests {
  permissions: PendingPermission[]
  elicitations: PendingElicitation[]
  onPermission: (pending: PendingPermission, option: string | null) => void
  onElicitation: (pending: PendingElicitation, response: ElicitationResponse) => void
}
export interface WorkspaceProps extends RuntimeRequests {
  enableCodex: () => void
  predictions: boolean
  projectId: string | null
  projects: Project[]
  portfolio: PortfolioProject[]
  agents: Agent[]
  defaultProvider: AgentId
  notice: ReactNode
  onClearError?: () => void
  onProject: (projectId: string) => void
  onCreated: (project: Project) => void
  onUpdated: (project: Project) => void
  onDeleted: (projectId: string) => void
  settings: ReactNode
}

export type View = 'calendar' | 'overview' | 'chat' | 'inbox' | 'roster' | 'settings' | 'portfolio' | 'goal'
export type Navigate = (view: View, id?: string, goalId?: string) => void
export type Mutate = (method: string, params: Record<string, unknown>) => Promise<TeamSnapshot | null>
export interface Session {
  openMeeting?: (id: string) => void
  projectName: string
  predictions: boolean
  data: TeamSnapshot
  navigate: Navigate
  mutate: Mutate
  busy: boolean
  engines: TeamEngine[]
  report: (error: unknown) => void
  runtime: RuntimeRequests
}

export const engineName: Record<TeamEngine, string> = localizedTable(() => ({
  codex: 'Codex',
  claude: 'Claude Code',
  custom: t('Custom CLI', '自定义 CLI'),
}))
export const priorityNames = localizedTable(() => [t('Low', '低'), t('Normal', '普通'), t('High', '高'), t('Urgent', '紧急')])
export const goalStatus: Record<Goal['status'], string> = localizedTable(() => ({
  queued: t('Queued', '排队中'),
  running: t('In progress', '进行中'),
  waiting: t('Waiting', '等待中'),
  paused: t('Paused', '已暂停'),
  failed: t('Needs attention', '需处理'),
  cancelled: t('Canceled', '已取消'),
  delivered: t('Delivered', '已交付'),
}))
export const workStatus: Record<WorkItem['status'], string> = localizedTable(() => ({
  queued: t('Queued', '待开始'),
  running: t('In progress', '进行中'),
  waiting: t('Waiting', '等待中'),
  review: t('In review', '复核中'),
  accepted: t('Done', '已完成'),
  failed: t('Needs attention', '需处理'),
  cancelled: t('Canceled', '已取消'),
}))

export function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error))
    .replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    .replace(/\s*\(code -?\d+\)$/, '')
}
export function stamp(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleString(t('en-US', 'zh-CN'), {
        month: 'short',
        day: 'numeric',
        hour: isEnglish ? 'numeric' : '2-digit',
        minute: '2-digit',
        hourCycle: isEnglish ? 'h12' : 'h23',
      })
}
export function botName(data: TeamSnapshot, id: string | null | undefined) {
  return data.bots.find((bot) => bot.id === id)?.name ?? t('Project owner', '项目所有者')
}

export function isPeriodicReport(message: TeamMessage) {
  return message.role === 'bot' && !message.goal_id && message.client_id?.startsWith('schedule:')
}

export function isTeamUpdate(message: TeamMessage) {
  return isPeriodicReport(message) || (message.role === 'bot' && message.client_id?.startsWith('secretary:'))
}

// Older projects used one prefix for questions, interruptions and deliveries.
// Only the notice paired with the owner's final message can carry their files.
export function secretaryDeliveries(data: TeamSnapshot) {
  const ids = new Set<string>()
  const delivered = new Map(data.goals.filter(g => g.status === 'delivered').map(g => [g.id, g]))
  let previous: TeamMessage | undefined
  for (const message of data.messages) {
    const goal = message.goal_id && delivered.get(message.goal_id)
    if (goal && message.role === 'bot' && message.client_id?.startsWith('secretary:') &&
      (message.client_id.startsWith('secretary:delivery:') ||
        (previous?.role === 'bot' && previous.goal_id === goal.id &&
         previous.bot_id === goal.owner_id && !!goal.client_id && previous.client_id === goal.client_id))) {
      ids.add(message.id)
    }
    previous = message
  }
  return ids
}

export function scheduleTime({ kind, next_at, time, weekdays = [], every_minutes: minutes }: TeamSchedule) {
  if (kind === 'reminder') return new Date(next_at).toLocaleString(t('en-US', 'zh-CN'), {dateStyle:'medium',timeStyle:'short'})
  if (isEnglish) {
    if (!time) {
      const every = (count: number, unit: string) => count === 1 ? `Every ${unit}` : `Every ${count} ${unit}s`
      if (minutes % 1440 === 0) return every(minutes / 1440, 'day')
      if (minutes % 60 === 0) return every(minutes / 60, 'hour')
      return every(minutes, 'minute')
    }
    const names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
    const days = weekdays.length === 0 || weekdays.length === 7
      ? 'Daily'
      : weekdays.join() === '1,2,3,4,5'
        ? 'Weekdays'
        : weekdays.map(n => names[n - 1]).join(', ')
    const [hour, minute] = time.split(':')
    return `${days} at ${Number(hour) % 12 || 12}:${minute} ${Number(hour) < 12 ? 'AM' : 'PM'} (local time)`
  }
  if (!time) {
    if (minutes % 1440 === 0) return `每隔 ${minutes / 1440} 天`
    if (minutes % 60 === 0) return `每隔 ${minutes / 60} 小时`
    return `每隔 ${minutes} 分钟`
  }
  const days = weekdays.length === 0 || weekdays.length === 7
    ? '每天'
    : weekdays.join() === '1,2,3,4,5'
      ? '每周一至周五'
      : '每' + weekdays.map((n) => `周${'一二三四五六日'[n - 1]}`).join('、')
  return `${days} ${time}（本机时间）`
}

// Auto-generated titles can carry the beginning of a multi-paragraph brief.
// Keep the full brief in goal details and user-supplied titles intact.
export function goalHeading(goal: Pick<Goal, 'title' | 'objective'>) {
  const firstLine = goal.objective.split(/\r?\n/, 1)[0]
  if (goal.title !== Array.from(firstLine).slice(0, 80).join('')) return goal.title
  if (goal.title.length <= 32) return goal.title
  const sentence = goal.title.match(/^(.{6,}?)(?:[。！？]|[.!?]\s)/u)?.[1]
  if (sentence && sentence.length >= 12 && sentence.length <= 48) return sentence
  const chars = Array.from(firstLine)
  return chars.length > 40 ? chars.slice(0, 39).join('') + '…' : goal.title
}

export function openGoal(goal: Pick<Goal, 'status'>) {
  return goal.status !== 'delivered' && goal.status !== 'cancelled'
}

export function pendingCount(data: TeamSnapshot) {
  return data.decisions.filter((d) => d.status === 'open').length +
    data.proposals.filter((p) => p.status === 'pending').length
}

export function sortGoals<T extends GoalSummary>(goals: T[]) {
  return [...goals].sort(
    (a, b) =>
      Number(openGoal(b)) - Number(openGoal(a)) ||
      (openGoal(a) ? b.priority - a.priority : 0) ||
      b.updated_at.localeCompare(a.updated_at),
  )
}

export interface ReportingNode {
  bot: Bot
  reports: ReportingNode[]
  columns: number
}

// Both navigation and the chart follow direct reports, never extra delegation grants.
// Core validates each manager chain. The input order is the stable order of siblings.
export function reportingTree(members: Bot[]): ReportingNode[] {
  const groups = new Map<string | null, Bot[]>()
  for (const bot of members) {
    if (bot.archived) continue
    const group = groups.get(bot.manager_id)
    if (group) group.push(bot)
    else groups.set(bot.manager_id, [bot])
  }
  const children = (id: string | null): ReportingNode[] =>
    (groups.get(id) ?? []).map((bot) => {
      const reports = children(bot.id)
      // One column per leaf keeps sibling subtrees disjoint even when their depths differ.
      const columns = reports.reduce((count, child) => count + child.columns, 0) || 1
      return { bot, reports, columns }
    })
  return children(null)
}

/** A manager cannot report to themselves or to anyone below them. Core rechecks this on write. */
export function validManagers(bots: Bot[], editingId?: string) {
  const byId = new Map(bots.map((b) => [b.id, b]))
  return bots.filter((candidate) => {
    if (candidate.archived) return false
    const visited = new Set<string>()
    let current: Bot | undefined = candidate
    while (current) {
      if (current.id === editingId || visited.has(current.id)) return false
      visited.add(current.id)
      current = current.manager_id ? byId.get(current.manager_id) : undefined
    }
    return true
  })
}

export function projectRequests(runtime: RuntimeRequests, data: TeamSnapshot): RuntimeRequests {
  const active = new Set(data.attempts.filter((a) => a.status === 'running').map((a) => a.task_id))
  const matches = ({ request }: PendingPermission | PendingElicitation) =>
    request.project_id ? request.project_id === data.project_id : active.has(request.task_id)
  return {
    onPermission: runtime.onPermission,
    onElicitation: runtime.onElicitation,
    permissions: runtime.permissions.filter(matches),
    elicitations: runtime.elicitations.filter(matches),
  }
}

// Drafts live only in this window. A route change must never move a draft
// between projects or members, even if both teams have a Bot with the same name.
export const emptyDraft = {
  text: '', assign: false, expanded: false, title: '', priority: 1, reviewer: '',
  target: '', base: '', readOnly: false,
}
export type ChatDraft = typeof emptyDraft
export function draftKey(projectId: string, botId: string) {
  return JSON.stringify([projectId, botId])
}

export function goalSummary(data: TeamSnapshot, goal: Goal) {
  const question = data.decisions.find((d) => d.goal_id === goal.id && d.status === 'open')
  if (question) return question.question
  const active = data.attempts.filter((a) =>
    a.goal_id === goal.id && a.status === 'running' && a.kind !== 'dialog',
  )
  if (active.length && (goal.status === 'running' || goal.status === 'waiting')) {
    return active.map((a) => workPhase(data, goal, a)).join(t(', ', '，'))
  }
  return (goal.summary || goal.result)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6} +/gm, '').replace(/\*\*|`/g, '').trim()
}

// Only a verified empty snapshot can be continued as a text-only result.
// A missing attachment list alone does not prove there are no files.
export function textDelivery(goal: Goal) {
  return goal.delivery_hash === 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' &&
    !goal.artifacts?.length && !Object.keys(goal.artifact_hashes ?? {}).length && !!goal.result?.trim()
}

export function versions(data: TeamSnapshot) {
  return data.goals
    .filter((g) =>
      g.status === 'delivered' && g.workspace && !g.read_only &&
      !g.client_id?.startsWith('external:') && !g.client_id?.startsWith('schedule:') &&
      (g.source_revision ?? 0) === (data.source_revision ?? 0) &&
      (!data.managed || !g.delivery_hash || !!g.artifacts?.length || textDelivery(g)),
    )
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
}

export function deliveryFile(goal: Goal, path: string) {
  // Honor the message's delivery, even if a newer version has a file of the same name.
  const relative = goal.workspace && path.startsWith(goal.workspace + '/')
    ? path.slice(goal.workspace.length + 1)
    : path.replace(/^\.\//, '')
  return goal.artifacts?.includes(relative) ? relative : undefined
}

export function reviewFor(data: TeamSnapshot, goal: Goal) {
  return data.work.find((w) =>
    w.goal_id === goal.id && !w.parent_id && w.status === 'accepted' && w.reviewer_id,
  )
}

// Quote the reviewer's own words. A long list of passing checks often puts
// the caveat at the very end, below the collapsed section.
export function reviewExcerpt(note: string) {
  const lines = note.split(/(?<=[。！？；])|\n/u).map((part) => part.trim()).filter(Boolean)
  const risk = lines.findIndex((part) => /未(?:实测|实际|能|在|用|经|做|测|验|覆盖|执行|检查)|无法|受限|不支持|not tested|untested/i.test(part))
  if (risk < 0) return lines[0] ?? ''
  const excerpt = lines[risk]
  return excerpt.length < 12 && lines[risk + 1] ? excerpt + ' ' + lines[risk + 1] : excerpt
}

export function reviewLabel(data: TeamSnapshot, goal: Goal) {
  const final = reviewFor(data, goal)
  if (final) {
    const reviewer = botName(data, final.reviewer_id)
    return t(`Independently approved by ${reviewer}`, `${reviewer}独立复核通过`)
  }
  const reviewers = new Set(data.work
    .filter((w) => w.goal_id === goal.id && w.parent_id && w.status === 'accepted' && w.reviewer_id)
    .map((w) => botName(data, w.reviewer_id)))
  const owner = botName(data, goal.owner_id)
  return reviewers.size
    ? t(`Subtasks reviewed by ${[...reviewers].join(', ')} · Confirmed by ${owner}`,
        `${[...reviewers].join('、')}复核子任务 · ${owner}确认交付`)
    : t(`By ${owner} · No second review`, `${owner}完成 · 未经他人检查`)
}

// Core reuses part_index for every update to the same tool call. Show one
// entry per operation and group consecutive tools of the same kind.
export function recordActivity(previous: WorkActivity[], update: WorkActivity) {
  const latest = previous.findLast(item => item.task_id === update.task_id)
  const kept = previous.filter(item => item.task_id !== update.task_id ||
    (item.part_index !== update.part_index && (item !== latest || item.kind !== update.kind)))
  return [...kept.slice(-95), update]
}

function activityText(name: string, { kind, status }: WorkActivity, current = false) {
  const done = status === 'completed'
  if (status === 'failed') {
    const step = kind === 'check'
      ? t(`One of ${name}’s checks failed`, `${name}有一项检查未通过`)
      : kind === 'edit'
        ? t(`${name} couldn’t save a change`, `${name}有一处修改未能保存`)
        : t(`One step didn’t work for ${name}`, `${name}有一步没成功`)
    return current ? t(`${step}. Work is still in progress`, `${step}，任务仍在进行`) : step
  }
  switch (kind) {
    case 'start': return t(`${name} picked up the task`, `${name}已接手任务`)
    case 'working': return t(`${name} is working on the next step`, `${name}正在处理下一步`)
    case 'plan': return t(`${name} updated the plan`, `${name}更新了计划`)
    case 'read': return done
      ? t(`${name} inspected project files`, `${name}查看了项目文件`)
      : t(`${name} is inspecting project files`, `${name}正在查看项目文件`)
    case 'edit': return done
      ? t(`${name} saved changes`, `${name}保存了修改`)
      : t(`${name} is editing files`, `${name}正在修改文件`)
    case 'check': return done
      ? t(`${name} finished a check`, `${name}完成了一项检查`)
      : t(`${name} is running checks`, `${name}正在运行检查`)
    case 'command': return done
      ? t(`${name} completed a step`, `${name}完成了一步操作`)
      : t(`${name} is using a tool`, `${name}正在使用工具`)
    // Staged actions are tentative until Core commits the turn.
    case 'delegate': return t(`${name} is assigning tasks`, `${name}正在安排分工`)
    case 'ask': return t(`${name} is consulting the team`, `${name}正在向团队征求意见`)
    case 'reply': return t(`${name} is replying to the team`, `${name}正在答复团队`)
    case 'submit': return t(`${name} is submitting work`, `${name}正在提交成果`)
    case 'deliver': return t(`${name} is preparing the delivery`, `${name}正在准备交付`)
    case 'review': return t(`${name} is submitting a review`, `${name}正在提交复核意见`)
    case 'report': return t(`${name} is sending an update`, `${name}正在汇报进度`)
    case 'escalate': return t(`${name} is preparing a question for you`, `${name}正在整理需要你确认的问题`)
  }
}

export function workActivity(data: TeamSnapshot, goal: Goal) {
  if (!data.activity?.length || (goal.status !== 'running' && goal.status !== 'waiting')) return []
  const active = new Map(data.attempts
    .filter(a => a.goal_id === goal.id && a.kind !== 'dialog' && a.status === 'running')
    .map(a => [a.task_id, a.bot_id]))
  return data.activity.flatMap(item => {
    const botId = active.get(item.task_id)
    return botId ? [{
      phase: activityText(botName(data, botId), item),
      at: item.at, botId, taskId: item.task_id,
    }] : []
  })
}

function workPhase(data: TeamSnapshot, goal: Goal, attempt: TeamAttempt) {
  const name = botName(data, attempt.bot_id)
  const work = data.work.find((w) => w.goal_id === goal.id && w.id === attempt.work_id)
  if (attempt.status === 'queued') return attempt.kind === 'review'
    ? t(`Waiting for ${name} to review`, `等待${name}复核`)
    : t(`Waiting for ${name} to start`, `等待${name}接手`)
  const latest = data.activity?.findLast(item => item.task_id === attempt.task_id)
  // Keep the richer queued/revision/review description until a tool actually runs.
  if (latest && latest.kind !== 'start') return activityText(name, latest, true)
  if (attempt.kind === 'review') {
    return work
      ? t(`${name} is independently reviewing submission ${work.version}`, `${name}正在独立复核第 ${work.version} 次提交`)
      : t(`${name} is reviewing`, `${name}正在复核`)
  }
  if (attempt.kind === 'ask') return t(`${name} is replying to the team`, `${name}正在答复团队`)
  if (work && work.rework > 0) return t(`${name} is revising submission ${work.version}`, `${name}正在返工，准备第 ${work.version} 次提交`)
  if (work && data.work.some((w) => w.parent_id === work.id && w.status === 'accepted')) {
    return t(`${name} is checking and summarizing results`, `${name}正在核对并汇总`)
  }
  if (work?.parent_id) return t(`${name} is working on a subtask`, `${name}正在处理分工`)
  if (goal.read_only) return t(`${name} is checking the project`, `${name}正在核查`)
  return goal.base_goal_id
    ? t(`${name} is working on a new version`, `${name}正在迭代`)
    : t(`${name} is working on your request`, `${name}正在处理你的请求`)
}

// Show the actual worker, not the owner waiting for a report. Only use
// structured execution state: work instructions and diagnostics stay private.
export function chatActivity(data: TeamSnapshot, botId: string, target: string) {
  const relevant = new Set(data.work.filter((w) =>
    w.status !== 'cancelled' && (w.bot_id === botId || w.reviewer_id === botId),
  ).map((w) => w.goal_id))
  const goals = sortGoals(data.goals.filter((g) =>
    openGoal(g) && g.status !== 'failed' &&
    (target ? g.id === target : g.owner_id === botId || relevant.has(g.id)),
  ))
  const attempts = data.attempts.filter((a) =>
    a.kind !== 'dialog' && (a.status === 'running' || a.status === 'queued'),
  )
  // Prefer live work over a higher-priority queue or a blocked goal.
  const running = goals.find((g) => g.status !== 'paused' && attempts.some((a) =>
    a.goal_id === g.id && a.status === 'running',
  ))
  const queued = goals.find((g) => g.status === 'queued' && attempts.some((a) => a.goal_id === g.id))
  const returned = (g: Goal) => data.work.find((w) =>
    w.goal_id === g.id && w.rework > 0 && w.review_note &&
    w.status !== 'accepted' && w.status !== 'cancelled',
  )
  const goal = running ?? queued ?? goals.find((g) => g.status === 'paused' && returned(g))
  if (!goal) return
  const state = running ? 'running' : queued ? 'queued' : 'paused'
  const active = attempts.filter((a) => a.goal_id === goal.id && a.status === state)
  const revision = returned(goal)
  const reason = revision?.review_note &&
    t(`Changes requested by ${botName(data, revision.reviewer_id)} · ${reviewExcerpt(revision.review_note)}`,
      `${botName(data, revision.reviewer_id)}退回 · ${reviewExcerpt(revision.review_note)}`)
  const phase = state === 'paused' ? t('Revision paused', '返工已暂停') : active.slice(0, 2).map((a) => workPhase(data, goal, a)).join(t(', ', '，'))
  return {
    goal, phase, state,
    reason: reason && Array.from(reason).slice(0, 96).join(''),
    multiple: goals.length > 1,
  }
}

// A newer failure supersedes the earlier retry affordance, not the transcript.
export function latestFailures(messages: TeamMessage[]) {
  const latest = new Map<string, string>()
  for (const message of messages) {
    if (message.goal_id && message.role === 'system' && message.client_id?.startsWith('failure:')) {
      latest.set(message.goal_id, message.id)
    }
  }
  return latest
}

export function elapsedTime(createdAt: string, now: number) {
  const start = Date.parse(createdAt)
  if (!Number.isFinite(start)) return ''
  const seconds = Math.max(0, Math.floor((now - start) / 1000))
  if (seconds < 60) return t(`${seconds}s`, `${seconds} 秒`)
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return t(`${minutes}m ${seconds % 60}s`, `${minutes} 分 ${seconds % 60} 秒`)
  return t(`${Math.floor(minutes / 60)}h ${minutes % 60}m`, `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`)
}
