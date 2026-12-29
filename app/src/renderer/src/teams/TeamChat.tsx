import { t } from '../locale'
import { ErrorBoundary } from '../ErrorBoundary'
import { ArrowDownIcon } from '@phosphor-icons/react/dist/csr/ArrowDown'
import { ArrowBendUpRightIcon } from '@phosphor-icons/react/dist/csr/ArrowBendUpRight'
import { DayBreak, Welcome } from './ChatHeading'
import { StreamingReply } from './StreamingReply'
import { CalendarReceipt } from './CalendarReceipt'
import './conversation.css'
import { createPortal } from 'react-dom'
import { SidebarIcon } from '@phosphor-icons/react/dist/csr/Sidebar'
import { TargetIcon } from '@phosphor-icons/react/dist/csr/Target'
import { CheckCircleIcon } from '@phosphor-icons/react/dist/csr/CheckCircle'
import { CalendarDotsIcon } from '@phosphor-icons/react/dist/csr/CalendarDots'
import { NoteIcon } from '@phosphor-icons/react/dist/csr/Note'
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { SlidersHorizontalIcon } from '@phosphor-icons/react/dist/csr/SlidersHorizontal'
import type { Bot, Goal, TeamMessage, TeamPrediction } from '../../../shared/team'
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
import { useOlderMessages } from './useOlderMessages'
import { useVoiceInput } from './useVoiceInput'
import { EnableCodex, InsertText, useConnection } from './StartChat'
import { Proposal } from './Proposal'
import {
  botName, chatActivity, elapsedTime, emptyDraft, goalHeading, goalSummary, isPeriodicReport, isTeamUpdate, latestFailures,
  openGoal, secretaryDeliveries, sortGoals, stamp, textDelivery, versions, workActivity, type ChatDraft, type Session,
} from './model'

// Only fold the error when the same request in this chat got an actual reply.
function answeredRetry(messages: TeamMessage[], index: number) {
  const original = messages[index - 1]
  const error = messages[index]
  const retry = messages[index + 1]
  const answer = messages[index + 2]
  return error.role === 'system' && !!error.client_id &&
    original?.role === 'user' && original.client_id === error.client_id &&
    retry?.role === 'user' && retry.text === original.text && retry.goal_id === original.goal_id &&
    !!retry.client_id && retry.client_id !== original.client_id &&
    answer?.role === 'bot' && answer.client_id === retry.client_id
}

