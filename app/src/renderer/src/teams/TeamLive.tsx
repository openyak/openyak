import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { PhoneIcon } from '@phosphor-icons/react/dist/csr/Phone'
import { PhoneDisconnectIcon } from '@phosphor-icons/react/dist/csr/PhoneDisconnect'
import { ChatCircleDotsIcon } from '@phosphor-icons/react/dist/csr/ChatCircleDots'
import { MeetingRoom, RoomFace, type Panel } from './MeetingRoom'
import { IconArrowUp } from '../icons'
import { HandPalmIcon } from '@phosphor-icons/react/dist/csr/HandPalm'
import { WaveformIcon } from '@phosphor-icons/react/dist/csr/Waveform'
import { CalendarDotsIcon } from '@phosphor-icons/react/dist/csr/CalendarDots'
import type { Bot, TeamCall, TeamSnapshot } from '../../../shared/team'
import type { ChatUpdate } from '../../../shared/protocol'
import { localizedTable, t } from '../locale'
import { Modal, Notice, Picker } from './common'
import { floor, nextParticipant, roomLead } from './discussion'
import { nameMentions } from './callRouting'
import { dayKey } from './calendarDates'
import { CalendarDetails } from './TeamCalendar'
import { localMinute } from './callRouting'
import { CallMinutes } from './CallMinutes'
import {
  asksToSchedule,
  canSpeakLive,
  conversationalSpeaker,
  liveRound,
  liveSeats,
  livePrompt,
} from './liveRoom'
import { useCallAudio } from './liveAudio'
import { spokenTurns } from './spokenTurns'
import { stamp, type Session } from './model'
import './live.css'
import './meetingForm.css'

const statuses = localizedTable(() => ({
  live: t('In call', '通话中'),
  ended: t('Ended', '已结束'),
  missed: t('Missed', '未接'),
  ringing: t('Incoming call', '会议来电'),
  scheduled: t('Scheduled', '已预约'),
}))
const repeats = localizedTable(() => ({
  once: t('Once', '仅一次'),
  daily: t('Daily', '每天'),
  weekly: t('Weekly', '每周'),
}))
type Props = { session: Session; error: string | null; close: () => void }
type Setup = {
  edit?: { id: string; at: string }
  id?: string
  topic: string
  ids: string[]
  time?: string
  repeat?: TeamCall['repeat']
}

export type MeetingScreen = string | Setup | { occurrence: Date; callId: string } | null

function MemberPicker({
  bots,
  ids,
  update,
}: {
  bots: Bot[]
  ids: string[]
  update: (ids: string[]) => void
}) {
  return (
    <div className="live-picker">
      {bots.map((b) => (
        <label key={b.id}>
          <input
            type="checkbox"
            checked={ids.includes(b.id)}
            onChange={(e) => update(e.target.checked ? [...ids, b.id] : ids.filter((id) => id !== b.id))}
          />
          <RoomFace id={b.id} name={b.name} />
          <span className="live-member" title={b.name + ' · ' + b.role}>
            <strong>{b.name}</strong>
            <span>{b.role}</span>
          </span>
        </label>
      ))}
    </div>
  )
}

function available(session: Session) {
  return session.data.bots.filter((b) => !b.paused && !b.archived && session.engines.includes(b.engine))
}

