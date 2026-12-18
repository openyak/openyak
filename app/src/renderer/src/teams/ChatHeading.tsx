import type { ReactNode } from 'react'
import { localizedTable, t } from '../locale'
import { stamp } from './model'

const dates = localizedTable(() => {
  const locale = t('en-US', 'zh-CN')
  return {
    date: new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', weekday: 'short' }),
    past: new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }),
  }
})

export function DayBreak({ at, previous }: { at: string; previous?: string }) {
  const current = new Date(at)
  if (!Number.isFinite(+current) || (previous && new Date(previous).toDateString() === current.toDateString()))
    return null
  const today = new Date()
  if (!previous && today.toDateString() === current.toDateString()) return null
  const label =
    today.toDateString() === current.toDateString()
      ? t('Today', '今天')
      : (today.getFullYear() === current.getFullYear() ? dates.date : dates.past).format(current)
  return (
    <time className="tm-day-break" dateTime={at} title={stamp(at)}>
      {label}
    </time>
  )
}

export function Welcome({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="tm-greeting">
      <h2>{title}</h2>
      {children && <p className="tm-text">{children}</p>}
    </div>
  )
}
