import { canSpeakLive } from './liveRoom'
import { useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { MicrophoneIcon } from '@phosphor-icons/react/dist/csr/Microphone'
import { MicrophoneSlashIcon } from '@phosphor-icons/react/dist/csr/MicrophoneSlash'
import { SpeakerHighIcon } from '@phosphor-icons/react/dist/csr/SpeakerHigh'
import { SpeakerSlashIcon } from '@phosphor-icons/react/dist/csr/SpeakerSlash'
import { PhoneDisconnectIcon } from '@phosphor-icons/react/dist/csr/PhoneDisconnect'
import { UserIcon } from '@phosphor-icons/react/dist/csr/User'
import { UserFocusIcon } from '@phosphor-icons/react/dist/csr/UserFocus'
import { UsersIcon } from '@phosphor-icons/react/dist/csr/Users'
import { UserPlusIcon } from '@phosphor-icons/react/dist/csr/UserPlus'
import { ChatCircleDotsIcon } from '@phosphor-icons/react/dist/csr/ChatCircleDots'
import { ClosedCaptioningIcon } from '@phosphor-icons/react/dist/csr/ClosedCaptioning'
import { DotsThreeIcon } from '@phosphor-icons/react/dist/csr/DotsThree'
import { MinusIcon } from '@phosphor-icons/react/dist/csr/Minus'
import { SquaresFourIcon } from '@phosphor-icons/react/dist/csr/SquaresFour'
import { StopCircleIcon } from '@phosphor-icons/react/dist/csr/StopCircle'
import { HandPalmIcon } from '@phosphor-icons/react/dist/csr/HandPalm'
import { WaveformIcon } from '@phosphor-icons/react/dist/csr/Waveform'
import { XIcon } from '@phosphor-icons/react/dist/csr/X'
import type { Bot, TeamCall } from '../../../shared/team'
import { localizedTable, t } from '../locale'
import { TeamMembers } from './common'
import type { useCallAudio } from './liveAudio'
import './meeting.css'

const panels = localizedTable(() => ({
  people: t('Participants', '参会人'),
  invite: t('Invite people', '邀请成员'),
  chat: t('Meeting chat', '会议聊天'),
  more: t('Meeting options', '会议设置'),
}))
export type Panel = keyof typeof panels | null

function Elapsed({ at }: { at: string }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const sec = Math.max(0, Math.floor((now - Date.parse(at)) / 1000))
  const parts = [Math.floor(sec / 60) % 60, sec % 60]
  if (sec >= 3600) parts.unshift(Math.floor(sec / 3600))
  return <time>{parts.map((n) => String(n).padStart(2, '0')).join(':')}</time>
}

export function RoomFace({ id, name }: { id?: string | null; name?: string }) {
  const bots = useContext(TeamMembers)
  const label = name ?? bots.find((bot) => bot.id === id)?.name
  return (
    <span aria-hidden="true" className="room-face">
      {id && label ? Array.from(label.trim())[0]?.toUpperCase() : <UserIcon weight="fill" />}
    </span>
  )
}

type Props = {
  call: TeamCall
  members: Bot[]
  speaker?: Bot
  audio: ReturnType<typeof useCallAudio>
  panel: Panel
  change: (p: Panel) => void
  choose: (b: Bot) => void
  waiting?: Bot
  pending: boolean
  queued: boolean
  busy: boolean
  working: string[]
  canInvite: boolean
  close: () => void
  end: () => void
  stop: () => void
  chat: ReactNode
  invite: ReactNode
  more: ReactNode
  caption: ReactNode
  notices: ReactNode
  draft: boolean
}

export function MeetingRoom({
  call,
  members,
  speaker,
  audio,
  panel,
  change,
  choose,
  waiting,
  pending,
  queued,
  busy,
  working,
  canInvite,
  close,
  end,
  stop,
  chat,
  invite,
  more,
  caption,
  notices,
  draft,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const panelTrigger = useRef<HTMLButtonElement | null>(null)
  const [focus, setFocus] = useState(false)
  const [subtitles, setSubtitles] = useState(true)
  const [browse, setBrowse] = useState<{ index: number; active?: string | null }>()
  const [hiddenLine, hideLine] = useState(0)
  useEffect(() => {
    if (audio.speaking || pending || !call.lines.length) return
    const timer = window.setTimeout(() => hideLine(call.lines.length), 10000)
    return () => window.clearTimeout(timer)
  }, [audio.speaking, pending, call.lines.length])
  const last = call.lines.at(-1)
  const responseId = audio.preview?.bot.id ?? audio.reading?.bot_id ?? last?.bot_id
  const talking = audio.playing ? responseId : null
  const active = talking || (audio.speaking ? responseId : pending ? waiting?.id : speaker?.id)
  const mic = audio.mic === 'on'
  const starting = audio.mic === 'starting'
  const connected = mic || audio.mic === 'muted'
  const liveCount = members.filter(canSpeakLive).length
  const showingLive = connected && liveCount > 1 && audio.participants.length > 0
  const you = t('You', '你')
  const title =
    call.topic.startsWith(t('Quick call · ', '快速通话 · ')) && call.members.length > 1
      ? t('Team call', '团队通话')
      : call.topic
  const toggle = (key: Panel) => change(panel === key ? null : key)
  const seats = [undefined, ...members]
  const count = seats.length
  const capacity = 9
  const pages = Math.ceil(count / capacity)
  const talkingPage = Math.floor(
    Math.max(
      0,
      seats.findIndex((b) => b?.id === active),
    ) / capacity,
  )
  const current = browse && browse.active === active ? Math.min(browse.index, pages - 1) : talkingPage
  const setPage = (index: number) => setBrowse({ index, active })
  const visible = seats.slice(current * capacity, (current + 1) * capacity)
  const columns = visible.length === 7 || visible.length === 8 ? 4 : Math.ceil(Math.sqrt(visible.length))
  const pin = members.find((b) => b.id === active) ?? speaker ?? members[0]
  const micLabel = starting
    ? t('Cancel', '取消连接')
    : mic
      ? t('Mute', '静音')
      : audio.mic === 'muted'
        ? t('Unmute', '解除静音')
        : t('Unmute', '打开麦克风')

  const available = canInvite && !pending && !busy
  const state = (b?: Bot) => {
    if (!b && starting) return t('Connecting…', '连接中…')
    if (!b) return !mic ? t('Muted', '已静音') : audio.partial ? t('Speaking', '正在发言') : ''
    if (b.id === talking) return t('Speaking', '正在发言')
    if (b.id === active && audio.speaking)
      return audio.preview ? t('Thinking', '正在接话') : t('Preparing audio', '准备播报')
    if (b.id === waiting?.id && pending) return queued ? t('Queued', '排队中') : t('Thinking', '思考中')
    if (showingLive && canSpeakLive(b) && !audio.participants.includes(b.id))
      return t('Live offline', 'Live 未连接')
    if (working.includes(b.id)) return t('Busy', '忙碌')
    return ''
  }
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    el.focus()
    return () => el.close()
  }, [])
  useEffect(() => {
    if (panel) {
      const room = dialog.current!
      panelTrigger.current = room.querySelector<HTMLButtonElement>('.room-tools button[aria-pressed="true"]')
      const target = panel === 'chat' ? '.live-compose input' : '.room-dock header button'
      room.querySelector<HTMLElement>(target)?.focus()
    } else {
      panelTrigger.current?.focus()
      panelTrigger.current = null
    }
  }, [panel])
  function tile(b: Bot | undefined) {
    const self = !b,
      selected = !!b && b.id === speaker?.id,
      voice = b ? b.id === talking : mic && !!audio.partial
    const raised = b && call.hands.some((h) => h.bot_id === b.id)
    const target = selected && members.length > 1
    const status = self && !mic && !starting ? '' : state(b) || (target ? t('Selected', '提问对象') : '')
    const action = target ? t('Ask the room', '向全体提问') : t('Ask directly', '向该成员提问')
    const Tag = b ? 'button' : 'div'
    return (
      <Tag
        key={b?.id ?? 'host'}
        className={'room-tile' + (voice ? ' is-talking' : '')}
        aria-pressed={b && members.length > 1 ? selected : undefined}
        data-target={target || undefined}
        onClick={b ? () => choose(b) : undefined}
        title={b ? [b.name, b.role, action].join(' · ') : undefined}
      >
        {raised && (
          <span className="room-hand" role="img" aria-label={t('Raised hand', '举手')}>
            <HandPalmIcon weight="fill" size={22} />
          </span>
        )}
        <RoomFace id={b?.id} name={b?.name} />
        <span className="room-who">
          <strong>{b?.name ?? you}</strong>
          <span>{b?.role ?? t('Host', '主持人')}</span>
        </span>
        {self && !mic && !starting && (
          <MicrophoneSlashIcon className="room-muted" size={17} aria-label={t('Muted', '已静音')} />
        )}
        {status && (
          <span
            className="room-state"
            data-thinking={(b && b.id === waiting?.id && pending && !voice) || undefined}
          >
            {voice && <WaveformIcon size={16} weight="bold" />}
            {status}
          </span>
        )}
      </Tag>
    )
  }
  return (
    <dialog
      ref={dialog}
      className="meeting"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        if (panel) change(null)
        else if (!busy) close()
      }}
    >
      <header className="room-bar">
        <div className={'room-clock' + (navigator.platform.startsWith('Mac') ? ' mac' : '')}>
          <Elapsed at={call.at} />
          <span>
            {starting
              ? t('Connecting…', '连接中…')
              : showingLive
                ? `Codex Live · ${audio.participants.length}/${liveCount}`
                : connected
                  ? 'Codex Live'
                  : ''}
          </span>
        </div>
        <strong className="room-title" title={title}>
          {title}
        </strong>
        <div className="room-views">
          <button
            disabled={busy}
            aria-label={t('Minimize', '收起')}
            title={t('Minimize and disconnect audio', '收起并断开语音')}
            onClick={close}
          >
            <MinusIcon size={18} />
          </button>
        </div>
      </header>
      <div className="room-main">
        <div className="room-stage" data-subtitles={subtitles || undefined}>
          {focus && pin ? (
            <div className="room-focus">
              {tile(pin)}
              <div className="room-strip">{seats.filter((b) => b !== pin).map(tile)}</div>
            </div>
          ) : (
            <div
              className="room-grid"
              data-pair={count === 2 || undefined}
              style={{ '--columns': columns } as CSSProperties}
            >
              {visible.map(tile)}
            </div>
          )}
          {pages > 1 && !focus && (
            <nav className="room-pages" aria-label={panels.people}>
              <button disabled={!current} onClick={() => setPage(current - 1)}>
                {t('Previous', '上一页')}
              </button>
              {current + 1} / {pages}
              <button disabled={current + 1 === pages} onClick={() => setPage(current + 1)}>
                {t('Next', '下一页')}
              </button>
            </nav>
          )}
          {notices}
          {(pending ||
            audio.speaking ||
            (subtitles && (audio.partial || (caption && hiddenLine !== call.lines.length)))) && (
            <div className="room-bottom">
              {subtitles && (caption || audio.partial) && (
                <div className="room-caption" aria-live="polite">
                  <div>
                    {audio.partial ? (
                      <>
                        <b>{you}</b> {audio.partial}
                      </>
                    ) : (
                      caption
                    )}
                  </div>
                </div>
              )}
              {(pending || audio.speaking) && (
                <button className="room-stop" disabled={busy} onClick={stop}>
                  <StopCircleIcon size={20} weight="fill" />
                  {t('Interrupt', '打断')}
                </button>
              )}
            </div>
          )}
        </div>
        <aside className="room-dock" hidden={!panel} aria-label={panel ? panels[panel] : undefined}>
          <header>
            <strong>
              {panel && panels[panel]}
              {panel === 'people' && <span className="room-total">{count}</span>}
            </strong>
            <button aria-label={t('Close panel', '关闭侧栏')} onClick={() => change(null)}>
              <XIcon size={19} />
            </button>
          </header>
          {panel === 'people' && (
            <div className="room-options room-people">
              {seats.map((b) => (
                <button
                  className="room-person"
                  key={b?.id ?? 'host'}
                  disabled={!b}
                  aria-pressed={b && members.length > 1 ? b.id === speaker?.id : undefined}
                  onClick={() => b && choose(b)}
                >
                  <RoomFace id={b?.id} name={b?.name} />
                  <span>
                    <strong>{b?.name ?? you}</strong>
                    <span>{b?.role ?? t('Host', '主持人')}</span>
                  </span>
                  <span>
                    {b && call.hands.some((h) => h.bot_id === b.id) && (
                      <HandPalmIcon size={16} weight="fill" aria-label={t('Raised hand', '举手')} />
                    )}
                    {state(b) ||
                      (b && members.length > 1 && b.id === speaker?.id ? t('Selected', '提问对象') : '')}
                  </span>
                </button>
              ))}
              {canInvite && (
                <button className="room-primary" disabled={!available} onClick={() => change('invite')}>
                  <UserPlusIcon size={18} />
                  {t('Invite people', '邀请成员')}
                </button>
              )}
            </div>
          )}
          {panel === 'invite' && <div className="room-options">{invite}</div>}
          {panel === 'more' && (
            <div className="room-options room-settings">
              <button onClick={() => setFocus(!focus)}>
                {focus ? <SquaresFourIcon size={18} /> : <UserFocusIcon size={18} />}
                {focus ? t('Gallery', '画廊视图') : t('Speaker', '发言人视图')}
              </button>
              <button
                onClick={audio.toggleSound}
                aria-pressed={audio.sound}
                aria-label={audio.sound ? t('Mute voice', '关闭朗读') : t('Read aloud', '开启朗读')}
                title={audio.sound ? t('Mute voice', '关闭朗读') : t('Read aloud', '开启朗读')}
              >
                {audio.sound ? <SpeakerHighIcon size={19} /> : <SpeakerSlashIcon size={19} />}
                {t('Read replies aloud', '朗读回复')}
              </button>
              <button
                aria-pressed={subtitles}
                aria-label={subtitles ? t('Hide captions', '隐藏字幕') : t('Show captions', '显示字幕')}
                onClick={() => setSubtitles(!subtitles)}
              >
                <ClosedCaptioningIcon size={19} weight={subtitles ? 'fill' : 'regular'} />
                {t('Captions', '字幕')}
              </button>
              {more}
            </div>
          )}
          <div className="room-chat" hidden={panel !== 'chat'}>
            {chat}
          </div>
        </aside>
      </div>
      <footer className="room-tools">
        <div>
          <button
            className={'room-mic ' + (mic ? 'open' : '')}
            aria-label={micLabel}
            disabled={!members.length && audio.mic === 'off'}
            onClick={audio.toggleMic}
            title={t(
              'Codex Live · Audio is processed online and uses model credits',
              'Codex Live 在线处理语音，会消耗模型额度',
            )}
          >
            {mic ? <MicrophoneIcon size={21} weight="fill" /> : <MicrophoneSlashIcon size={21} />}
            <span>{micLabel}</span>
          </button>
        </div>
        <div>
          <button
            aria-pressed={panel === 'people' || panel === 'invite'}
            aria-label={panels.people + ' (' + count + ')'}
            aria-expanded={panel === 'people' || panel === 'invite'}
            onClick={() => toggle('people')}
          >
            <UsersIcon size={21} />
            <span>{panels.people}</span>
            <span className="room-count">{count}</span>
          </button>
          <button
            aria-pressed={panel === 'chat'}
            aria-label={t('Chat', '聊天')}
            aria-expanded={panel === 'chat'}
            onClick={() => toggle('chat')}
          >
            <ChatCircleDotsIcon size={21} />
            <span>{t('Chat', '聊天')}</span>
            {draft && panel !== 'chat' && <i />}
          </button>
          <button
            aria-pressed={panel === 'more'}
            aria-label={t('More', '更多')}
            aria-expanded={panel === 'more'}
            onClick={() => toggle('more')}
          >
            <DotsThreeIcon size={21} weight="bold" />
            <span>{t('More', '更多')}</span>
          </button>
        </div>
        <button className="room-end" aria-label={t('End call', '挂断')} disabled={busy} onClick={end}>
          <PhoneDisconnectIcon size={21} weight="fill" />
          <span>{t('End call', '挂断')}</span>
        </button>
      </footer>
    </dialog>
  )
}
