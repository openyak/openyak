import { t } from '../locale'
import { createPortal } from 'react-dom'
import { SidebarIcon } from '@phosphor-icons/react/dist/csr/Sidebar'
import { TargetIcon } from '@phosphor-icons/react/dist/csr/Target'
import { CheckCircleIcon } from '@phosphor-icons/react/dist/csr/CheckCircle'
import { CalendarDotsIcon } from '@phosphor-icons/react/dist/csr/CalendarDots'
import { NoteIcon } from '@phosphor-icons/react/dist/csr/Note'
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { SlidersHorizontalIcon } from '@phosphor-icons/react/dist/csr/SlidersHorizontal'
import type { Bot, Goal, TeamPrediction } from '../../../shared/team'
import {
  IconArrowUp,
  IconChevronRight,
  IconChevronDown,
  IconFolder,
  IconStop,
  IconCopy,
  IconCheck,
  IconChat,
  IconClose,
} from '../icons'
import { Avatar, BotOptions, Priority, Status, Picker } from './common'
import { Report } from './Report'
import { Delivery, DeliveryResult } from './Delivery'
import { Decision, GoalControls, Progress, RuntimeInbox } from './TeamGoals'
import { EnableCodex, InsertText, useConnection } from './StartChat'
import { Proposal } from './Proposal'
import {
  botName, chatActivity, elapsedTime, emptyDraft, goalHeading, goalSummary, isPeriodicReport, isTeamUpdate, latestFailures,
  openGoal, sortGoals, stamp, versions, type ChatDraft, type Session,
} from './model'

// The live clock must not cause each Markdown message to re-render every second.
function Elapsed({ from }: { from: string }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const duration = elapsedTime(from, now)
  return duration ? <span title={t('Time since assignment, including waits', '自交办起，含等待时间')}>{t(`Elapsed ${duration}`, `已用 ${duration}`)}</span> : null
}

function MessageTools({ text, time, report }: { text: string; time: string; report: Session['report'] }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const clear = window.setTimeout(() => setCopied(false), 1600)
    return () => window.clearTimeout(clear)
  }, [copied])
  return (
    <div className="tm-message-tools">
      <button
        className="icon-btn small"
        aria-label={copied ? t('Copied', '已复制') : t('Copy message', '复制消息')}
        title={copied ? t('Copied', '已复制') : t('Copy message', '复制消息')}
        onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true), report)}
      >
        {copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
      </button>
      <time dateTime={time}>{stamp(time)}</time>
    </div>
  )
}

function GoalRail({ session, goal, bot }: { session: Session; goal?: Goal; bot: Bot }) {
  const { data, navigate } = session
  const reports = data.bots.filter((member) => member.manager_id === bot.id && !member.archived)
  if (!goal)
    return (
      <aside className="tm-rail" aria-label={t('Member profile', '成员资料')}>
        <h3>{t('Responsibilities', '岗位职责')}</h3>
        <p className="tm-text">{bot.brief}</p>
        <h3>{t('Reporting lines', '汇报关系')}</h3>
        <p>{t(`Reports to ${botName(data, bot.manager_id)}`, `向${botName(data, bot.manager_id)}汇报`)}</p>
        {reports.map((member) => (
          <button key={member.id} className="tm-nav" onClick={() => navigate('chat', member.id)}>
            <Avatar bot={member} />
            <span className="tm-name">{member.name}</span>
            <small className="tm-name">{member.role}</small>
          </button>
        ))}
        <button className="tm-link" onClick={() => navigate('roster')}>
          {t('Manage team', '管理团队成员')}
          <IconChevronRight />
        </button>
      </aside>
    )
  return (
    <aside className="tm-rail" aria-label={t('Current goal', '当前目标')}>
      <div className="tm-row">
        <b>{t('Current goal', '当前目标')}</b>
        <Status
          goal={goal}
          pending={data.decisions.some((d) => d.goal_id === goal.id && d.status === 'open')}
        />
      </div>
      <h2>{goalHeading(goal)}</h2>
      <small>
        {t(`Led by ${botName(data, goal.owner_id)}`, `${botName(data, goal.owner_id)}负责`)} · {stamp(goal.updated_at)}
      </small>
      <h3>{goal.status === 'delivered' ? t('Delivery summary', '交付结论') : t('Latest update', '最近进展')}</h3>
      <p className="tm-cut">{goalSummary(data, goal)}</p>
      <button className="tm-action" onClick={() => navigate('goal', goal.id)}>
        {openGoal(goal) ? t('View and manage goal', '查看详情与进度控制') : t('View results and review', '查看成果与验收')}
        <IconChevronRight />
      </button>
      <Progress session={session} goal={goal} compact />
      {goal.workspace && (
        <button
          className="tm-link"
          onClick={() =>
            void window.openyak.showGoalWorkspace(data.project_id, goal.id).catch(session.report)
          }
        >
          <IconFolder />
          {t('Show working folder', '查看工作目录')}
        </button>
      )}
    </aside>
  )
}

