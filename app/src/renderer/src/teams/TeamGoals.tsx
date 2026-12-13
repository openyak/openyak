import { t } from '../locale'
import { useState, type FormEvent } from 'react'
import type { Goal, TeamAttempt, TeamDecision } from '../../../shared/team'
import type { Message } from '../../../shared/protocol'
import { PermissionCard } from '../PermissionCard'
import { ElicitationCard } from '../ElicitationCard'
import { IconChat, IconCheck, IconChevronRight, IconFolder, IconRetry } from '../icons'
import { BotOptions, Priority, Status, Picker } from './common'
import { Report } from './Report'
import { Delivery, DeliveryResult, Origin } from './Delivery'
import { Proposal } from './Proposal'
import {
  botName,
  goalHeading,
  goalSummary,
  reviewFor,
  reviewExcerpt,
  reviewLabel,
  openGoal,
  pendingCount,
  priorityNames,
  sortGoals,
  stamp,
  workStatus,
  type PortfolioProject,
  type RuntimeRequests,
  type Session,
} from './model'

export function RuntimeInbox({ session, goalId }: { session: Session; goalId?: string }) {
  const { data, runtime } = session
  const who = (req: { task_id: string; bot_id?: string; goal_id?: string | null }) => {
    const a = data.attempts.find((attempt) => attempt.task_id === req.task_id)
    const goal = req.goal_id ?? a?.goal_id
    const title = data.goals.find((item) => item.id === goal)?.title
    return {
      visible: !goalId || goalId === goal,
      name: [botName(data, req.bot_id ?? a?.bot_id), title].filter(Boolean).join(' · '),
    }
  }
  return (
    <>
      {runtime.permissions.map((p) => {
        const { visible, name } = who(p.request)
        return (
          visible && (
            <PermissionCard
              key={p.request.request_id}
              request={p.request}
              agentName={name}
              onChoose={(option) => runtime.onPermission(p, option)}
            />
          )
        )
      })}
      {runtime.elicitations.map((p) => {
        const { visible, name } = who(p.request)
        return (
          visible && (
            <ElicitationCard
              key={p.request.request_id}
              request={p.request}
              agentName={name}
              onRespond={(response) => runtime.onElicitation(p, response)}
            />
          )
        )
      })}
    </>
  )
}

export function Decision({ session, decision }: { session: Session; decision: TeamDecision }) {
  const { data, busy, mutate, navigate } = session
  const goal = data.goals.find((item) => item.id === decision.goal_id)
  const [answer, setAnswer] = useState('')
  const resolve = (text: string) => {
    if (text.trim() && !busy)
      void mutate('decision.resolve', { decision_id: decision.id, answer: text.trim() })
  }
  if (!goal || decision.status === 'cancelled') return null
  if (decision.status === 'answered') {
    return (
      <div className="tm-receipt" role="status">
        <small>{goalHeading(goal)} · {stamp(decision.created_at)}</small>
        <span><IconCheck size={15} /> {t('Answered', '已答复')} · {decision.answer}</span>
        <button className="tm-link" onClick={() => navigate('goal', goal.id)}>
          {t('View goal', '查看目标')}<IconChevronRight size={14} />
        </button>
      </div>
    )
  }
  const suspended = ['paused', 'failed'].includes(goal.status)
  return (
    <section className="tm-box tm-choice">
      <div className="tm-row">
        <span className="tm-badge pending">{t('Your decision needed', '待你决定')}</span>
        <button className="tm-link tm-name" onClick={() => navigate('goal', goal.id)}>
          {goalHeading(goal)}
        </button>
      </div>
      <div className="tm-sub">
        {t(`Owner · ${botName(data, goal.owner_id)} · Asked by ${botName(data, decision.bot_id)}`, `${botName(data, goal.owner_id)}负责 · ${botName(data, decision.bot_id)}提出`)}
      </div>
      <p className="tm-text">{decision.question}</p>
      {suspended ? (
        <button className="tm-action" onClick={() => navigate('goal', goal.id)}>
          {t('Review and resume this goal first', '先检查并恢复目标')}
        </button>
      ) : (
        <>
          <div className="tm-actions">
            {decision.options.map((item, i) => (
              <button key={i} className="tm-action" disabled={busy} onClick={() => resolve(item)}>
                {item}
              </button>
            ))}
          </div>
          <form
            className="tm-form tm-answer"
            onSubmit={(event) => {
              event.preventDefault()
              resolve(answer)
            }}
          >
            <input
              aria-label={t('My decision', '我的决定')}
              placeholder={t('Enter a decision or add constraints', '输入决定或补充限制')}
              maxLength={16000}
              required
              value={answer}
              onChange={(event) => setAnswer(event.target.value)}
            />
            <button className="tm-action primary" disabled={busy || !answer.trim()}>
              {t('Reply', '答复')}
            </button>
          </form>
        </>
      )}
    </section>
  )
}

