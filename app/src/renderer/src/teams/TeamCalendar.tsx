import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CaretLeftIcon } from '@phosphor-icons/react/dist/csr/CaretLeft'
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight'
import { ArrowsClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowsClockwise'
import { GlobeHemisphereWestIcon } from '@phosphor-icons/react/dist/csr/GlobeHemisphereWest'
import { ClockIcon } from '@phosphor-icons/react/dist/csr/Clock'
import { UserIcon } from '@phosphor-icons/react/dist/csr/User'
import type { Bot, TeamCall } from '../../../shared/team'
import { IconPlus } from '../icons'
import { localizedTable, t } from '../locale'
import { dayKey, monthDays, occurrences, shiftMonth } from './calendarDates'
import { localMinute } from './callRouting'
import { memberTone } from './common'
import type { Session } from './model'
import type { MeetingScreen } from './TeamLive'
import './calendar.css'

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
const dates = localizedTable(() => {
  const locale = t('en-US', 'zh-CN')
  return {
    clock: new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }),
    month: new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }),
    weekday: new Intl.DateTimeFormat(locale, { weekday: 'short' }),
    headingDate: new Intl.DateTimeFormat(locale, { weekday: 'long', month: 'short', day: 'numeric' }),
    longDay: new Intl.DateTimeFormat(locale, { weekday: 'long' }),
    fullDate: new Intl.DateTimeFormat(locale, { dateStyle: 'full' }),
    shortDate: new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }),
    localTime: new Intl.DateTimeFormat(locale, { hour: 'numeric', timeZoneName: 'shortOffset' }),
  }
})
const state = localizedTable(() => ({
  live: t('In progress', '进行中'),
  ringing: t('Incoming call', '会议来电'),
  missed: t('Missed', '未接'),
  scheduled: t('Scheduled', '已预约'),
  ended: t('Ended', '已结束'),
}))
const empty: TeamCall[] = []
type Occurrence = ReturnType<typeof occurrences>[number]

function startTime(selected: Date) {
  const time = new Date(selected)
  time.setHours(9, 0, 0, 0)
  if (time.getTime() < Date.now()) {
    const now = new Date()
    now.setMinutes(Math.ceil((now.getMinutes() + 5) / 15) * 15, 0, 0)
    return localMinute(now)
  }
  return localMinute(time)
}

function offsetDate(date: Date, n: number) {
  const day = new Date(date)
  day.setDate(day.getDate() + n)
  return day
}

type Props = {
  session: Session
  date?: string
  onSelect: (day: string) => void
  invitee?: string
  open: (screen: MeetingScreen) => void
  toolbar: HTMLDivElement | null
}

function MonthPicker({
  selected,
  today,
  select,
  days,
  markers,
}: {
  selected: Date
  today: string
  select: (d: Date) => void
  days: Date[]
  markers: Map<string, Occurrence[]>
}) {
  const grid = useRef<HTMLDivElement>(null)
  const focusDate = useRef(false)
  const key = dayKey(selected)
  useLayoutEffect(() => {
    if (!focusDate.current) return
    focusDate.current = false
    grid.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus()
  }, [selected])
  return (
    <aside className="cal-month">
      <div className="cal-month-head">
        <h3 aria-live="polite">{dates.month.format(selected)}</h3>
        <button
          className="icon-btn"
          aria-label={t('Previous month', '上个月')}
          onClick={() => select(shiftMonth(selected, -1))}
        >
          <CaretLeftIcon size={15} />
        </button>
        <button className="tm-link" onClick={() => select(new Date())}>
          {t('Today', '今天')}
        </button>
        <button
          className="icon-btn"
          aria-label={t('Next month', '下个月')}
          onClick={() => select(shiftMonth(selected, 1))}
        >
          <CaretRightIcon size={15} />
        </button>
      </div>
      <div className="cal-week">
        {days.slice(0, 7).map((day) => (
          <span key={day.getDay()}>{dates.weekday.format(day).replace(/^周/, '')}</span>
        ))}
      </div>
      <div ref={grid} className="cal-days" role="group" aria-label={dates.month.format(selected)}>
        {days.map((day) => {
          const id = dayKey(day)
          const entries = markers.get(id) ?? []
          const hint = entries.map((e) => dates.clock.format(e.at) + ' ' + e.call.topic).join(' · ')
          return (
            <button
              type="button"
              key={id}
              data-date={id}
              tabIndex={id === key ? 0 : -1}
              className={day.getMonth() !== selected.getMonth() ? 'cal-outside' : ''}
              title={hint || undefined}
              aria-label={[dates.fullDate.format(day), hint].filter(Boolean).join(', ')}
              aria-current={id === today ? 'date' : undefined}
              aria-pressed={id === key}
              onClick={() => select(day)}
              onKeyDown={(event) => {
                if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return
                const weekday = (day.getDay() + 6) % 7
                const offsets: Record<string, number> = {
                  ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7,
                  Home: -weekday, End: 6 - weekday,
                }
                const next = event.key === 'PageUp' || event.key === 'PageDown'
                  ? shiftMonth(day, (event.key === 'PageUp' ? -1 : 1) * (event.shiftKey ? 12 : 1))
                  : Object.hasOwn(offsets, event.key) ? offsetDate(day, offsets[event.key]) : null
                if (!next) return
                event.preventDefault()
                if (dayKey(next) === key) return
                focusDate.current = true
                select(next)
              }}
            >
              <span>{day.getDate()}</span>
              {entries.length > 0 && (
                <i aria-hidden="true">
                  {entries.slice(0, 3).map(({ call }) => (
                    <b key={call.id} data-status={call.status} />
                  ))}
                </i>
              )}
            </button>
          )
        })}
      </div>
      <div className="cal-zone">
        <GlobeHemisphereWestIcon size={16} />
        {zone.split('/').at(-1)?.replaceAll('_', ' ')}{' '}
        <span>{dates.localTime.formatToParts(selected).find((p) => p.type === 'timeZoneName')?.value}</span>
      </div>
    </aside>
  )
}