// The live clock must not cause each Markdown message to re-render every second.
function Elapsed({ from, updated, delay = 0 }: { from: string; updated?: number; delay?: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  if (delay && now - Date.parse(from) < delay) return null
  const duration = elapsedTime(from, now)
  if (updated && now - updated >= 15_000) {
    const since = elapsedTime(new Date(updated).toISOString(), now)
    return <span title={t(`Total elapsed time · ${duration}`, `总用时 · ${duration}`)}>{t(`Updated ${since} ago`, `${since}前更新`)}</span>
  }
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
        <div className="tm-profile-id">
          <Avatar bot={bot} large />
          <div><h2>{bot.name}</h2><span>{bot.role}</span></div>
        </div>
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
        {openGoal(goal) ? t('Manage work', '管理这项工作') : t('View results', '查看成果')}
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
  const lastTop = useRef(0)
  const fromBottom = useRef(0)
  const [away, setAway] = useState(false)
  const client = useRef<{ key: string; id: string } | null>(null)
  const submitting = useRef(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const older = useOlderMessages(data, bot.id, session.report)
  const recent = data.messages.filter((message) => message.bot_id === bot.id)
  // Core can archive messages while an older page is on its way.
  const shown = new Set(recent.map((message) => message.id))
  const messages = [...older.messages.filter((message) => !shown.has(message.id)), ...recent]
  const secretary = data.bots.find(b => b.system_role === 'secretary' && !b.paused && !b.archived)
  const welcome = messages.length === 1 && !older.more && messages[0].client_id?.startsWith('welcome:') && !assign
    ? messages[0].text.split('\n\n')
    : null
  const failures = latestFailures(messages)
  const proposals = new Map([...older.proposals, ...data.proposals].map((p) => [p.id, p]))
  const dialogs = data.attempts.filter(
    (a) =>
      a.bot_id === bot.id && a.kind === 'dialog' && !a.call && (a.status === 'running' || a.status === 'queued'),
  )
  const running = dialogs.find(
    (a) =>
      a.status === 'running' && !a.client_id?.startsWith('schedule:') && !a.client_id?.startsWith('external:'),
  )
  const queued = dialogs.filter(
    (a) =>
      a.status === 'queued' &&
      a.client_id &&
      messages.some((m) => m.role === 'user' && m.client_id === a.client_id),
  )
  // The onboarding prompt belongs to the empty state. Queued messages
  // already have an editable slot above the composer until they start.
  const conversation = messages.filter(message =>
    !message.client_id?.startsWith('welcome:') &&
    !(message.role === 'user' && queued.some(a => a.client_id === message.client_id))
  )
  const tasks = new Set(data.attempts.filter((a) => a.kind === 'work').map((a) => a.id))
  const guidedMessages = new Set(
    data.attempts
      .filter((a) => a.status === 'done' && a.steer_attempt_id && tasks.has(a.steer_attempt_id))
      .map((a) => a.client_id),
  )
  const goals = sortGoals(data.goals)
  const deliveries = versions(data)
  const receipts = secretaryDeliveries(data)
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
      if (!stick.current) {
        const gap = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop
        setAway(gap > 100)
        fromBottom.current = scroller.scrollHeight - scroller.scrollTop
        if (gap > 38) return
        stick.current = true
      }
      scroller.scrollTop = scroller.scrollHeight
      lastTop.current = scroller.scrollTop
      setAway(false)
    }
    const observer = new ResizeObserver(follow)
    observer.observe(scroller)
    observer.observe(flow.current)
    follow()
    return () => observer.disconnect()
  }, [])

  const loadOlder = () => {
    if (!older.more || older.loading) return
    stick.current = false
    void older.load()
  }
  const oldest = messages[0]?.id
  // Rows added or removed above the reader must not move what they are reading.
  useLayoutEffect(() => {
    const el = transcript.current
    if (!el || stick.current) return
    el.scrollTop = el.scrollHeight - fromBottom.current
    lastTop.current = el.scrollTop
  }, [oldest])

  const reply = !assign && running && (running.goal_id ?? '') === (current?.id ?? '') ? running : undefined
  const work =
    !assign &&
    !running &&
    bot.engine === 'codex' &&
    data.attempts.find(
      (a) =>
        a.kind === 'work' &&
        a.bot_id === bot.id &&
        a.status === 'running' &&
        a.goal_id &&
        a.goal_id === (current?.id ?? activity?.goal.id) &&
        !data.goals.find((g) => g.id === a.goal_id)?.client_id?.startsWith('external:'),
    )
  const [sending, setSending] = useState('')
  const waitingForSlot = data.attempts.filter((a) => a.status === 'running').length >= data.settings.concurrency
  const submit = async (text: string, action: 'send' | 'hold' | 'task' = 'send') => {
    if (!text.trim() || disabled || busy || submitting.current) return
    submitting.current = true
    setSending(text)
    try {
      if (bot.engine === 'codex' && !running && !work && !connection.connected && !(await connection.check()))
        return
      // A shorthand follow-up only makes sense in the original private dialog.
      // Never send it as a stand-alone work order or broadcast a transcript.
      const followUp =
        assign &&
        canPropose &&
        messages.some((m) => m.role === 'user') &&
        /刚才|刚刚|上面|之前|照旧|照做|就这样|按.{0,8}(说|聊|讨论|方案)|^(开始|继续|做吧|可以|好的?)[吧了。！! ]*$|as (discussed|above|agreed)|go ahead|do (it|that)|same as|proceed|previous|earlier|what we/i.test(
          text,
        )
      if (followUp && (readOnly || reviewer || base || title.trim() || priority !== emptyDraft.priority)) {
        session.report(
          t(
            'Write out the full requirements to keep your assignment options, or return to chat to discuss a plan.',
            '请写全要求以保留交办选项，或返回对话，让负责人根据刚才的讨论拟定方案。',
          ),
        )
        return
      }
      const direct = assign && !followUp
      const params = {
        bot_id: bot.id,
        expected_bot_revision: bot.revision,
        text: text.trim(),
        ...(direct
          ? {
              reviewer_id: reviewer || null,
              title: title.trim() || undefined,
              priority,
              read_only: readOnly,
              ...(base ? { base_goal_id: base === 'source' ? null : base } : {}),
            }
          : {
              goal_id: action === 'task' && work ? work.goal_id : current?.id,
              predictions: session.predictions,
              ...(!assign && action === 'task' && work
                ? { steer_attempt_id: work.id }
                : action === 'hold'
                  ? { hold_for_attempt_id: reply?.id || (work ? work.id : undefined) }
                  : reply
                    ? { steer_attempt_id: reply.id }
                    : {}),
            }),
      }
      const key = JSON.stringify([assign, params])
      if (client.current?.key !== key) client.current = { key, id: crypto.randomUUID() }
      const id = client.current.id
      stick.current = true
      expect(id)
      const next = await mutate(direct ? 'goal.create' : 'dialog.send', { ...params, client_id: id })
      if (!next) {
        dismiss()
        return
      }
      client.current = null
      if (direct) {
        updateDraft({ ...emptyDraft, target: next.goals.find((g) => g.client_id === id)?.id ?? '' })
      } else updateDraft({ text: '', assign: false })
      if (!document.querySelector('dialog[open]')) input.current?.focus()
    } finally {
      submitting.current = false
      setSending('')
    }
  }

  const voice = useVoiceInput(
    input,
    text,
    disabled || busy || !!sending || connection.checking,
    (value) => {
      dismiss()
      updateDraft({ text: value })
    },
    submit,
  )
  const stopReply = running && !voice.active && !text.trim() && !assign
  const stopLabel = canPropose ? t('Stop reply', '停止回复') : t('Stop request', '停止本次咨询')
  const railLabel = goal
    ? showRail ? t('Hide progress', '收起进度') : t('Show progress', '展开进度')
    : showRail ? t('Hide member profile', '收起成员资料') : t('Show member profile', '展开成员资料')
  const sendLabel = assign
    ? t('Submit goal', '提交目标')
    : reply
      ? t('Steer reply', '引导当前回复')
      : canPropose
        ? t('Send message', '发送消息')
        : t('Send question', '发送咨询')
  const stop = () => {
    if (running && !busy) void mutate('attempt.cancel', { attempt_id: running.id })
  }
  return (
    <div className="tm-chat">
      {tools &&
        createPortal(
          <button
            ref={toggle}
            className="icon-btn tm-rail-toggle"
            aria-label={railLabel}
            aria-expanded={showRail}
            title={railLabel}
            onClick={() => setShowRail(!showRail)}
          >
            <SidebarIcon size={19} mirrored weight={showRail ? 'fill' : 'regular'} />
          </button>,
          tools,
        )}
      <div className={(messages.length && !welcome) || controls || sending || running ? 'tm-column' : 'tm-column empty'}>
        <div
          ref={transcript}
          className="tm-transcript"
          role="log"
          aria-label={t(`Chat with ${bot.name}`, `与${bot.name}的对话`)}
          onClickCapture={(event) => {
            // Opening a long result is a request to read from the beginning.
            // Suspend bottom following before the native <details> resizes.
            const summary = event.target instanceof Element && event.target.closest('summary')
            if (!summary || !(summary.parentElement instanceof HTMLDetailsElement) || summary.parentElement.open) return
            stick.current = false
            const log = event.currentTarget
            requestAnimationFrame(() => {
              if (!summary.isConnected || !summary.parentElement?.hasAttribute('open')) return
              const top = summary.getBoundingClientRect().top - log.getBoundingClientRect().top
              if (top > log.clientHeight / 2) log.scrollTop += top - 16
            })
          }}
          onScroll={(event) => {
            const el = event.currentTarget
            const gap = el.scrollHeight - el.clientHeight - el.scrollTop
            // A scroll event from the previous token may arrive *after* the
            // next card has grown. A larger gap alone doesn't mean the reader
            // moved up. Only detach when they actually scroll back.
            if (gap < 38) stick.current = true
            else if (el.scrollTop < lastTop.current - 0.5) stick.current = false
            lastTop.current = el.scrollTop
            fromBottom.current = el.scrollHeight - el.scrollTop
            setAway(!stick.current && gap > 100)
            if (!stick.current && el.scrollTop < 300) loadOlder()
          }}
        >
          <div className="tm-flow" ref={flow}>
            {welcome && !sending && (
              <Welcome title={welcome[0]}>
                {t(
                  `I’ll help you plan ${session.projectName} and build the team.${secretary ? ` ${secretary.name} will keep you updated.` : ''}`,
                  `我会和你一起定下「${session.projectName}」的计划和分工。${secretary ? `${secretary.name}会帮你跟进进度。` : ''}`
                )}
              </Welcome>
            )}
            {!messages.length && !sending && (
              <Welcome title={assign ? t(`What should ${bot.name} work on?`, `交给${bot.name}什么任务？`) : t(`Chat with ${bot.name}`, `和${bot.name}聊聊`)}>
                {bot.brief}
              </Welcome>
            )}
            {older.more && (
              <button type="button" className="tm-link tm-older" disabled={older.loading} onClick={loadOlder}>
                {older.loading ? t('Loading…', '正在读取…') : t('Earlier messages', '更早的消息')}
              </button>
            )}
            {conversation.map((message,index) => {
              const invitation=message.role==='bot' && message.client_id && data.calls?.find(c=>c.invitation_id===message.client_id && c.organizer_id===bot.id)
              const guided = message.role==='user' && message.client_id && guidedMessages.has(message.client_id)
              const proposal = proposals.get(message.id)
              const linked = data.goals.find((g) => g.id === message.goal_id)
              const start = linked && linked.client_id && linked.client_id === message.client_id
              const receipt = linked && receipts.has(message.id)
              return (
                <Fragment key={message.id}>
                <DayBreak at={message.created_at} previous={conversation[index - 1]?.created_at} />
                <article
                  ref={unreadReport === message.id ? reportMessage : undefined}
                  aria-label={message.role === 'bot' ? bot.name : message.role === 'user' ? t('You', '你') : undefined}
                  className={`tm-message ${message.role}`}
                >
                  <div className="tm-message-body">
                    <ErrorBoundary resetKey={message.text} fallback={<div className="tm-text">{String(message.text)}</div>}>
                    {isTeamUpdate(message) && (
                      <div className="tm-report-label">
                        {message.client_id?.startsWith('schedule:') && message.client_id.endsWith(':once')
                          ? <><CalendarDotsIcon size={16} /><span>{t('Reminder', '单次提醒')}</span></>
                          : isPeriodicReport(message)
                          ? <><CalendarDotsIcon size={16} /><span>{t('Scheduled report', '定期汇报')}</span></>
                          : <><NoteIcon size={16} /><span>{t('Project update', '项目简报')}</span></>}
                      </div>
                    )}
                    {linked && (
                      <button
                        type="button"
                        className="tm-topic"
                        title={goalHeading(linked)}
                        onClick={() => navigate('goal', linked.id)}
                      >
                        {(start || receipt) && message.role === 'bot' ? (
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
                              {start || receipt ? t('Ready', '已完成') : t('View details', '查看详情')} · {goalHeading(linked)}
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
                    ) : receipt && linked.result && linked.result.trim() === message.text.trim() ? (
                      <DeliveryResult session={session} goal={linked} />
                    ) : message.role === 'bot' && !message.client_id?.startsWith('welcome:') && !message.client_id?.startsWith('secretary:') ? (
                      <Report text={message.text} session={session} goal={linked} />
                    ) : answeredRetry(conversation, index) ? (
                      <details className="tm-details tm-previous-attempt">
                        <summary>{t('Resent successfully', '已重新发送成功')}</summary>
                        <div className="tm-text">{message.text}</div>
                      </details>
                    ) : (
                      <div className="tm-text">{message.text}</div>
                    )}
                    {receipt && (
                      <>
                        <Delivery session={session} goal={linked} />
                        {linked.result && linked.result.trim() !== message.text.trim() && (
                          <details className="tm-details">
                            <summary>{t('Full result', '查看完整成果')}</summary>
                            <Report text={linked.result} session={session} goal={linked} />
                          </details>
                        )}
                      </>
                    )}
                    {guided && <span className="tm-sub">{t('Steered the active task', '已引导当前任务')}</span>}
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
                    {invitation && <CalendarReceipt call={invitation} session={session}/>}
                    {proposal && <Proposal session={session} proposal={proposal} onAssigned={selectTarget} />}
                    </ErrorBoundary>
                    <MessageTools text={receipt && linked.result ? linked.result : message.text} time={message.created_at} report={session.report} />
                  </div>
                </article>
                </Fragment>
              )
            })}
            {sending && !(latest?.role === 'user' && latest.text === sending) && (
              <article className="tm-message user tm-outgoing">
                <div className="tm-text">{sending}</div>
              </article>
            )}
            {running && <StreamingReply key={running.task_id} task={running.task_id} bot={bot} />}
            {(running || sending) && (
              <div className="tm-turn-state">
                <span role="status">
                  {sending ? t('Sending…', '发送中…') : t(`${bot.name} is replying`, `${bot.name}正在回复`)}
                </span>
                {!sending && running?.started_at && <Elapsed from={running.started_at} delay={5000} />}
                {!sending && running && !stopReply && (
                  <button type="button" className="tm-link" disabled={busy} onClick={stop}>
                    <IconStop />
                    {stopLabel}
                  </button>
                )}
              </div>
            )}
            {decisions.map((d) => (
              <Decision session={session} key={d.id} decision={d} />
            ))}
            <RuntimeInbox session={{ ...session, runtime: approvals }} />
          </div>
        </div>
        <div className="tm-compose-shell">
          {away && (
            <button
              className="tm-jump"
              aria-label={t('Jump to latest', '回到最新消息')}
              onClick={() => {
                const el = transcript.current
                if (el) {
                  stick.current = true
                  setAway(false)
                  el.scrollTo({
                    top: el.scrollHeight,
                    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
                      ? 'instant'
                      : 'smooth',
                  })
                }
              }}
            >
              <ArrowDownIcon size={18} />
            </button>
          )}
          {!!queued.length && (
            <div className="tm-queue" aria-live="polite">
              {queued.map((a) => {
                const message = messages.find((m) => m.role === 'user' && m.client_id === a.client_id)!
                const promote =
                  running && (a.goal_id ?? null) === (running.goal_id ?? null)
                    ? running
                    : work && work.goal_id === a.goal_id
                      ? work
                      : undefined
                return (
                  <div className="tm-queue-item" key={a.id}>
                    <span>
                      {a.steer_attempt_id
                        ? t('Steering…', '引导中…')
                        : a.hold_for_attempt_id || running
                          ? t('Next', '下一轮')
                          : waitingForSlot
                            ? t('Waiting for capacity', '等待空位')
                            : t('Queued', '排队中')}
                    </span>
                    <span className="tm-name" title={message.text}>
                      {message.text}
                    </span>
                    {!a.steer_attempt_id && (
                      <>
                        {promote && (
                          <button
                            type="button"
                            className="tm-link"
                            disabled={busy}
                            onClick={() =>
                              void mutate('dialog.send', {
                                bot_id: bot.id,
                                expected_bot_revision: bot.revision,
                                text: message.text,
                                goal_id: a.goal_id,
                                client_id: a.client_id,
                                steer_attempt_id: promote.id,
                              })
                            }
                          >
                            {promote.kind === 'work'
                              ? t('Steer task', '引导当前任务')
                              : t('Steer now', '立即引导')}
                          </button>
                        )}
                        <button
                          type="button"
                          className="icon-btn small"
                          aria-label={t('Remove from queue', '撤回')}
                          title={t('Remove from queue', '撤回')}
                          disabled={busy}
                          onClick={async () => {
                            const next = await mutate('attempt.cancel', { attempt_id: a.id, queued_only: true })
                            if (
                              next?.attempts.some((m) => m.id === a.id && m.status === 'cancelled') &&
                              !text &&
                              !voice.active
                            ) {
                              updateDraft({ text: message.text, assign: false, target: message.goal_id ?? '' })
                              input.current?.focus()
                            }
                          }}
                        >
                          <IconClose size={15} />
                        </button>
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          )}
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
                  <span key={activity.phase} className="tm-name tm-phase">{activity.phase}</span>
                  {activity.multiple && <span className="tm-name"> · {goalHeading(activity.goal)}</span>}
                </span>
                {activity.reason && <span className="tm-activity-note tm-cut">{activity.reason}</span>}
              </span>
              {activity.state !== 'paused' && (
                <Elapsed key={activity.goal.id} from={activity.goal.created_at} updated={workActivity(data, activity.goal).at(-1)?.at} />
              )}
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
            <form className="tm-compose" onSubmit={event => { event.preventDefault(); voice.submit() }}>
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
                        <option value="">{data.managed && deliveries.some(g => !textDelivery(g)) ? t('Continue from the latest files', '自动接续最近的文件') : t('Original project folder', '项目原目录')}</option>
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
                  value={voice.value}
                  readOnly={busy || connection.checking || voice.active}
                  maxLength={16000}
                  rows={1}
                  aria-label={t(`Message ${bot.name}`, `发给${bot.name}`)}
                  aria-describedby={suggestion ? hintId : undefined}
                  aria-keyshortcuts={suggestion ? 'Tab Escape' : (reply || work) && text.trim() ? 'Enter Tab' : undefined}
                  placeholder={voice.placeholder ?? (suggestion ? '' : assign ? t('Describe the outcome and requirements…', '描述要交付的成果和要求…') : origin
                    ? t('What would you like to change?', '哪里想改一改？')
                    : welcome
                    ? t('Share your idea or give me a first task…', '说说你的想法，或直接交给我第一件事…')
                    : canPropose && bot.system_role === 'secretary'
                    ? t('Ask for an update or schedule a meeting…', '问问进展，或让我安排会议…')
                    : canPropose && lead
                    ? t(`Message ${bot.name} about this project…`, `和${bot.name}聊聊这个项目…`)
                    : t(`Message ${bot.name}…`, `给${bot.name}发消息…`))}
                  onFocus={() => setFocused(true)}
                  onBlur={() => setFocused(false)}
                  onCompositionStart={dismiss}
                  onChange={(event) => {
                    dismiss()
                    updateDraft({ text: event.target.value })
                  }}
                  onKeyDown={(event) => {
                    if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return
                    if (!voice.active && suggestion && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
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
                    if (!voice.active && !assign && text.trim() && (reply || work) && event.key==='Tab' && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
                      event.preventDefault()
                      void submit(text,'hold')
                      return
                    }
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault()
                      event.currentTarget.form?.requestSubmit()
                    }
                  }}
                />
                {!voice.active && suggestion && (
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
                {voice.control}
                {!voice.active && (stopReply ? (
                  <button
                    key="stop"
                    type="button"
                    className="tm-send tm-stop"
                    disabled={busy}
                    aria-label={stopLabel}
                    title={stopLabel}
                    onClick={stop}
                  >
                    <IconStop size={17} />
                  </button>
                ) : (
                  <button
                    key="send"
                    type="submit"
                    aria-label={sendLabel}
                    className="tm-send"
                    disabled={!voice.canSubmit}
                  >
                    {reply ? <ArrowBendUpRightIcon weight="bold" size={18} /> : <IconArrowUp size={22} />}
                  </button>
                ))}
              </div>
              {!voice.active && !assign && !!text.trim() && (reply || work) && (
                <div className="tm-followups">
                  {reply ? (
                    <span>
                      {t('Steer reply', '引导当前回复')} <kbd>↵</kbd>
                    </span>
                  ) : (
                    <button
                      className="tm-link"
                      type="button"
                      disabled={busy}
                      onClick={() => void submit(text, 'task')}
                    >
                      {t('Steer task', '引导当前任务')}
                    </button>
                  )}
                  <button
                    className="tm-link"
                    type="button"
                    disabled={busy}
                    onClick={() => void submit(text, 'hold')}
                  >
                    {t('Queue for next turn', '留到下一轮')} <kbd>Tab</kbd>
                  </button>
                </div>
              )}
              {voice.notice}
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
