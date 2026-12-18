import type { TeamCall } from '../../../shared/team'

/** All day boundaries are on the same local clock as Team's scheduler. */
export function dayKey(d: Date): string {
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
    .map((n, i) => String(n).padStart(i === 0 ? 4 : 2, '0'))
    .join('-')
}

export function monthDays(month: Date): Date[] {
  const start = new Date(month)
  start.setDate(1)
  start.setHours(0, 0, 0, 0)
  const leading = (start.getDay() + 6) % 7
  return Array.from({ length: 42 }, (_, i) => {
    const cell = new Date(start)
    cell.setDate(1 - leading + i)
    return cell
  })
}

export function shiftMonth(d: Date, offset: number): Date {
  const result = new Date(d)
  // Jump straight to the target month's last day. setMonth alone would
  // turn January 31 into a day in March and skip February entirely.
  const last = new Date(d)
  last.setHours(12, 0, 0, 0)
  last.setMonth(d.getMonth() + offset + 1, 0)
  result.setMonth(d.getMonth() + offset, Math.min(d.getDate(), last.getDate()))
  return result
}

type Occurrence = { call: TeamCall; at: Date; projected: boolean }

// Schedule::next uses HH:MM local, the earlier instant in an autumn overlap,
// and the first valid minute after a spring gap (02:30 -> 03:00, not 03:30).
function wallTime(day: Date, start: Date): Date {
  const at = new Date(day)
  at.setHours(start.getHours(), start.getMinutes(), 0, 0)
  if (at.getHours() !== start.getHours() || at.getMinutes() !== start.getMinutes()) {
    const desired = start.getHours() * 60 + start.getMinutes()
    while (true) {
      const previous = new Date(at.getTime() - 60000)
      if (dayKey(previous) !== dayKey(day) || previous.getHours() * 60 + previous.getMinutes() < desired) break
      at.setTime(previous.getTime())
    }
  }
  return at
}

export function occurrences(calls: TeamCall[], days: Date[]): Occurrence[] {
  const visible = new Map(days.filter((day) => Number.isFinite(day.getTime())).map((day) => [dayKey(day), day]))
  if (!visible.size) return []
  const results: Occurrence[] = []
  const occupied = new Set<string>()
  const recurring: { call: TeamCall; start: Date; series: string }[] = []
  // Core materializes the next call with a new ID and makes the previous
  // one "once". Preserve every real record; projections never replace one.
  for (const call of new Map(calls.map((c) => [c.id, c])).values()) {
    const start = new Date(call.at)
    if (!Number.isFinite(start.getTime())) continue
    const series = call.invitation_id ? 'invitation:' + call.invitation_id : 'call:' + call.id
    const key = dayKey(start)
    if (visible.has(key)) {
      results.push({ call, at: start, projected: false })
      occupied.add(series + '/' + key)
    }
    if (call.status === 'scheduled' && (call.repeat === 'daily' || call.repeat === 'weekly')) {
      recurring.push({ call, start, series })
    }
  }

  for (const { call, start, series } of recurring) {
    const first = dayKey(start)
    for (const [key, day] of visible) {
      if (key <= first || (call.repeat === 'weekly' && day.getDay() !== start.getDay())) continue
      const slot = series + '/' + key
      if (occupied.has(slot)) continue
      const at = wallTime(day, start)
      if (dayKey(at) !== key) continue
      results.push({ call, at, projected: true })
      occupied.add(slot)
    }
  }
  return results.sort((a, b) => a.at.getTime() - b.at.getTime())
}