function PersonBadge({ bot, bots }: { bot?: Bot; bots: Bot[] }) {
  return (
    <span className="tm-identity" data-tone={bot && memberTone(bots.indexOf(bot))}>
      {bot ? Array.from(bot.name.trim())[0]?.toUpperCase() : <UserIcon size={14} weight="fill" />}
    </span>
  )
}

export function CalendarDetails({ bots, call, at }: { bots: Bot[]; call: TeamCall; at: Date }) {
  const people = [
    { id: 'host', bot: undefined, name: t('You', '你'), role: t('Host', '主持人') },
    ...call.members.map(({ bot_id: id }) => {
      const bot = bots.find((b) => b.id === id)
      return { id, bot, name: bot?.name ?? t('Former member', '原成员'), role: bot?.role }
    }),
  ]
  return (
    <div className="cal-detail">
      <div className="cal-detail-heading">
        <strong>{call.topic}</strong>
        <div className="cal-detail-meta">
          <span>
            <ClockIcon size={15} />
            <time dateTime={at.toISOString()}>
              {dates.shortDate.format(at)} · {dates.weekday.format(at)} · {dates.clock.format(at)}
            </time>
          </span>
          {call.repeat !== 'once' && (
            <span>
              <ArrowsClockwiseIcon size={14} />
              {call.repeat === 'daily' ? t('Daily', '每天') : t('Weekly', '每周')}
            </span>
          )}
        </div>
      </div>
      <h3>
        {t('Participants', '参会人')} · {people.length}
      </h3>
      <ul>
        {people.map(({ id, bot, name, role }) => (
          <li key={id}>
            <span className="cal-avatars" aria-hidden="true">
              <PersonBadge bot={bot} bots={bots} />
            </span>
            <span>
              {name}
              <small>{role}</small>
            </span>
          </li>
        ))}
      </ul>
      {call.repeat !== 'once' && (
        <p className="tm-sub">
          {t('Changes apply to all upcoming occurrences.', '编辑或取消将影响所有尚未开始的重复会议。')}
        </p>
      )}
    </div>
  )
}

function Attendees({ session, call }: { session: Session; call: TeamCall }) {
  const members = call.members.map(({ bot_id }) => session.data.bots.find((b) => b.id === bot_id))
  const names = [t('You', '你'), ...members.map((b) => b?.name ?? t('Former member', '原成员'))]
  const count = t(`${names.length} participants`, `${names.length} 人参会`)
  return (
    <span className="cal-party">
      <span className="cal-avatars" aria-hidden="true">
        <PersonBadge bots={session.data.bots} />
        {members.slice(0, 3).map((bot, i) => (
          <PersonBadge key={i} bot={bot} bots={session.data.bots} />
        ))}
      </span>
      <span className="tm-name" title={names.join(t(', ', '、'))}>
        <span className="cal-guest-names">{names.length > 4 ? count : names.join(t(', ', '、'))}</span>
        <span className="cal-guest-count">{count}</span>
      </span>
    </span>
  )
}

function Meeting({
  item,
  session,
  open,
  dated = false,
}: {
  item: Occurrence
  session: Session
  open: Props['open']
  dated?: boolean
}) {
  const { call, at, projected } = item
  const recurring = call.repeat !== 'once'
  const status = recurring && call.status === 'scheduled'
    ? call.repeat === 'daily' ? t('Daily', '每天') : t('Weekly', '每周')
    : state[call.status]
  return (
    <button
      type="button"
      className="tm-calendar-event cal-row"
      data-status={call.status}
      onClick={() => open(projected ? { callId: call.id, occurrence: at } : call.id)}
    >
      {dated && (
        <span className="cal-row-day">
          {dates.shortDate.format(at)}
          <span>{dates.weekday.format(at)}</span>
        </span>
      )}
      <time className="cal-row-time" dateTime={at.toISOString()}>{dates.clock.format(at)}</time>
      <span className="cal-row-body">
        <strong>{call.topic}</strong>
        {(recurring || call.status !== 'scheduled') && (
          <span className="cal-row-state">
            {recurring && <ArrowsClockwiseIcon size={13} />}
            {status}
          </span>
        )}
        {!dated && <Attendees session={session} call={call} />}
      </span>
      <CaretRightIcon className="cal-chevron" size={15} />
    </button>
  )
}