// A notification can beat the snapshot containing the reply. Register the
// outgoing client ID first, then wait for both halves before showing anything.
function usePrediction(enabled: boolean, projectId: string, botId: string, goalId?: string) {
  const [candidate, setCandidate] = useState<{ id: string; text?: string }>()
  useEffect(() => {
    if (!enabled) return
    const unsubscribe = window.openyak.onNotification((event) => {
      if (event.method !== 'team.prediction') return
      const prediction = event.params as TeamPrediction | null
      if (prediction?.project_id !== projectId || prediction.bot_id !== botId) return
      const text = typeof prediction.text === 'string' ? prediction.text.trim() : ''
      if (!text || text.length > 16000) return
      setCandidate((pending) =>
        pending && pending.id === prediction.client_id && !pending.text ? { ...pending, text } : pending,
      )
    })
    return () => {
      unsubscribe()
      setCandidate(undefined)
    }
  }, [enabled, projectId, botId, goalId])
  return {
    candidate,
    expect: (id: string) => setCandidate(enabled ? { id } : undefined),
    dismiss: () => setCandidate(undefined),
  }
}

export function TeamChat({
  enableCodex,
  session,
  bot,
  draft,
  updateDraft,
  focusTarget,
  tools,
  unreadReport,
  markRead,
}: {
  enableCodex: () => void
  session: Session
  bot: Bot
  draft: ChatDraft
  updateDraft: (patch: Partial<ChatDraft>) => void
  focusTarget: boolean
  tools: HTMLDivElement | null
  unreadReport?: string
  markRead: (bot: string, message: string) => void
}) {
  const connection = useConnection()
  const [showRail, setShowRail] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  const closeRail = () => {
    setShowRail(false)
    toggle.current?.focus()
  }
  useEffect(() => {
    if (!showRail) return
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing && !document.querySelector('dialog[open]')) closeRail()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [showRail])
  const { data, mutate, busy, engines, navigate, runtime } = session
  const { text, assign, expanded, priority, reviewer, title, target, base, readOnly } = draft
  const transcript = useRef<HTMLDivElement>(null)
  const reportMessage = useRef<HTMLElement>(null)
  const flow = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const client = useRef<{ key: string; id: string } | null>(null)
  const submitting = useRef(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const messages = data.messages.filter((message) => message.bot_id === bot.id)
  const secretary = data.bots.find(b => b.system_role === 'secretary' && !b.paused && !b.archived)
  const welcome = messages.length === 1 && messages[0].client_id?.startsWith('welcome:') && !assign
    ? messages[0].text.split('\n\n')
    : null
  const failures = latestFailures(messages)
  const proposals = new Map(data.proposals.map((p) => [p.id, p]))
  const dialogs = data.attempts.filter(
    (a) => a.bot_id === bot.id && a.kind === 'dialog' && (a.status === 'running' || a.status === 'queued'),
  )
  const goals = sortGoals(data.goals)
  const deliveries = versions(data)
  const origin = deliveries.find((g) => g.id === (assign ? base : target))
  const selectTarget = (id: string) => {
    updateDraft({ target: id, base: '', assign: false })
    input.current?.focus()
  }
  const related = new Set(
    data.work.filter((w) => w.bot_id === bot.id || w.reviewer_id === bot.id).map((w) => w.goal_id),
  )
  const current = data.goals.find((g) => g.id === target)
  const canPropose = bot.engine === 'codex' && !current?.client_id?.startsWith('external:')
  const lead = !bot.manager_id || data.bots.some((m) => !m.archived && m.manager_id === bot.id)
  const activity = chatActivity(data, bot.id, target)
  const goal = current ?? activity?.goal ?? goals.find((g) => g.owner_id === bot.id || related.has(g.id))
  const mine = data.goals.filter((g) => g.owner_id === bot.id && openGoal(g))
  const decisions = data.decisions.filter(
    (d) => d.status === 'open' && mine.some((g) => g.id === d.goal_id),
  )
  const forBot = (item: { request: { bot_id?: string; task_id: string } }) =>
    item.request.bot_id === bot.id ||
    data.attempts.some((a) => a.task_id === item.request.task_id && a.bot_id === bot.id)
  const approvals = {
    ...runtime,
    permissions: runtime.permissions.filter(forBot),
    elicitations: runtime.elicitations.filter(forBot),
  }
  const disabled = bot.paused || !data.settings.enabled || !engines.includes(bot.engine)
  const controls = activity || decisions.length + approvals.permissions.length + approvals.elicitations.length
  const [focused, setFocused] = useState(false)
  const hintId = useId()
  const enabled = session.predictions && canPropose && !assign && !disabled
  const { candidate, expect, dismiss } = usePrediction(enabled, data.project_id, bot.id, current?.id)
  const latest = messages.at(-1)
  const suggestion = enabled && focused && !text && !busy && !dialogs.length &&
    latest?.role === 'bot' && latest.client_id === candidate?.id && latest.goal_id === (current?.id ?? null)
    ? candidate?.text
    : undefined
  const acceptSuggestion = () => {
    if (!suggestion) return
    updateDraft({ text: suggestion })
    dismiss()
    input.current?.focus()
  }

  useEffect(() => {
    if (!unreadReport || !reportMessage.current) return
    let visible = false
    const read = () => {
      if (visible && document.hasFocus()) markRead(bot.id, unreadReport)
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting
      read()
    }, { root: transcript.current })
    observer.observe(reportMessage.current)
    window.addEventListener('focus', read)
    return () => {
      observer.disconnect()
      window.removeEventListener('focus', read)
    }
  }, [bot.id, unreadReport, markRead])
  // Keep the latest message visible when resizing or opening progress.
  // Leave the reader's position untouched while browsing older messages.
  useLayoutEffect(() => {
    const scroller = transcript.current
    if (!scroller || !flow.current) return
    const follow = () => {
      if (stick.current) scroller.scrollTop = scroller.scrollHeight
    }
    const observer = new ResizeObserver(follow)
    observer.observe(scroller)
    observer.observe(flow.current)
    follow()
    return () => observer.disconnect()
  }, [])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!text.trim() || disabled || busy || submitting.current) return
    submitting.current = true
    if (bot.engine === 'codex' && !await connection.check()) {
      submitting.current = false
      return
    }
    // A shorthand follow-up only makes sense in the original private dialog.
    // Never send it as a stand-alone work order or broadcast a transcript.
    const followUp = assign && canPropose && messages.some(m => m.role === 'user') &&
      /刚才|刚刚|上面|之前|照旧|照做|就这样|按.{0,8}(说|聊|讨论|方案)|^(开始|继续|做吧|可以|好的?)[吧了。！! ]*$|as (discussed|above|agreed)|go ahead|do (it|that)|same as|proceed|previous|earlier|what we/i.test(text)
    if (followUp && (readOnly || reviewer || base || title.trim() || priority !== emptyDraft.priority)) {
      submitting.current = false
      session.report(t('Write out the full requirements to keep your assignment options, or return to chat to discuss a plan.',
        '请写全要求以保留交办选项，或返回对话，让负责人根据刚才的讨论拟定方案。'))
      return
    }
    const direct = assign && !followUp
    const params = {
      bot_id: bot.id,
      expected_bot_revision: bot.revision,
      text: text.trim(),
      ...(direct
        ? {
            reviewer_id: reviewer || null, title: title.trim() || undefined, priority, read_only: readOnly,
            ...(base ? { base_goal_id: base === 'source' ? null : base } : {}),
          }
        : { goal_id: current?.id, predictions: session.predictions }),
    }
    const key = JSON.stringify([assign, params])
    if (client.current?.key !== key) client.current = { key, id: crypto.randomUUID() }
    const id = client.current.id
    stick.current = true
    expect(id)
    const next = await mutate(direct ? 'goal.create' : 'dialog.send', { ...params, client_id: id })
    submitting.current = false
    if (!next) {
      dismiss()
      return
    }
    client.current = null
    if (direct) {
      updateDraft({ ...emptyDraft, target: next.goals.find((g) => g.client_id === id)?.id ?? '' })
    } else updateDraft({ text: '', assign: false })
    input.current?.focus()
  }

  return (
    <div className="tm-chat">
      {tools &&
        createPortal(
          <button
            ref={toggle}
            className="tm-rail-toggle"
            aria-label={
              goal ? (showRail ? t('Hide progress', '收起进度') : t('Show progress', '展开进度')) : showRail ? t('Hide member profile', '收起成员资料') : t('Show member profile', '展开成员资料')
            }
            aria-expanded={showRail}
            title={showRail ? t('Hide sidebar', '收起侧栏') : goal ? t('View progress', '查看工作进度') : t('View member profile', '查看成员资料')}
            onClick={() => setShowRail(!showRail)}
          >
            {goal ? (
              <Status
                goal={goal}
                pending={data.decisions.some((d) => d.goal_id === goal.id && d.status === 'open')}
              />
            ) : (
              <span>{t('Member profile', '成员资料')}</span>
            )}
            <SidebarIcon size={19} mirrored weight={showRail ? 'fill' : 'regular'} />
          </button>,
          tools,
        )}
      <div className={(messages.length && !welcome) || controls ? 'tm-column' : 'tm-column empty'}>
        <div
          ref={transcript}
          className="tm-transcript"
          role="log"
          aria-label={t(`Chat with ${bot.name}`, `与${bot.name}的对话`)}
          onScroll={(event) => {
            const el = event.currentTarget
            stick.current = el.scrollHeight - el.clientHeight - el.scrollTop < 56
          }}
        >
          <div className="tm-flow" ref={flow}>
            {welcome && (
              <div className="tm-greeting">
                <h2>{welcome[0]}</h2>
                <p className="tm-text">{t(
                  `I’m ${bot.name}, your project lead for ${session.projectName}. I’ll work out the details and bring in help as needed.${secretary ? ` ${secretary.name} will keep you updated.` : ''}`,
                  `我是${bot.name}，负责推进「${session.projectName}」。我会和你理清需求、按需找人。${secretary ? `秘书${secretary.name}会帮你跟进进度。` : ''}`
                )}</p>
              </div>
            )}
            {!messages.length && (
              <div className="tm-greeting">
                <h2>{assign ? t(`What should ${bot.name} work on?`, `交给${bot.name}什么任务？`) : t(`Chat with ${bot.name}`, `和${bot.name}聊聊`)}</h2>
                <p className="tm-text">{bot.brief}</p>
              </div>
            )}
            {!welcome && messages.map((message) => {
              const proposal = proposals.get(message.id)
              const linked = data.goals.find((g) => g.id === message.goal_id)
              const start = linked && linked.client_id && linked.client_id === message.client_id
              return (
                <article
                  key={message.id}
                  ref={unreadReport === message.id ? reportMessage : undefined}
                  className={`tm-message ${message.role}`}
                >
                  <div>
                    {isTeamUpdate(message) && (
                      <div className="tm-report-label">
                        {message.client_id?.startsWith('schedule:') && message.client_id.endsWith(':once')
                          ? <><CalendarDotsIcon size={16} /><span>{t('Reminder', '单次提醒')}</span></>
                          : isPeriodicReport(message)
                          ? <><CalendarDotsIcon size={16} /><span>{t('Scheduled report', '定期汇报')}</span></>
                          : <><NoteIcon size={16} /><span>{t('Project update', '项目简报')}</span></>}
                        <time dateTime={message.created_at}>{stamp(message.created_at)}</time>
                      </div>
                    )}
                    {linked && (
                      <button
                        type="button"
                        className="tm-topic"
                        title={goalHeading(linked)}
                        onClick={() => navigate('goal', linked.id)}
                      >
                        {start && message.role === 'bot' ? (
                          <CheckCircleIcon size={16} />
                        ) : (
                          <TargetIcon size={15} />
                        )}
                        <span className="tm-name">
                          {message.role === 'user' ? (
                            start ? (
                              t('Assigned', '已交办')
                            ) : (
                              t('Linked goal', '关联目标')
                            )
                          ) : (
                            <>
                              {start ? t('Delivered', '交付') : t('Linked goal', '关联目标')} · {goalHeading(linked)}
                            </>
                          )}
                        </span>
                        <IconChevronRight size={14} />
                      </button>
                    )}
                    {start && linked.status === 'delivered' && message.role === 'bot' ? (
                      <>
                        <DeliveryResult session={session} goal={linked} />
                        <Delivery session={session} goal={linked} onContinue={() => selectTarget(linked.id)} />
                      </>
                    ) : message.role === 'bot' && !message.client_id?.startsWith('welcome:') && !message.client_id?.startsWith('secretary:') ? (
                      <Report text={message.text} session={session} goal={linked} />
                    ) : (
                      <div className="tm-text">{message.text}</div>
                    )}
                    {linked?.status === 'failed' && linked.owner_id === bot.id && failures.get(linked.id) === message.id && (
                      <div className="tm-recovery">
                        <GoalControls session={session} goal={linked} recoveryOnly />
                      </div>
                    )}
                    {message.role === 'system' && message.id === latest?.id && bot.engine === 'codex' &&
                      messages.some(m => m.role === 'user' && m.client_id === message.client_id) && (
                      <div className="tm-actions">
                        <button className="tm-action" disabled={busy || !!text} onClick={() => {
                          const original = messages.find(m => m.role === 'user' && m.client_id === message.client_id)!
                          updateDraft({ text: original.text, assign: false, target: original.goal_id ?? '' })
                          input.current?.focus()
                        }}>{t('Restore message', '恢复原消息')}</button>
                        <button className="tm-link" onClick={connection.connect}>{t('Sign in with ChatGPT', '使用 ChatGPT 登录')}</button>
                      </div>
                    )}
                    {proposal && <Proposal session={session} proposal={proposal} onAssigned={selectTarget} />}
                    <MessageTools text={message.text} time={message.created_at} report={session.report} />
                  </div>
                </article>
              )
            })}
            {!!dialogs.length && (
              <div className="tm-actions">
                <span className="tm-pulse" />
                <small>
                  {dialogs[0].status === 'running'
                    ? t(`${bot.name} is replying`, `${bot.name}正在回复`)
                    : t(`Waiting for ${bot.name}`, `${bot.name}等待回复`)}
                </small>
                <button
                  disabled={busy}
                  className="tm-link"
                  onClick={() => void mutate('attempt.cancel', { attempt_id: dialogs[0].id })}
                >
                  <IconStop />
                  {canPropose ? t('Stop reply', '停止回复') : t('Stop request', '停止本次咨询')}
                </button>
              </div>
            )}
            {decisions.map((d) => (
              <Decision session={session} key={d.id} decision={d} />
            ))}
            <RuntimeInbox session={{ ...session, runtime: approvals }} />
          </div>
        </div>
        <div className="tm-compose-shell">
          {activity && (
            <div className="tm-activity-row">
            <button
              type="button"
              className={`tm-activity ${activity.state}`}
              aria-expanded={showRail}
              aria-label={t(`${showRail ? 'Hide' : 'Show'} progress for ${goalHeading(activity.goal)}`, `${showRail ? '收起' : '查看'}「${goalHeading(activity.goal)}」进度`)}
              title={goalHeading(activity.goal)}
              onClick={() => setShowRail(!showRail)}
            >
              <span className="tm-pulse" />
              <span className="tm-activity-copy" role="status">
                <span className="tm-activity-stage">
                  <span className="tm-name">{activity.phase}</span>
                  {activity.multiple && <span className="tm-name"> · {goalHeading(activity.goal)}</span>}
                </span>
                {activity.reason && <span className="tm-activity-note tm-cut">{activity.reason}</span>}
              </span>
              {activity.state !== 'paused' && <Elapsed key={activity.goal.id} from={activity.goal.created_at} />}
              <IconChevronRight size={14} />
            </button>
            {activity.state !== 'paused' && activity.goal.owner_id === bot.id && (
              <button className="tm-link" disabled={busy}
                aria-label={t(`Pause ${goalHeading(activity.goal)}`, `暂停「${goalHeading(activity.goal)}」`)}
                onClick={() => void mutate('goal.pause', {goal_id: activity.goal.id})}>
                {t('Pause', '暂停')}
              </button>
            )}
            </div>
          )}
          {activity?.state === 'paused' && activity.goal.owner_id === bot.id && (
            <div className="tm-recovery">
              <GoalControls key={activity.goal.id} session={session} goal={activity.goal} recoveryOnly />
            </div>
          )}
          {connection.notice}
          {disabled && !bot.paused && data.settings.enabled && bot.engine === 'codex' ? (
            <EnableCodex enable={enableCodex} />
          ) : disabled ? (
            <div className="tm-disabled">
              {bot.paused
                ? t('This member is paused.', '这位成员已暂停。')
                : !data.settings.enabled
                  ? t('Enable the team to continue.', '请先启用团队。')
                  : t('Runtime unavailable. Check bot or app settings.', '当前引擎不可用，请检查 Bot 设置或应用设置。')}
              <button className="tm-link" onClick={() => navigate('roster')}>
                {t('Manage members', '管理成员')}
              </button>
            </div>
          ) : (
            <form className="tm-compose" onSubmit={submit}>
              {assign && canPropose && <p className="tm-sub">{t('Quick assignment starts immediately. Include all requirements, or return to chat for a plan.', '快捷交办会直接开始。请写全要求，或返回对话，先和负责人确认方案。')}</p>}
              {assign && expanded && (
                <div className="tm-form">
                  <label>
                    {t('Goal title', '目标标题')}
                    <input
                      maxLength={80}
                      placeholder={t('Optional. Defaults to the first line.', '可选，默认使用第一行')}
                      value={title}
                      onChange={(e) => updateDraft({ title: e.target.value })}
                    />
                  </label>
                  <div className="tm-grid">
                    <label>
                      {t('Independent reviewer', '独立复核人')}
                      <Picker value={reviewer} onChange={(event) => updateDraft({ reviewer: event.target.value })}>
                        <option value="">{t('Let the lead choose', '由负责人安排')}</option>
                        <BotOptions bots={data.bots} omit={bot.id} />
                      </Picker>
                    </label>
                    <Priority value={priority} onChange={(priority) => updateDraft({ priority })} />
                  </div>
                  {!!deliveries.length && (
                    <label>
                      {t('Starting point', '从哪里开始')}
                      <Picker value={base} onChange={(e) => updateDraft({ base: e.target.value })}>
                        <option value="">{data.managed ? t('Continue from the latest delivery', '自动接续最近交付') : t('Original project folder', '项目原目录')}</option>
                        {data.managed && <option value="source">{t('Original project folder', '项目原目录')}</option>}
                        {deliveries.map((g) => (
                          <option key={g.id} value={g.id}>{goalHeading(g)} · {stamp(g.updated_at)}</option>
                        ))}
                      </Picker>
                    </label>
                  )}
                  <label className="tm-check">
                    <input type="checkbox" checked={readOnly} onChange={(e) => updateDraft({ readOnly: e.target.checked })} />
                    {t('Read-only. No file changes.', '只读，不修改文件')}
                  </label>
                </div>
              )}
              {origin && !(assign && expanded) && (
                <div className="tm-version-hint">
                  <span className="tm-name" title={goalHeading(origin)}>
                    {t('Based on', '基于')} {goalHeading(origin)} · {stamp(origin.updated_at)}{t(' · Original kept', '，保留原版')}
                  </span>
                  <button type="button" className="icon-btn small" aria-label={t('Clear selected version', '取消指定版本')}
                    disabled={busy} onClick={() => assign ? updateDraft({ base: '' }) : selectTarget('')}>
                    <IconClose size={14} />
                  </button>
                </div>
              )}
              <div className="tm-prompt-field">
                <textarea
                  ref={input}
                  autoFocus={(!!welcome || focusTarget) && !disabled}
                  value={text}
                  readOnly={busy || connection.checking}
                  maxLength={16000}
                  rows={1}
                  aria-label={t(`Message ${bot.name}`, `发给${bot.name}`)}
                  aria-describedby={suggestion ? hintId : undefined}
                  aria-keyshortcuts={suggestion ? 'Tab Escape' : undefined}
                  placeholder={suggestion ? '' : assign ? t('Describe the outcome and requirements…', '描述要交付的成果和要求…') : welcome
                    ? t('Share your idea or give me a first task…', '说说你的想法，或直接交给我第一件事…')
                    : canPropose && bot.system_role === 'secretary'
                    ? t('Ask for an update or schedule a report…', '问问最近的进展，或让我安排汇报…')
                    : canPropose && lead
                    ? t(`Ask ${bot.name} about progress, project ideas or team changes…`, `和${bot.name}聊进展、项目改进或团队调整…`)
                    : t(`Message ${bot.name}…`, `给${bot.name}发消息…`)}
                  onFocus={() => setFocused(true)}
                  onBlur={() => setFocused(false)}
                  onCompositionStart={dismiss}
                  onChange={(event) => {
                    dismiss()
                    updateDraft({ text: event.target.value })
                  }}
                  onKeyDown={(event) => {
                    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return
                    if (suggestion && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
                      if (event.key === 'Tab') {
                        event.preventDefault()
                        acceptSuggestion()
                        return
                      }
                      if (event.key === 'Escape') {
                        event.preventDefault()
                        event.stopPropagation()
                        dismiss()
                        return
                      }
                    }
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault()
                      event.currentTarget.form?.requestSubmit()
                    }
                  }}
                />
                {suggestion && (
                  <div className="tm-prediction">
                    <span className="tm-prediction-text" aria-hidden="true">{suggestion}</span>
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label={t('Accept suggestion', '采纳联想')}
                      title={t('Press Tab to accept or Esc to dismiss', '按 Tab 填入，按 Esc 忽略')}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={acceptSuggestion}
                    >
                      Tab
                    </button>
                  </div>
                )}
                <span id={hintId} className="sr-only" role="status">
                  {suggestion && t(`Suggestion “${suggestion}”. Press Tab to accept or Esc to dismiss.`, `联想内容为“${suggestion}”。按 Tab 填入，按 Esc 忽略。`)}
                </span>
              </div>
              <div className="tm-compose-header">
                {canPropose && !assign && (
                  <InsertText text={text} disabled={busy || connection.checking} insert={value => updateDraft({ text: value })} />
                )}
                {canPropose && !assign ? (
                  <button type="button" className="tm-link tm-quick" disabled={busy || connection.checking}
                    title={t('Advanced assignment', '高级交办')} aria-label={t('Assign goal', '交办目标')}
                    onClick={() => {updateDraft({assign:true, base:base || origin?.id || ''}); input.current?.focus()}}>
                    <SlidersHorizontalIcon size={17} />
                  </button>
                ) : <div className="tm-switch" role="group" aria-label={t('Message mode', '发送方式')}>
                  <button
                    title={canPropose ? t('Discuss ideas or ask for a plan to approve before work starts', '讨论想法或让负责人拟定方案，确认后执行') : t('Ask for updates or discuss ideas in read-only mode', '只读咨询，了解进展或讨论想法')}
                    type="button"
                    aria-pressed={!assign}
                    disabled={busy}
                    onClick={() => {
                      updateDraft({ assign: false })
                      input.current?.focus()
                    }}
                  >
                    <IconChat size={16} />
                    {canPropose ? t('Chat', '对话') : t('Ask', '咨询')}
                  </button>
                  <button
                    type="button"
                    aria-pressed={assign}
                    disabled={busy}
                    title={t('Assign a goal and allow delegation within existing permissions', '交由负责人执行，允许按权限派工')}
                    onClick={() => {
                      updateDraft({ assign: true, base: base || origin?.id || '' })
                      input.current?.focus()
                    }}
                  >
                    <TargetIcon size={16} />
                    {t('Assign goal', '交办目标')}
                  </button>
                </div>}
                {assign ? (
                  <button
                    className="tm-link"
                    type="button"
                    onClick={() => updateDraft({ expanded: !expanded })}
                    aria-expanded={expanded}
                  >
                    <SlidersHorizontalIcon size={16} />
                    {readOnly ? t('Read-only', '只读') : reviewer ? t('Reviewer selected', '已指定复核人') : t('Requirements', '交付要求')}
                  </button>
                ) : (
                  !!goals.length && (
                    <label className="tm-scope" title={current ? goalHeading(current) : t('All goals', '所有目标')}>
                      <span className="tm-name">{origin ? t('Switch goal', '切换目标') : current ? goalHeading(current) : t('All updates', '全部进展')}</span>
                      <IconChevronDown size={14} />
                      <Picker
                        value={current?.id ?? ''}
                        aria-label={t('Linked goal', '关联目标')}
                        disabled={busy}
                        onChange={(e) => selectTarget(e.target.value)}
                      >
                        <option value="">{t('All updates', '全部进展')}</option>
                        {goals.map((g) => (
                          <option key={g.id} value={g.id}>
                            {goalHeading(g)}
                          </option>
                        ))}
                      </Picker>
                    </label>
                  )
                )}
                <button
                  type="submit"
                  aria-label={assign ? t('Submit goal', '提交目标') : canPropose ? t('Send message', '发送消息') : t('Send question', '发送咨询')}
                  className="tm-send"
                  disabled={!text.trim() || busy || connection.checking}
                >
                  <IconArrowUp size={22} />
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
      {showRail && (
        <>
          <button tabIndex={-1} className="tm-rail-dismiss" aria-label={t('Close details', '关闭详情')} onClick={closeRail} />
          <div className="tm-rail-wrap">
            <button className="icon-btn small tm-rail-close" aria-label={t('Close sidebar', '关闭侧栏')} onClick={closeRail}>
              <IconClose size={16} />
            </button>
            <GoalRail session={session} goal={goal} bot={bot} />
          </div>
        </>
      )}
    </div>
  )
}
