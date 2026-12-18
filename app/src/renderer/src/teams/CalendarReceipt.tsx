import { ArrowRightIcon } from '@phosphor-icons/react/dist/csr/ArrowRight'
import { CalendarDotsIcon } from '@phosphor-icons/react/dist/csr/CalendarDots'
import type { TeamCall } from '../../../shared/team'
import { dayKey } from './calendarDates'
import { t } from '../locale'
import { stamp, type Session } from './model'

export function CalendarReceipt({ call, session }: { call: TeamCall; session: Session }) {
  const join = call.status === 'live' || call.status === 'ringing'
  const label = join ? t('Join call', '进入通话') : t('View in calendar', '在日历中查看')
  const at = new Date(call.at)
  return (
    <button
      className="tm-calendar-receipt"
      onClick={() => (join ? session.openMeeting?.(call.id) : session.navigate('calendar', dayKey(at)))}
    >
      <CalendarDotsIcon size={19} aria-hidden />
      <span className="tm-receipt-info">
        <strong>{call.topic}</strong>
        <span className="tm-sub">
          <time dateTime={call.at}>{stamp(call.at)}</time>
          {' · '}{t(`${call.members.length + 1} participants`, `${call.members.length + 1} 人参会`)}
        </span>
      </span>
      <span className="tm-receipt-open">
        {label}
        <ArrowRightIcon size={15} />
      </span>
    </button>
  )
}