export function TeamCalendar({ session, date, onSelect, invitee, open, toolbar }: Props) {
  const { data, busy } = session
  const calls = data.calls ?? empty
  const [today, setToday] = useState(() => dayKey(new Date()))
  const selected = useMemo(() => new Date((date || today) + 'T00:00:00'), [date, today])
  const key = dayKey(selected)
  const viewport = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    viewport.current?.scrollTo({ top: 0 })
  }, [key])
  const days = useMemo(() => monthDays(selected), [selected])
  const byDay = useMemo(() => {
    const map = new Map<string, Occurrence[]>()
    for (const item of occurrences(calls, days)) {
      const k = dayKey(item.at)
      const items = map.get(k) ?? []
      items.push(item)
      map.set(k, items)
    }
    return map
  }, [calls, days])
  const agenda = byDay.get(key) ?? []
  const later = useMemo(() => {
    // Include the next occurrence of each series even past the visible month.
    const from = new Date((key < today ? today : key) + 'T00:00:00')
    const span = Array.from({ length: 8 }, (_, i) => offsetDate(from, i))
    const future = calls.filter((c) => c.status === 'scheduled' || c.status === 'ringing' || c.status === 'live')
    const next = new Map<string, Occurrence>()
    for (const item of occurrences(future, span)) {
      if (dayKey(item.at) > key && !next.has(item.call.id)) next.set(item.call.id, item)
    }
    for (const call of future) {
      const at = new Date(call.at)
      if (dayKey(at) > key && !next.has(call.id)) next.set(call.id, { call, at, projected: false })
    }
    return [...next.values()].sort((a, b) => +a.at - +b.at)
  }, [calls, key, today])
  const history = calls
    .filter((c) => (c.status === 'ended' || c.status === 'missed') && dayKey(new Date(c.at)) !== key)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  useEffect(() => {
    const sync = () => setToday(dayKey(new Date()))
    const handle = window.setInterval(sync, 30000)
    window.addEventListener('focus', sync)
    return () => {
      window.clearInterval(handle)
      window.removeEventListener('focus', sync)
    }
  }, [])
  const create = () => open({ ids: invitee ? [invitee] : [], time: startTime(selected), topic: '' })
  const canBook =
    data.settings.enabled && data.bots.some((b) => !b.paused && !b.archived && session.engines.includes(b.engine))
  const relative =
    key === today
      ? t('Today', '今天')
      : dayKey(offsetDate(selected, -1)) === today
        ? t('Tomorrow', '明天')
        : dayKey(offsetDate(selected, 1)) === today
          ? t('Yesterday', '昨天')
          : null
  const priority =
    agenda.find((i) => ['live', 'ringing'].includes(i.call.status)) ??
    agenda.find((i) => i.call.status === 'scheduled') ??
    agenda[0]
  return (
    <section ref={viewport} className="tm-calendar" aria-label={t('Team calendar', '团队日历')}>
      {toolbar &&
        createPortal(
          <button className="tm-action primary cal-new" disabled={busy || !canBook} onClick={create}>
            <IconPlus size={15} />
            {t('New meeting', '新建会议')}
          </button>,
          toolbar,
        )}
      <div className="cal-content">
        <MonthPicker
          selected={selected}
          select={(day) => onSelect(dayKey(day))}
          days={days}
          markers={byDay}
          today={today}
        />
        <div className="tm-calendar-agenda">
          <header className="cal-heading" aria-live="polite">
            <h2>{relative ?? dates.shortDate.format(selected)}</h2>
            <span>{relative ? dates.headingDate.format(selected) : dates.longDay.format(selected)}</span>
            {agenda.length > 1 && <small>{t(`${agenda.length} meetings`, `${agenda.length} 场会议`)}</small>}
          </header>
          <div key={key} className="cal-entries">
            {priority ? (
              <Meeting item={priority} open={open} session={session} />
            ) : (
              <p className="cal-free">
                {key === today
                  ? t('No meetings today', '今天没有会议')
                  : t('No meetings this day', '当天没有会议')}
              </p>
            )}
            {agenda
              .filter((entry) => entry !== priority)
              .map((item) => (
                <Meeting key={item.call.id} item={item} session={session} open={open} />
              ))}
            {!!later.length && (
              <section className="cal-section">
                <h3>{t('Coming up', '接下来的会议')}</h3>
                {later.map((item) => (
                  <Meeting key={item.call.id} item={item} session={session} open={open} dated />
                ))}
              </section>
            )}
            {!!history.length && (
              <details className="cal-section">
                <summary>
                  {t('Call history', '通话记录')} <small>{history.length}</small>
                  <CaretRightIcon size={14} />
                </summary>
                {history.map((call) => (
                  <Meeting
                    key={call.id}
                    item={{ call, at: new Date(call.at), projected: false }}
                    session={session}
                    open={open}
                    dated
                  />
                ))}
              </details>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