function CallSetup({
  session,
  error,
  close,
  initial,
  open,
}: Props & { initial: Setup; open: (id: string, at?: string) => void }) {
  const bots = available(session)
  const calls = session.data.calls ?? []
  const [ids, setIds] = useState(initial.ids.filter((id) => bots.some((b) => b.id === id)))
  const [topic, setTopic] = useState(initial.topic)
  const [time, setTime] = useState(initial.time ?? '')
  const [repeat, setRepeat] = useState<TeamCall['repeat']>(initial.repeat ?? 'once')
  const [callId] = useState(() => initial.edit?.id ?? crypto.randomUUID())
  const [scheduled, setScheduled] = useState(!!initial.time || calls.some((c) => c.status === 'live'))
  const live = calls.find((c) => c.status === 'live')
  const editing = !!initial.edit
  const allSelected = bots.every((bot) => ids.includes(bot.id))
  return (
    <Modal
      title={editing ? t('Edit meeting', '编辑会议') : t('New meeting', '新建会议')}
      onClose={close}
      pending={session.busy}
      error={error}
      onSubmit={async (e) => {
        e.preventDefault()
        if (
          scheduled &&
          (!time || !Number.isFinite(Date.parse(time)) || localMinute(new Date(time)) !== time)
        ) {
          session.report(t('Choose a valid local time.', '请选择有效的本机时间。'))
          return
        }
        const next = await session.mutate('team.call', {
          op: editing ? 'reschedule' : 'start',
          expected_at: initial.edit?.at,
          call_id: callId,
          members: ids,
          topic: topic.trim() || (scheduled ? t('Team meeting', '团队会议') : t('Quick call', '快速通话')),
          plan_id: initial.id,
          ...(scheduled ? { at: new Date(time).toISOString(), repeat } : {}),
        })
        if (next) open(callId, scheduled ? time : undefined)
      }}
      footer={
        <button
          className="tm-action primary"
          disabled={session.busy || !ids.length || !session.data.settings.enabled || (!!live && !scheduled)}
        >
          {editing
            ? t('Save', '保存')
            : scheduled
              ? t('Confirm meeting', '确认预约')
              : t('Start call', '发起通话')}{' '}
          · {ids.length}
        </button>
      }
    >
      {!editing && !initial.id && (
        <div
          className="tm-actions settings-segmented meeting-mode"
          role="group"
          aria-label={t('Meeting type', '会议类型')}
        >
          {live ? (
            <button type="button" onClick={() => open(live.id)}>
              {t('Return to call', '返回通话')}
            </button>
          ) : (
            <button type="button" aria-pressed={!scheduled} onClick={() => setScheduled(false)}>
              {t('Call now', '现在通话')}
            </button>
          )}
          <button type="button" aria-pressed={scheduled} onClick={() => setScheduled(true)}>
            {t('Schedule meeting', '预约会议')}
          </button>
        </div>
      )}
      <label>
        {t('Topic', '议题')}
        <input
          data-initial-focus
          maxLength={200}
          value={topic}
          placeholder={scheduled ? t('Team meeting', '团队会议') : t('Quick call', '快速通话')}
          onChange={(e) => setTopic(e.target.value)}
        />
      </label>
      {scheduled && (
        <div className="tm-grid meeting-time">
          <label>
            {t('Local start time', '本机时间')}
            <input type="datetime-local" required value={time} onChange={(e) => setTime(e.target.value)} />
          </label>
          <label>
            {t('Repeat', '重复')}
            <Picker value={repeat} onChange={(e) => setRepeat(e.target.value as TeamCall['repeat'])}>
              {Object.entries(repeats).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </Picker>
          </label>
        </div>
      )}
      <fieldset className="meeting-attendees">
        <legend>
          {t('Participants', '参会人')}
          {bots.length > 2 && (
            <button
              type="button"
              className="tm-link"
              onClick={() => setIds(allSelected ? [] : bots.map((b) => b.id))}
            >
              {allSelected ? t('Clear selection', '取消全选') : t('Select everyone', '全选')}
            </button>
          )}
        </legend>
        <MemberPicker bots={bots} ids={ids} update={setIds} />
        {!bots.length && (
          <p className="tm-sub">
            {t('Enable a member and their runtime to call.', '请先启用成员和对应引擎。')}
          </p>
        )}
      </fieldset>
      <div className="meeting-notes">
        {scheduled && (
          <p>
            <CalendarDotsIcon size={15} aria-hidden="true" />
            {Intl.DateTimeFormat().resolvedOptions().timeZone} ·{' '}
            {t('Keep OpenYak running and your computer awake.', '请保持 OpenYak 运行、电脑唤醒。')}
          </p>
        )}
        <p>
          <PhoneIcon size={15} aria-hidden="true" />
          {t(
            'Join muted. Voice uses Codex Live or member credits. Only text is saved locally.',
            '入会默认静音。语音使用 Codex Live 或成员模型额度，本机仅保存文字。',
          )}
        </p>
      </div>
    </Modal>
  )
}

// Only render the addressed speaker's public text. Plans, reasoning and
// private review output never pass through the live caption channel.
function LiveCaption({ task, speaker }: { task: string; speaker: string }) {
  const [caption, setCaption] = useState('')
  useEffect(() => {
    const parts: string[] = []
    return window.openyak.onNotification((event) => {
      if (event.method !== 'chat.update') return
      const { task_id, part, part_index } = event.params as ChatUpdate
      if (task_id !== task || part.type !== 'text') return
      parts[part_index] = part.text
      setCaption(parts.join(' '))
    })
  }, [task])
  return caption ? (
    <div className="live-line">
      <b>{speaker}</b>
      <p>{caption}</p>
    </div>
  ) : (
    <span className="live-thinking">
      {speaker} · {t('Thinking…', '思考中…')}
    </span>
  )
}

function CallRoom({
  session,
  inCalendar,
  call,
  error,
  close,
  schedule,
  open,
  occurrence,
}: Props & {
  inCalendar: boolean
  occurrence?: Date
  open: (id: string) => void
  call: TeamCall
  schedule: (setup: Setup) => void
}) {
  const { data, busy } = session
  const bots = available(session)
  const members = call.members.map((s) => bots.find((b) => b.id === s.bot_id)).filter((b): b is Bot => !!b)
  const guests = bots.filter((b) => !call.members.some((s) => s.bot_id === b.id))
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [target, setTarget] = useState('')
  const [text, setText] = useState('')
  const [handsFree, setHandsFree] = useState(true)
  const [ambiguous, setAmbiguous] = useState(false)
  const [panel, setPanel] = useState<Panel>(null)
  const [invites, setInvites] = useState<string[]>([])
  const transcript = useRef<HTMLDivElement>(null)
  const lines = useRef<HTMLDivElement>(null)
  const followTranscript = useRef(true)
  const field = useRef<HTMLInputElement>(null)
  const live = call.status === 'live'
  const ended = call.status === 'ended'
  const latest = data.attempts.findLast((a) => a.call?.call_id === call.id)
  const pending = latest?.status === 'queued' || latest?.status === 'running'
  const pinned = members.find((b) => b.id === target)
  const speaker = pinned ?? roomLead(members)
  const namesPeer = (line: string, who: Bot) =>
    members.some((m) => m.id !== who.id && m.name && line.includes(m.name))
  function nominee(line: string) {
    const targets = new Set(nameMentions(line, members).flatMap((m) => m.candidates))
    if (targets.size === 1) return [...targets][0].id
  }
  const turns = call.lines.filter((l) => !l.bot_id).length
  const round = useRef<string[] | null>(null)
  const [upNext, setUpNext] = useState('')
  function clearFloor() {
    round.current = null
    setUpNext('')
  }
  const [observer, setObserver] = useState('')
  const observed = useRef(call.lines.length)
  const [planning, setPlanning] = useState(false)
  const request = (op: string, params: Record<string, unknown> = {}) =>
    session.mutate('team.call', {
      call_id: call.id,
      op,
      client_id: crypto.randomUUID(),
      ...params,
    })
  const last = call.lines.at(-1)
  // A one-off address doesn't pin the room. Keep its speaker available
  // for a follow-up draft if the secretary isn't present.
  const planner =
    pinned ??
    members.find((m) => m.system_role === 'secretary') ??
    members.find((m) => m.id === last?.bot_id) ??
    speaker
  const waiting = data.bots.find((b) => b.id === latest?.bot_id)
  const progress = data.goals.findLast((g) => g.owner_id === waiting?.id && g.summary)
  async function send(phrase: string, force?: Bot) {
    const question = phrase.trim()
    if (!question || busy) return
    clearFloor()
    const route = floor(question, members, pinned, turns)
    if (!planning && !force && route.ambiguous) {
      setPanel('chat')
      setAmbiguous(true)
      setText(question)
      return
    }
    const bot = planning ? planner : (force ?? route.first)
    if (!bot) {
      setText(question)
      return
    }
    followTranscript.current = true
    setAmbiguous(false)
    setText(question)
    const isPlan = planning || (bot.system_role === 'secretary' && asksToSchedule(question))
    round.current = isPlan ? null : force && route.ambiguous ? [] : route.next
    const next = await request(isPlan ? 'plan' : 'say', {
      bot_id: bot.id,
      text: question,
      interrupt_id: pending ? latest?.id : undefined,
    })
    if (!next) clearFloor()
    if (next) setPlanning(false)
    if (next) setText((old) => (old === question ? '' : old))
    field.current?.focus()
  }
  // Renew the isolated session when the audience changes. The new room
  // receives only the transcript shared by everyone currently present.
  const roomKey = JSON.stringify([call.id, handsFree, members.map((b) => [b.id, b.revision])])
  const { report } = session
  const ending = useRef(false)
  const [saveSpoken] = useState(() => spokenTurns(
    (method, params) => window.openyak.request<TeamSnapshot>(method, params),
    // Show the words, so they can still be copied or typed into the call.
    (turn) => report(t(
      `Not saved in the transcript: “${turn.text ?? turn.reply}”`,
      `这段发言没有保存到会议记录：「${turn.text ?? turn.reply}」`,
    )),
  ))
  const audio = useCallAudio(
    call,
    roomKey,
    () => liveSeats(call, members, handsFree, speaker),
    (phrase, sound) => {
      clearFloor()
      if (!handsFree || text || busy || panel === 'invite') {
        setText((old) => [old, phrase].filter(Boolean).join(' '))
        if (panel !== 'invite') setPanel('chat')
        return
      }
      const route = floor(phrase, members, pinned, turns)
      const bot = conversationalSpeaker(phrase, members, route.first)
      if (
        pending ||
        !sound ||
        !bot ||
        planning ||
        !data.settings.enabled ||
        call.lines.length >= 500 ||
        phrase.length > 4000 ||
        !route.native
      ) {
        void send(phrase)
        return
      }
      round.current = route.next
      followTranscript.current = true
      const client_id = crypto.randomUUID()
      return {
        bot,
        question: phrase,
        prompt: livePrompt(call, bot, phrase),
        round: liveRound(call, members, route.next, bot, phrase),
        nominee: route.next === null ? undefined : nominee,
        namesPeer,
        finish: (reply, interrupted, question) => {
          if (interrupted) clearFloor()
          // Queue this before a possible hangup, even when React is unmounting.
          // team.changed refreshes the workspace without locking its controls.
          void saveSpoken({
            project_id: data.project_id,
            op: 'voice',
            call_id: call.id,
            client_id,
            bot_id: bot.id,
            revision: bot.revision,
            offset: call.lines.length,
            text: question,
            reply,
            interrupted,
          })
        },
      }
    },
  )
  const preview = audio.preview
  // Both a streamed line and a resize can move the last message. Only
  // follow it while the reader is at the bottom of the live chat.
  useLayoutEffect(() => {
    const log = transcript.current
    if (!live || !log || !lines.current) return
    const follow = () => {
      if (followTranscript.current) log.scrollTop = log.scrollHeight
    }
    follow()
    const observer = new ResizeObserver(follow)
    observer.observe(log)
    observer.observe(lines.current)
    return () => observer.disconnect()
  }, [live, panel])
  // Prepare one reply ahead while the current line is being read. A later
  // line must first reach the audio player before we hand over again.
  const buffering = audio.speaking && audio.reading !== last
  const advance = useEffectEvent(() => {
    if (observed.current >= call.lines.length || pending || busy || preview || buffering || audio.partial)
      return
    observed.current = call.lines.length
    if (!live || round.current === null || !last?.bot_id || last.interrupted) return
    const peer = nextParticipant(call, members, round.current)
    if (peer) {
      const fallback = () => {
        setUpNext(peer.name)
        void request('respond', {
          bot_id: peer.id,
          offset: call.lines.length,
        }).then((result) => {
          if (!result) clearFloor()
          else setUpNext('')
        })
      }
      if (
        handsFree &&
        last.voice_id &&
        canSpeakLive(peer) &&
        data.settings.enabled &&
        audio.reply({
          bot: peer,
          question: '',
          prompt: livePrompt(call, peer),
          round: liveRound(call, members, round.current, peer),
          namesPeer,
          finish(reply, interrupted) {
            if (interrupted) clearFloor()
            if (!reply) return
            void saveSpoken({
              project_id: data.project_id,
              op: 'voice_reply',
              call_id: call.id,
              client_id: crypto.randomUUID(),
              bot_id: peer.id,
              revision: peer.revision,
              offset: call.lines.length,
              reply,
              interrupted,
            })
          },
        })
      )
        return
      fallback()
      return
    }
    clearFloor()
    if (
      observer &&
      last.bot_id !== observer &&
      members.some((m) => m.id === observer) &&
      !call.hands.some((h) => h.bot_id === observer)
    )
      void request('poll', { bot_id: observer })
  })
  useEffect(() => {
    if (!live || pending || busy || buffering || preview || audio.partial) return
    const timer = window.setTimeout(advance, last?.voice_id ? 0 : 180)
    return () => window.clearTimeout(timer)
  }, [live, pending, busy, call.lines.length, buffering, preview, audio.partial, last?.voice_id])
  const names = call.members
    .map((s) => data.bots.find((b) => b.id === s.bot_id)?.name ?? t('Unavailable', '不可用'))
    .join(t(', ', '、'))
  const subtitle = pending
    ? (latest.status === 'queued' ? t('Waiting for', '等待') : t('Thinking', '正在回答')) +
      ' · ' +
      waiting?.name
    : statuses[call.status]
  const removeHistory = (ended || call.status === 'missed') && !pending && (
    <button
      className="tm-link danger"
      disabled={busy}
      onClick={async () => {
        if (!confirmDelete) return setConfirmDelete(true)
        if (await request('delete')) close()
      }}
    >
      {confirmDelete ? t('Confirm removal', '确认移除') : t('Remove from history', '移除记录')}
    </button>
  )
  const viewInCalendar = !inCalendar && (
    <button
      className="tm-link"
      onClick={() => {
        close()
        session.navigate('calendar', dayKey(occurrence ?? new Date(call.at)))
      }}
    >
      {t('View in calendar', '在日历中查看')}
    </button>
  )
  if (call.status === 'scheduled') {
    return (
      <Modal
        title={t('Meeting details', '会议详情')}
        onClose={close}
        pending={busy}
        error={error}
        footer={
          <>
            <button
              type="button"
              className="tm-link danger cal-cancel"
              disabled={busy}
              onClick={async () => {
                if (!confirmDelete) return setConfirmDelete(true)
                if (await request('delete', { expected_at: call.at })) close()
              }}
            >
              {confirmDelete ? t('Confirm cancellation', '确认取消') : t('Cancel meeting', '取消预约')}
            </button>
            <button
              type="button"
              className="tm-action primary"
              disabled={busy}
              onClick={() =>
                schedule({
                  edit: { id: call.id, at: call.at },
                  topic: call.topic,
                  ids: call.members.map((m) => m.bot_id),
                  time: localMinute(new Date(call.at)),
                  repeat: call.repeat,
                })
              }
            >
              {t('Edit meeting', '编辑会议')}
            </button>
          </>
        }
      >
        <CalendarDetails call={call} bots={data.bots} at={occurrence ?? new Date(call.at)} />
        {viewInCalendar}
      </Modal>
    )
  }
  if (!live && !ended)
    return (
      <Modal
        title={statuses[call.status]}
        onClose={close}
        error={error}
        pending={busy}
        footer={
          <>
            {removeHistory}
            {call.status === 'ringing' && (
              <>
                <button
                  className="tm-link danger live-decline"
                  disabled={busy}
                  onClick={async () => {
                    if (await request('decline')) close()
                  }}
                >
                  <PhoneDisconnectIcon size={17} weight="fill" />
                  {t('Decline', '拒接')}
                </button>
                <button
                  className="tm-action"
                  disabled={busy}
                  onClick={async () => {
                    if (await request('later')) close()
                  }}
                >
                  {t('In 10 minutes', '延后 10 分钟')}
                </button>
              </>
            )}
            <button
              className="tm-action primary live-answer"
              disabled={busy}
              onClick={async () => {
                if (await request('answer')) open(call.id)
              }}
            >
              <PhoneIcon size={16} weight="fill" />
              {t('Join call', '接听')}
            </button>
          </>
        }
      >
        <div className="live-incoming" data-initial-focus tabIndex={-1}>
          <div className="live-faces" aria-hidden="true">
            {call.members.slice(0, 4).map(({ bot_id }) => (
              <RoomFace key={bot_id} id={bot_id} />
            ))}
            {call.members.length > 4 && <span className="room-face">+{call.members.length - 4}</span>}
          </div>
          <strong>{call.topic}</strong>
          <span className="live-party" title={names}>
            {names}
          </span>
          <time dateTime={occurrence?.toISOString() ?? call.at}>
            {stamp(occurrence?.toISOString() ?? call.at)}
            {call.repeat !== 'once' && ' · ' + repeats[call.repeat]}
          </time>
          {viewInCalendar}
        </div>
      </Modal>
    )
  const history = (
    <div
      ref={live ? transcript : undefined}
      role="log"
      aria-label={t('Meeting transcript', '会议发言')}
      className="live-transcript"
      onScroll={(event) => {
        const el = event.currentTarget
        followTranscript.current = el.scrollHeight - el.scrollTop - el.clientHeight < 38
      }}
    >
      <div ref={lines} className="live-lines">
        {!call.lines.length && !preview && (
          <div className="live-empty">
            <ChatCircleDotsIcon size={30} />
            <p>
              {live
                ? t('Meeting messages will appear here.', '这里会显示会议发言。')
                : t('No messages', '本次通话没有发言')}
            </p>
          </div>
        )}
        {call.lines.map((l, i) => (
          <div key={i} className="live-line" data-host={!l.bot_id || undefined}>
            <RoomFace id={l.bot_id} name={l.name} />
            <b>
              <span className="live-order">{i + 1} · </span>
              {l.name}
              {l.voice_id && l.bot_id && (
                <WaveformIcon className="live-audio-mark" aria-label="Codex Live" size={14} />
              )}
              {l.interrupted ? t(' · interrupted', ' · 已打断') : ''}
            </b>
            <time dateTime={l.at}>{new Date(l.at).toTimeString().slice(0, 5)}</time>
            <p>{l.text}</p>
          </div>
        ))}
        {preview && (
          <>
            {preview.question && (
              <div className="live-line" data-host>
                <RoomFace />
                <b>{t('You', '你')}</b>
                <p>{preview.question}</p>
              </div>
            )}
            <div className="live-line">
              <RoomFace id={preview.bot.id} name={preview.bot.name} />
              <b>
                {preview.bot.name}
                <WaveformIcon className="live-audio-mark" aria-label="Codex Live" size={14} />
              </b>
              <p>{preview.reply}</p>
            </div>
          </>
        )}
        {pending &&
          (latest.call?.mode === 'say' || latest.call?.mode === 'respond') &&
          latest.task_id &&
          waiting && (
            <div className="live-writing">
              <RoomFace id={waiting.id} name={waiting.name} />
              <LiveCaption key={latest.task_id} task={latest.task_id} speaker={waiting.name} />
            </div>
          )}
        {pending && latest.status === 'queued' && progress && (
          <p className="tm-sub">
            {t('Last saved progress', '最近提交的进度')} · {stamp(progress.updated_at)} · {progress.summary}
          </p>
        )}
      </div>
    </div>
  )
  const alerts = (
    <>
      {members.length !== call.members.length && (
        <Notice>{t('Some members are unavailable.', '部分成员已停用或引擎不可用。')}</Notice>
      )}
      {latest?.status === 'failed' && !last?.voice_id && (
        <Notice>
          {t(
            'No response. Check the member’s connection and sign-in, then retry.',
            '未收到回复，请检查成员的连接及登录状态后重试。',
          )}
        </Notice>
      )}
      {call.plan && (
        <div className="tm-row">
          <span>
            {t('Meeting draft', '会议草案')} · {call.plan.topic} · {stamp(call.plan.time)}
          </span>
          <button
            className="tm-action"
            onClick={() => {
              if (call.plan) schedule(call.plan)
            }}
          >
            {t('Review meeting', '核对预约')}
          </button>
        </div>
      )}
    </>
  )
  if (ended)
    return (
      <Modal
        title={call.topic}
        error={error}
        pending={busy}
        onClose={close}
        footer={
          <>
            {removeHistory}
            {pending && (
              <button className="tm-action" onClick={() => void request('stop')}>
                {t('Stop', '停止')}
              </button>
            )}
            <button
              className="tm-action"
              onClick={() =>
                schedule({
                  ids: members.map((m) => m.id),
                  topic: call.topic,
                  time: localMinute(new Date(new Date().getTime() + 86400000)),
                })
              }
            >
              {t('Schedule follow-up', '预约复会')}
            </button>
            <button className="tm-action primary" onClick={close}>
              {t('Done', '完成')}
            </button>
          </>
        }
      >
        <div className="live-status" data-initial-focus tabIndex={-1}>
          <span role="status">
            {pending && latest.status === 'running' && latest.call?.mode === 'minutes'
              ? t('Drafting minutes…', '正在整理纪要…')
              : pending && latest.status === 'running' && latest.call?.mode === 'review'
                ? t('Reviewing privately…', '正在私下核对…')
                : subtitle}
          </span>
          <time dateTime={call.at}>{stamp(call.at)}</time>
          <span className="tm-name" title={names}>
            {names}
          </span>
        </div>
        {call.lines.length > 0 ? (
          <details className="live-history" open={!call.minutes}>
            <summary>
              {t('Transcript', '会议发言')} · {call.lines.length}
            </summary>
            {history}
          </details>
        ) : (
          history
        )}
        {alerts}
        {ended && !!call.lines.length && !preview && (
          <CallMinutes
            session={session}
            call={call}
            members={members}
            bots={bots}
            close={close}
            pending={pending}
            request={request}
          />
        )}
      </Modal>
    )
  function choose(bot: Bot) {
    // A tap nominates the next speaker without interrupting the current sentence.
    const value = bot.id === target && !ambiguous ? '' : bot.id
    setTarget(value)
    if (ambiguous) {
      setAmbiguous(false)
      void send(text, bot)
    } else if (panel === 'chat') field.current?.focus()
  }
  const caption = preview ? (
    preview.reply ? (
      <>
        <b>{preview.bot.name}</b> {preview.reply}
      </>
    ) : !preview.question ? (
      <span className="live-thinking">
        {preview.bot.name} · {t('Thinking…', '正在接话…')}
      </span>
    ) : (
      <>
        <b>{t('You', '你')}</b> {preview.question}
      </>
    )
  ) : audio.reading ? (
    <>
      <b>{audio.reading.name}</b> {audio.reading.text}
    </>
  ) : pending &&
    (latest.call?.mode === 'say' || latest.call?.mode === 'respond') &&
    latest.task_id &&
    waiting ? (
    <LiveCaption key={latest.task_id} task={latest.task_id} speaker={waiting.name} />
  ) : (
    last && (
      <>
        <b>{last.name}</b> {last.text}
      </>
    )
  )
  return (
    <MeetingRoom
      call={call}
      audio={audio}
      members={members}
      speaker={members.length === 1 ? speaker : pinned}
      waiting={waiting}
      busy={busy}
      pending={pending}
      queued={latest?.status === 'queued'}
      close={close}
      panel={panel}
      change={setPanel}
      choose={choose}
      draft={!!text}
      caption={caption}
      canInvite={!!guests.length && !preview}
      working={data.attempts.filter((a) => a.status === 'running' && !a.call).map((a) => a.bot_id)}
      stop={() => {
        clearFloor()
        audio.interrupt()
        if (pending) void request('stop')
      }}
      end={() => {
        clearFloor()
        // Closing the audio hands over what was being said.
        audio.mute()
        if (ending.current) return
        ending.current = true
        void saveSpoken.settled().then(() => request('end')).finally(() => { ending.current = false })
      }}
      notices={
        <div className="room-notices">
          {upNext && !pending && (
            <span>
              {t('Up next', '下一位')} · {upNext}
            </span>
          )}
          {alerts}
          {error && <Notice onClose={() => session.report(null)}>{error}</Notice>}
          {audio.problem && (
            <Notice>
              {audio.problem}
              {audio.retry && (
                <button className="tm-action" onClick={audio.retry}>
                  {t('Retry', '重试')}
                </button>
              )}
            </Notice>
          )}
          {call.hands.map((h) => (
            <button
              className="tm-action"
              key={h.bot_id}
              disabled={busy || pending || !members.some((m) => m.id === h.bot_id)}
              onClick={() =>
                void send(
                  t('Please explain the risk you flagged.', '请说明刚才举手提示的风险。'),
                  members.find((m) => m.id === h.bot_id),
                )
              }
            >
              {h.name} · {t('Raised hand', '举手')} · {h.text}
            </button>
          ))}
          {latest?.call?.mode === 'poll' &&
            latest.status === 'done' &&
            !call.hands.some((h) => h.bot_id === latest.bot_id) && (
              <p className="tm-sub">
                {t('No new concerns from', '没有新异议')} · {waiting?.name}
              </p>
            )}
        </div>
      }
      invite={
        <>
          <p>
            {t('New members see only the topic and future messages.', '新成员只能看到议题及加入后的发言。')}
          </p>
          <MemberPicker bots={guests} ids={invites} update={setInvites} />
          <button
            className="room-primary"
            disabled={!invites.length || busy || pending}
            onClick={async () => {
              if (await request('invite', { members: invites })) {
                setPanel(null)
                setInvites([])
              }
            }}
          >
            {t('Add to call', '加入通话')}
          </button>
        </>
      }
      more={
        <>
          <label className="room-check">
            <WaveformIcon size={19} aria-hidden="true" />
            {t('Auto-send speech', '语音自动发送')}
            <input type="checkbox" checked={handsFree} onChange={(e) => setHandsFree(e.target.checked)} />
          </label>
          {members.length > 1 && (
            <label className="live-observer">
              {t('Watch for risks', '主动举手')}
              <Picker value={observer} onChange={(e) => setObserver(e.target.value)}>
                <option value="">{t('Off', '关闭')}</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} · {m.role}
                  </option>
                ))}
              </Picker>
              <span className="tm-sub">
                {t(
                  'One extra model turn after each other member’s reply.',
                  '开启后，其他成员每次回答会额外调用一次模型。',
                )}
              </span>
            </label>
          )}
          <button
            className="room-planner"
            aria-pressed={planning}
            onClick={() => {
              setPlanning(!planning)
              setPanel('chat')
              field.current?.focus()
            }}
          >
            <CalendarDotsIcon size={19} />
            {planning ? t('Cancel scheduling', '取消拟约') : t('Ask to schedule', '拟定预约')} ·{' '}
            {planner?.name}
          </button>
          {call.lines.length > 0 && members.length > 1 && speaker && (
            <button disabled={busy || pending} onClick={() => void request('poll', { bot_id: speaker.id })}>
              <HandPalmIcon size={19} />
              {t('Ask for concerns', '征求异议')} · {speaker.name}
            </button>
          )}

          {audio.mic !== 'off' && (
            <button onClick={audio.mute}>
              <PhoneDisconnectIcon size={19} />
              {t('Disconnect Live', '断开 Live')}
            </button>
          )}
          <p>
            {t(
              'Each eligible Codex participant connects to Live separately and hears the room. More connections use more of your plan.',
              '默认 Codex 成员各自连接 Live，共同听会。连接人数越多，使用的模型额度越多。',
            )}
          </p>
        </>
      }
      chat={
        <>
          {history}
          {ambiguous && <Notice>{t('Choose which participant should answer.', '请选择一位回答人。')}</Notice>}
          <div className="room-to">
            <span>{t('Ask', '提问给')}</span>
            <select
              aria-label={t('Who should answer', '回答人')}
              value={planning ? planner?.id : members.length === 1 ? (speaker?.id ?? '') : target}
              onChange={(e) => {
                const bot = members.find((m) => m.id === e.target.value)
                if (bot) choose(bot)
                else setTarget('')
              }}
            >
              {members.length > 1 && <option value="">{t('Room', '全体参会人')}</option>}
              {members.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} · {b.role}
                </option>
              ))}
            </select>
            {planning && (
              <button onClick={() => setPlanning(false)}>{t('Cancel scheduling', '取消拟约')}</button>
            )}
          </div>
          <form
            className="live-compose"
            onSubmit={(e) => {
              e.preventDefault()
              audio.interrupt()
              void send(text)
            }}
          >
            <input
              ref={field}
              aria-label={t('Call message', '通话消息')}
              maxLength={4000}
              placeholder={
                planning
                  ? t('Tomorrow at 9, invite PM and QA', '明早九点，请 PM 和 QA 开验收会')
                  : members.length > 1 && !pinned
                    ? t('Ask the room or name someone…', '向全体提问，或直接点名…')
                    : t('Ask ', '提问给 ') + (speaker?.name ?? '')
              }
              value={text}
              onChange={(e) => {
                setText(e.target.value)
                setAmbiguous(false)
              }}
            />
            <button
              aria-label={t('Send', '发送')}
              disabled={busy || (pending && planning) || !text.trim() || !speaker}
            >
              <IconArrowUp size={20} />
            </button>
          </form>
        </>
      }
    />
  )
}