export function Inbox({ session }: { session: Session }) {
  const { data, runtime } = session
  // Keep items resolved during this visit in place, even if a live update
  // arrives before the action's RPC response.
  const [pastDecisions] = useState(() => new Set(data.decisions.filter((d) => d.status !== 'open').map((d) => d.id)))
  const [pastProposals] = useState(() => new Set(data.proposals.filter((p) => p.status !== 'pending').map((p) => p.id)))
  const decisions = data.decisions.filter((d) => !pastDecisions.has(d.id) && d.status !== 'cancelled')
  const proposals = data.proposals.filter((p) => !pastProposals.has(p.id))
  const history = data.decisions.filter((d) => pastDecisions.has(d.id) && d.status === 'answered')
  const applied = data.proposals.filter((p) => pastProposals.has(p.id) && p.status === 'applied')
  return (
    <div className="tm-page">
      {!!(runtime.permissions.length + runtime.elicitations.length) && (
        <>
          <h2>{t('Permissions and input', '等待授权或输入')}</h2>
          <p className="tm-sub">{t('Check the requested action. Permissions apply only to this run and are separate from project decisions.', '请核对实际操作。权限请求仅适用于当前执行，和项目决定分开处理。')}</p>
          <RuntimeInbox session={session} />
        </>
      )}
      <h2>{t('Decisions', '项目决定')}</h2>
      {!decisions.length && !proposals.length && <p className="tm-sub">{t('No decisions needed right now.', '目前没有需要你拍板的问题。')}</p>}
      {decisions.map((d) => (
        <Decision session={session} key={d.id} decision={d} />
      ))}
      {proposals.map((p) => (
        <Proposal key={p.id} session={session} proposal={p} inbox />
      ))}
      {!!(history.length + applied.length) && (
        <details className="tm-details">
          <summary>{t('Past decisions', '过往决定')} · {history.length + applied.length}</summary>
          {applied.reverse().map((p) => (
            <Proposal key={p.id} session={session} proposal={p} inbox />
          ))}
          {history.reverse().map((d) => (
            <article key={d.id}>
              <p className="tm-text">{d.question}</p>
              <Decision session={session} decision={d} />
            </article>
          ))}
        </details>
      )}
    </div>
  )
}