export function TeamLive({
  screen,
  setScreen,
  inCalendar,
  showCalendar,
  session,
  error,
  toolbar,
  current,
}: Omit<Props, 'close'> & {
  toolbar: HTMLElement | null
  current?: Bot
  screen: MeetingScreen
  setScreen: (next: MeetingScreen) => void
  inCalendar: boolean
  showCalendar?: () => void
}) {
  const [dismissed, setDismissed] = useState('')
  const calls = session.data.calls ?? []
  const active = calls.find((c) => c.status === 'live')
  const incoming = calls.find((c) => c.status === 'ringing' && c.id + c.at !== dismissed)
  const projection = screen && typeof screen === 'object' && 'occurrence' in screen ? screen : undefined
  const shown =
    screen === null
      ? active
        ? undefined
        : incoming
      : calls.find((c) => c.id === (projection?.callId ?? screen))
  function close() {
    if (shown?.status === 'ringing' && incoming) setDismissed(incoming.id + incoming.at)
    session.report(null)
    setScreen(null)
  }
  const ready =
    session.data.settings.enabled && current && available(session).some((b) => b.id === current.id)
  const openLabel = t('Open calendar', '打开日历')
  const dialLabel = active ? t('Return to call', '返回通话') : t('Quick call', '快速通话')
  return (
    <>
      {toolbar &&
        createPortal(
          <>
            {(active || ready) && (
              <button
                className={'icon-btn' + (active ? ' live-dot live-return' : '')}
                title={dialLabel}
                aria-label={dialLabel}
                disabled={session.busy}
                onClick={async () => {
                  if (active) {
                    setScreen(active.id)
                    return
                  }
                  if (!current) return
                  const id = crypto.randomUUID()
                  if (
                    await session.mutate('team.call', {
                      op: 'start',
                      call_id: id,
                      members: [current.id],
                      topic: t('Quick call', '快速通话') + ' · ' + current.name,
                    })
                  )
                    setScreen(id)
                }}
              >
                <PhoneIcon size={active ? 16 : 19} weight={active ? 'fill' : 'regular'} />
                {active && <span>{dialLabel}</span>}
              </button>
            )}
            {!inCalendar && showCalendar && (
              <button
                className={'icon-btn' + (incoming ? ' live-dot' : '')}
                title={openLabel}
                aria-label={openLabel}
                onClick={showCalendar}
              >
                <CalendarDotsIcon size={20} />
              </button>
            )}
          </>,
          toolbar,
        )}
      {screen && typeof screen === 'object' && !('occurrence' in screen) && (
        <CallSetup
          initial={screen}
          session={session}
          error={error}
          close={close}
          open={(id, at) => {
            if (inCalendar && at) session.navigate('calendar', dayKey(new Date(at)))
            setScreen(id)
          }}
        />
      )}
      {shown && (
        <CallRoom
          inCalendar={inCalendar}
          key={shown.id}
          session={session}
          call={shown}
          error={error}
          close={close}
          occurrence={shown.status === 'scheduled' ? projection?.occurrence : undefined}
          open={setScreen}
          schedule={setScreen}
        />
      )}
    </>
  )
}