export function GoalControls({ session, goal, recoveryOnly }: {
  session: Session
  goal: Goal
  recoveryOnly?: boolean
}) {
  const { data, mutate, busy } = session
  const [panel, setPanel] = useState<'edit' | 'cancel' | 'resume' | null>(null)
  const [owner, setOwner] = useState(goal.owner_id)
  const [text, setText] = useState(goal.objective)
  const [priority, setPriority] = useState(goal.priority)
  const paused = goal.status === 'paused' || goal.status === 'failed'
  const changed = text.trim() !== goal.objective || owner !== goal.owner_id
  const action = async (name: string, params = {}) => {
    const next = await mutate('goal.' + name, { goal_id: goal.id, ...params })
    if (next) setPanel(null)
  }
  if (!openGoal(goal) || (recoveryOnly && !paused)) return null
  return (
    <>
      <div className="tm-actions">
        {paused ? (
          <button
            disabled={busy || !data.settings.enabled}
            className="tm-action"
            onClick={() => setPanel('resume')}
          >
            <IconRetry />
            {goal.status === 'paused' ? t('Resume goal', '恢复目标') : t('Retry failed step', '重试失败步骤')}
          </button>
        ) : (
          <button className="tm-action" disabled={busy} onClick={() => void action('pause')}>
            {t('Pause goal', '暂停目标')}
          </button>
        )}
        {!recoveryOnly && (
          <>
            <button className="tm-action" disabled={busy} onClick={() => setPanel('edit')}>
              {t('Change scope or owner', '调整范围或负责人')}
            </button>
            <button className="tm-link danger" disabled={busy} onClick={() => setPanel('cancel')}>
              {t('Cancel goal', '取消目标')}
            </button>
          </>
        )}
      </div>
      {panel === 'edit' && (
        <form
          className="tm-form tm-form-group"
          onSubmit={(event: FormEvent) => {
            event.preventDefault()
            void action('update', {
              priority,
              owner_id: owner,
              ...(text.trim() === goal.objective ? {} : { text: text.trim() }),
            })
          }}
        >
          <div className="tm-grid">
            <label>
              {t('Goal owner', '负责人')}
              <Picker required value={owner} onChange={(e) => setOwner(e.target.value)}>
                <BotOptions bots={data.bots} omit={goal.reviewer_id ?? undefined} />
              </Picker>
            </label>
            <Priority value={priority} onChange={setPriority} />
          </div>
          <label>
            {t('Goal and acceptance criteria', '目标和验收要求')}
            <textarea
              rows={4}
              required
              maxLength={16000}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          {changed && (
            <p className="tm-sub">
              {t('Changing scope or owner stops current work, closes open questions, and reassigns the goal. Completed actions stay in place.', '变更范围或负责人会停止原工作、关闭旧问题，并重新派发。已经发生的操作不会撤回。')}
            </p>
          )}
          <div className="tm-actions end">
            <button type="button" className="tm-action" onClick={() => setPanel(null)}>
              {t('Back', '返回')}
            </button>
            <button
              className="tm-action primary"
              disabled={busy || !text.trim() || (!changed && priority === goal.priority)}
            >
              {changed ? t('Confirm reassignment', '确认重新派发') : t('Save priority', '保存优先级')}
            </button>
          </div>
        </form>
      )}
      {(panel === 'cancel' || panel === 'resume') && (
        <div className="tm-form-group">
          <p>
            {panel === 'cancel'
              ? t('The team will stop working on this goal. Canceling leaves existing files and external actions in place.', '取消后团队将停止此目标的后续工作。已产生的文件和外部操作不会自动撤回。')
              : t('Before resuming, make sure completed actions will not run again.', '请确认之前完成的操作不会被重复执行，再恢复尚未完成的工作。')}
          </p>
          <div className="tm-actions">
            <button className="tm-action" onClick={() => setPanel(null)}>
              {t('Back', '返回')}
            </button>
            <button
              disabled={busy}
              className={`tm-action ${panel === 'cancel' ? 'danger' : 'primary'}`}
              onClick={() =>
                void action(panel === 'cancel' ? 'cancel' : goal.status === 'failed' ? 'retry' : 'resume')
              }
            >
              {panel === 'cancel' ? t('Confirm cancellation', '确认取消目标') : t('Confirm resume', '确认恢复')}
            </button>
          </div>
        </div>
      )}
    </>
  )
}

function submission(version: number) {
  return t(`Submission ${version}`, `第 ${version} 次提交`)
}

function reviewBy(name: string, accepted: boolean, compact = false) {
  if (!accepted) return t(`Reviewer · ${name}`, `${name}负责复核`)
  return compact
    ? t(`Approved by ${name}`, `${name}复核通过`)
    : t(`Independently approved by ${name}`, `${name}独立复核通过`)
}

export function Progress({
  session,
  goal,
  compact = false,
}: {
  session: Session
  goal: Goal
  compact?: boolean
}) {
  const { data } = session
  const work = data.work.filter((item) => item.goal_id === goal.id && item.status !== 'cancelled')
  const done = work.filter((item) => item.status === 'accepted').length
  if (!work.length) return null
  return (
    <div className="tm-progress">
      <div className="tm-row">
        <b>{t('Progress', '工作进展')}</b>
        <small>
          {done} / {work.length} {t('complete', '已完成')}
        </small>
      </div>
      <ol>
        {work.map((item) => (
          <li key={item.id}>
            <span className={`tm-step ${item.status}`}>
              {item.status === 'accepted' && <IconCheck size={13} />}
            </span>
            <div>
              <div className="tm-row">
                <b className="tm-name">
                  {botName(data, item.bot_id)}
                  {compact && ' · ' + data.bots.find((member) => member.id === item.bot_id)?.role}
                </b>
                <small>{workStatus[item.status]}</small>
              </div>
              {compact && item.reviewer_id && (
                <div className="tm-sub">
                  {submission(item.version)} · {reviewBy(botName(data, item.reviewer_id), item.status === 'accepted', true)}
                </div>
              )}
              {compact && item.rework > 0 && item.status !== 'accepted' && item.review_note && (
                <p className="tm-sub tm-cut">{t('Last revision request', '上次退回')} · {reviewExcerpt(item.review_note)}</p>
              )}
              {!compact && (
                <>
                  <p className="tm-sub">
                    {submission(item.version)}
                    {item.reviewer_id && ' · ' + reviewBy(botName(data, item.reviewer_id), item.status === 'accepted')}
                    {item.rework > 0 && t(` · ${item.rework} revision request${item.rework === 1 ? '' : 's'}`, ` · 已退回 ${item.rework} 次`)}
                  </p>
                  {item.review_note && (item.parent_id || item.status !== 'accepted') && (
                    <div className="tm-review">
                      <small>{item.status === 'accepted' ? t('Review notes', '复核意见') : t('Last revision request', '上次退回原因')}</small>
                      <Report text={item.review_note} session={session} goal={goal} />
                    </div>
                  )}
                  {item.text && (
                    <details className="tm-details">
                      <summary>{t('Task requirements', '任务要求')}</summary>
                      <p className="tm-text">{item.text}</p>
                      {!!item.depends_on.length && (
                        <p className="tm-sub">
                          {t('Depends on', '依赖')} {item.depends_on.map((id) => work.find((w) => w.id === id)?.text).join(t(', ', '、'))}
                        </p>
                      )}
                    </details>
                  )}
                  {(item.result || !!item.evidence.length) && (
                    <details className="tm-details">
                      <summary>{t('Results and evidence', '成果与验收依据')}</summary>
                      {item.result && <Report text={item.result} session={session} goal={goal} />}
                      <ul>
                        {item.evidence.map((entry, i) => (
                          <li key={i} className="tm-text">
                            {entry}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </>
              )}
            </div>
          </li>
        ))}
      </ol>
    </div>
  )
}

const attemptKind = { dialog: t('Chat', '咨询'), work: t('Work', '执行'), review: t('Review', '复核'), ask: t('Consultation', '协作提问') }
const attemptState = { queued: t('Queued', '排队'), running: t('Running', '执行中'), failed: t('Failed', '失败'), done: t('Finished', '结束'), cancelled: t('Canceled', '取消') }

function Diagnostic({ session, attempt }: { session: Session; attempt: TeamAttempt }) {
  const [messages, setMessages] = useState<Message[] | null>(null)
  const load = async () => {
    try {
      const rows = await window.openyak.request<Message[]>('team.diagnostics', {
        project_id: session.data.project_id,
        task_id: attempt.task_id,
      })
      setMessages(rows)
    } catch (err) {
      session.report(err)
    }
  }
  return (
    <details className="tm-details">
      <summary>
        {botName(session.data, attempt.bot_id)} · {attemptKind[attempt.kind]} ·{' '}
        {attemptState[attempt.status]} · {stamp(attempt.created_at)}
      </summary>
      {attempt.error && <p className="tm-text">{attempt.error}</p>}
      <p>{t('Usage', '运行时用量')}</p>
      <pre className="tm-command">{attempt.usage ? JSON.stringify(attempt.usage, null, 2) : t('Not reported', '未报告')}</pre>
      {attempt.task_id && (
        <button className="tm-link" onClick={() => void load()}>
          {t('Load run log', '读取执行记录')}
        </button>
      )}
      {messages && <pre className="tm-command">{JSON.stringify(messages, null, 2)}</pre>}
    </details>
  )
}

const eventLabels: Record<string, string> = {
  created: t('Goal received', '接收目标'),
  assigned: t('Assigned', '派发'),
  delegate: t('Delegated', '分工'),
  ask: t('Question', '提问'),
  reply: t('Reply', '回复'),
  submit: t('Submitted', '提交'),
  review: t('Review', '复核'),
  rejected: t('Changes requested', '退回'),
  paused: t('Paused', '暂停'),
  cancelled: t('Canceled', '取消'),
  resumed: t('Resumed', '继续'),
  revised: t('Revised', '变更'),
  decision: t('Decision needed', '待决定'),
  answered: t('Answered', '已答复'),
  escalate: t('Escalated', '请示'),
  report: t('Report', '汇报'),
  failed: t('Run failed', '执行失败'),
  delivered: t('Delivered', '交付'),
  deliver: t('Delivery requested', '申请交付'),
  started: t('Started', '开始执行'),
}

function ownerAndTime(data: Session['data'], goal: Goal) {
  const owner = botName(data, goal.owner_id)
  const time = stamp(goal.updated_at)
  return t(`Owned by ${owner} · Updated ${time}`, `${owner}负责 · ${time} 更新`)
}

export function GoalDetail({ session, goalId }: { session: Session; goalId?: string }) {
  const { data, navigate } = session
  const goal = data.goals.find((g) => g.id === goalId)
  if (!goal)
    return (
      <div className="tm-page">
        <button className="tm-link" onClick={() => navigate('overview')}>
          {t('Back to overview', '返回项目概览')}
        </button>
      </div>
    )
  const decisions = data.decisions.filter((d) => d.goal_id === goal.id && d.status === 'open')
  const attempts = data.attempts.filter((a) => a.goal_id === goal.id)
  const events = data.events.filter((e) => e.goal_id === goal.id)
  return (
    <div className="tm-page">
      <div className="tm-row">
        <button className="tm-link" onClick={() => navigate('overview')}>
          {t('Back to overview', '返回项目概览')}
        </button>
        <Status goal={goal} pending={!!decisions.length} />
      </div>
      <h2>{goalHeading(goal)}</h2>
      <p className="tm-sub">
        {ownerAndTime(data, goal)}
        {goal.priority !== 1 && ` · ${priorityNames[goal.priority]}${t(' priority', '优先级')}`}
        {goal.version > 1 && t(` · Requirements v${goal.version}`, ` · 第 ${goal.version} 版要求`)}
        {goal.read_only && t(' · Read-only', ' · 只读')}
        {openGoal(goal) && goal.reviewer_id && t(` · Independent reviewer · ${botName(data, goal.reviewer_id)}`, ` · ${botName(data, goal.reviewer_id)}独立复核`)}
      </p>
      {goal.status === 'delivered' ? (
        <>
          <DeliveryResult session={session} goal={goal} />
          <Delivery session={session} goal={goal} />
        </>
      ) : (
        <>
          <Origin session={session} goal={goal} />
          {!decisions.length && <p className="tm-text">{goalSummary(data, goal)}</p>}
        </>
      )}
      <RuntimeInbox session={session} goalId={goal.id} />
      {decisions.map((d) => (
        <Decision key={d.id} decision={d} session={session} />
      ))}
      <div className="tm-actions">
        {data.bots.some((b) => !b.archived && b.id === goal.owner_id) && (
          <button className="tm-action primary" onClick={() => navigate('chat', goal.owner_id, goal.id)}>
            <IconChat />
            {t('Chat with owner', '找负责人对话')}
          </button>
        )}
        {goal.workspace && (
          <button
            className="tm-action"
            onClick={() =>
              void window.openyak.showGoalWorkspace(data.project_id, goal.id).catch(session.report)
            }
          >
            <IconFolder />
            {t('Open working folder', '查看工作目录')}
          </button>
        )}
      </div>
      <GoalControls key={goal.version} session={session} goal={goal} />
      {goal.objective !== goalHeading(goal) && (
        <details className="tm-details">
          <summary>{t('Original goal and acceptance criteria', '原始目标与验收要求')}</summary>
          <p className="tm-text">{goal.objective}</p>
        </details>
      )}
      <Progress goal={goal} session={session} />
      <details className="tm-details">
        <summary>{t('Activity', '协作过程')} · {events.length}</summary>
        {events.map((e) => (
          <article key={e.id} className="tm-event">
            <small>
              {e.bot_id ? botName(data, e.bot_id) + ' · ' : ''}
              {eventLabels[e.kind] ?? e.kind} · {stamp(e.created_at)}
            </small>
            <p className="tm-text">{e.text}</p>
          </article>
        ))}
      </details>
      <details className="tm-details">
        <summary>{t(`Runs and usage · ${goal.turns} run${goal.turns === 1 ? '' : 's'}`, `运行与用量 · 已调用 ${goal.turns} 次`)}</summary>
        {attempts.map((attempt) => (
          <Diagnostic key={attempt.id} session={session} attempt={attempt} />
        ))}
      </details>
    </div>
  )
}

function ProjectBrief({ session }: { session: Session }) {
  const { data, busy, mutate } = session
  const [draft, edit] = useState<{ value: string; revision: number } | null>(null)
  if (!data.project_brief && !draft) return null
  const stale = draft && draft.revision !== data.brief_revision
  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!draft || stale) return
    const next = await mutate('team.brief', { project_brief: draft.value, revision: draft.revision })
    if (next) edit(null)
  }
  return (
    <section className="tm-box tm-project-brief" aria-label={t('Project brief', '项目档案')}>
      <div className="tm-row">
        <h3>{t('Project brief', '项目档案')}</h3>
        {!draft && (
          <button
            className="tm-link"
            aria-label={t('Edit project brief', '编辑项目档案')}
            onClick={() => edit({ value: data.project_brief, revision: data.brief_revision })}
          >
            {t('Edit', '编辑')}
          </button>
        )}
      </div>
      {draft ? (
        <form className="tm-form" onSubmit={save}>
          <textarea
            autoFocus
            aria-label={t('Project brief', '项目档案')}
            maxLength={8000}
            rows={7}
            value={draft.value}
            readOnly={busy}
            onChange={(event) => edit({ ...draft, value: event.target.value })}
          />
          <div className="tm-actions end">
            <small className="push" role="status">
              {stale ? t('The brief has changed. Copy your edits, cancel, and reopen the brief.', '档案已更新。请保留你的修改，取消后重新编辑。') :
                draft.value.trim() ? t('All Bots in this project can read the brief.', '项目内的所有 Bot 都能看到这份档案。') : t('Saving will clear the project brief.', '保存后将清空项目档案。')}
            </small>
            <button type="button" className="tm-link" disabled={busy} onClick={() => edit(null)}>{t('Cancel', '取消')}</button>
            <button className="tm-action primary" disabled={busy || !!stale || draft.value.trim() === data.project_brief}>
              {t('Save brief', '保存档案')}
            </button>
          </div>
        </form>
      ) : <Report text={data.project_brief} />}
    </section>
  )
}

export function Overview({ session, name, showBrief }: { session: Session; name: string; showBrief?: boolean }) {
  const { data, navigate, runtime } = session
  const pending = pendingCount(data) + runtime.permissions.length + runtime.elicitations.length
  const waiting = new Set(data.decisions.filter((d) => d.status === 'open').map((d) => d.goal_id))
  const urgency = (g: Goal) => waiting.has(g.id) ? 2 : ['failed', 'paused'].includes(g.status) ? 1 : 0
  const goals = sortGoals(data.goals).sort((a, b) => urgency(b) - urgency(a))
  const open = goals.filter(openGoal).length
  const delivered = goals.filter(g => g.status === 'delivered').length
  const contact =
    data.bots.find((b) => b.id === data.settings.default_bot_id && !b.archived && !b.paused) ??
    data.bots.find((b) => !b.archived && !b.paused)
  return (
    <div className="tm-page tm-overview">
      <div className="tm-row">
        <h2>{name}</h2>
        {contact && (
          <button className="tm-action primary" onClick={() => navigate('chat', contact.id)}>
            <IconChat />{t(`Chat with ${contact.name}`, `找${contact.name}对话`)}
          </button>
        )}
      </div>
      <p className="tm-sub">
        {goals.length || pending
          ? t(`${open} active goal${open === 1 ? '' : 's'} · ${delivered} delivered`, `${open} 个在办目标 · ${delivered} 个已交付`)
          : data.project_brief ? t('Project brief confirmed. No active goals yet.', '项目方向已确认，还没有在办目标。') : t('Talk to your project lead about an improvement or assign a goal.', '和负责人聊聊想改进的地方，也可以直接交办目标。')}
        {!!pending && (
          <button className="tm-action amber" onClick={() => navigate('inbox')}>
            {t(`${pending} decision${pending === 1 ? '' : 's'} pending`, `${pending} 项待决定`)}<IconChevronRight size={14} />
          </button>
        )}
      </p>
      {data.project_brief && goals.length ? (
        <details className="tm-details" open={showBrief}>
          <summary>{t('Project brief', '项目档案')}</summary>
          <ProjectBrief session={session} />
        </details>
      ) : <ProjectBrief session={session} />}
      {goals.map((g) => {
        const review = reviewFor(data, g)
        const work = data.work.filter((w) => w.goal_id === g.id && w.status !== 'cancelled')
        return (
          <article key={g.id} className="tm-box">
            <div className="tm-row">
              <button className="tm-title" onClick={() => navigate('goal', g.id)}>
                {goalHeading(g)}
              </button>
              <Status
                goal={g}
                pending={waiting.has(g.id)}
              />
            </div>
            <p className="tm-sub">
              {ownerAndTime(data, g)}
              {!!work.length &&
                ` · ${work.filter((w) => w.status === 'accepted').length} / ${work.length} ${t('complete', '已完成')}`}
            </p>
            <p className="tm-cut">{goalSummary(data, g)}</p>
            {g.status === 'delivered' && (
              <p className="tm-cut tm-review">
                <span className={review ? 'tm-reviewed' : 'tm-sub'}>{reviewLabel(data, g)}</span>
                {review?.review_note && ` · ${reviewExcerpt(review.review_note)}`}
              </p>
            )}
            <div className="tm-actions">
              <button className="tm-link" onClick={() => navigate('goal', g.id)}>
                {t('View details', '查看详情')}
                <IconChevronRight />
              </button>
              {data.bots.some((b) => !b.archived && b.id === g.owner_id) && (
                <button className="tm-link" onClick={() => navigate('chat', g.owner_id, g.id)}>
                  {t('Ask owner', '问负责人')}
                </button>
              )}
            </div>
          </article>
        )
      })}
    </div>
  )
}

export function Portfolio({
  projects,
  select,
  projectId,
  requests,
}: {
  projects: PortfolioProject[]
  projectId: string
  select: (id: string) => void
  requests: RuntimeRequests
}) {
  return (
    <div className="tm-page">
      <h2>{t('All projects', '全部项目')}</h2>
      <p className="tm-sub">{t('Each project has its own team, folder, and memory. Open a project to see details and respond to requests.', '各项目的成员、工作目录和记忆独立。切换项目后可查看详情和答复请求。')}</p>
      {projects.map((p) => {
        const runtime = [...requests.permissions, ...requests.elicitations].filter(
          (r) => r.request.project_id === p.project_id,
        )
        const pending = p.pending + runtime.length
        const members = p.bots.filter((b) => !b.archived).length
        const active = p.goals.filter(openGoal).length
        return (
          <article key={p.project_id} className="tm-box">
            <div className="tm-row">
              <button className="tm-title" onClick={() => select(p.project_id)}>
                {p.name}
              </button>
              {pending > 0 ? (
                <span className="tm-badge pending">{pending} {t('pending', '项待处理')}</span>
              ) : (
                projectId === p.project_id && <span className="tm-badge">{t('Current project', '当前项目')}</span>
              )}
            </div>
            <p className="tm-sub">
              {t(
                `${members} Bot${members === 1 ? '' : 's'} · ${active} active goal${active === 1 ? '' : 's'}`,
                `${members} 位成员 · ${active} 个在办目标`,
              )}
            </p>
            {sortGoals(p.goals)
              .slice(0, 3)
              .map((g) => (
                <div key={g.id} className="tm-row tm-event">
                  <span className="tm-name">{goalHeading(g)}</span>
                  <Status goal={g} />
                </div>
              ))}
            <button className="tm-link" onClick={() => select(p.project_id)}>
              {t('Open project', '打开项目')}
              <IconChevronRight />
            </button>
          </article>
        )
      })}
    </div>
  )
}
