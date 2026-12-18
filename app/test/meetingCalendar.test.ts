import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'
import { dayKey, monthDays, shiftMonth, occurrences } from '../src/renderer/src/teams/calendarDates.ts'
import type { TeamCall } from '../src/shared/team.ts'

function meeting(id: string, at: Date, patch: Partial<TeamCall> = {}): TeamCall {
  return {
    id,
    topic: 'Design review',
    at: at.toISOString(),
    repeat: 'once',
    status: 'scheduled',
    members: [],
    lines: [],
    hands: [],
    minutes: null,
    review: null,
    confirmed: false,
    ...patch,
  }
}

test('the 42 local days include grey dates on both sides and start on Monday', () => {
  const month = new Date(2026, 10, 30, 23, 30)
  const before = month.getTime()
  const days = monthDays(month)
  assert.equal(days.length, 42)
  assert.equal(dayKey(days[0]), '2026-10-26')
  assert.equal(dayKey(days[41]), '2026-12-06')
  assert.equal(new Set(days.map(dayKey)).size, 42)
  assert.equal(month.getTime(), before)
  for (const [i, day] of days.entries()) assert.equal(day.getDay(), (i + 1) % 7)
  assert.equal(dayKey(monthDays(new Date(2024, 0, 31))[0]), '2024-01-01')
})

test('month navigation clamps to the month end in both directions, including leap years', () => {
  const january = new Date(2024, 0, 31, 14, 30)
  const february = shiftMonth(january, 1)
  assert.equal(dayKey(february), '2024-02-29')
  assert.equal(february.getHours(), 14)
  assert.equal(dayKey(shiftMonth(february, 12)), '2025-02-28')
  assert.equal(dayKey(shiftMonth(january, -1)), '2023-12-31')
  assert.equal(dayKey(shiftMonth(january, 2)), '2024-03-31')
  assert.equal(dayKey(shiftMonth(new Date(2025, 2, 31), -1)), '2025-02-28')
  assert.equal(dayKey(january), '2024-01-31')
})

test('only requested local days are included, once each and sorted by time', () => {
  const midnight = new Date(2027, 0, 1)
  const evening = new Date(2026, 11, 31, 23, 59)
  const a = meeting('a', midnight, { status: 'ringing' })
  const b = meeting('b', evening, { status: 'ended' })
  const c = meeting('c', midnight, { status: 'live' })
  const outside = meeting('outside', new Date(2027, 0, 2))
  const malformed = meeting('bad', evening, { at: 'invalid' })
  const calls = [a, b, a, c, outside, malformed]
  const result = occurrences(calls, [midnight, evening, midnight])
  assert.deepEqual(
    result.map((e) => e.call.id),
    ['b', 'a', 'c'],
  )
  assert.ok(result.every((e) => !e.projected))
  assert.equal(result[0].at.getTime(), evening.getTime())
  assert.deepEqual(occurrences(calls, []), [])
})

test('daily and weekly projections use the scheduled start and never expand a past record', () => {
  const first = new Date(2027, 0, 4, 9, 15, 42)
  const daily = meeting('A', first, { repeat: 'daily' })
  const weekly = meeting('B', new Date(2027, 0, 4, 8), { repeat: 'weekly' })
  const previous = meeting('C', new Date(2027, 0, 3, 9), { repeat: 'daily', status: 'missed' })
  const dates = [11, 4, 1, 6, 3, 5].map((day) => new Date(2027, 0, day))
  const result = occurrences([daily, weekly, previous], dates)
  assert.deepEqual(
    result.map(({ call, at, projected }) => [call.id, at.getDate(), projected]),
    [
      ['C', 3, false],
      ['B', 4, false],
      ['A', 4, false],
      ['A', 5, true],
      ['A', 6, true],
      ['B', 11, true],
      ['A', 11, true],
    ],
  )
  assert.equal(result[2].at.getSeconds(), 42)
  assert.equal(result[3].at.getSeconds(), 0)
  assert.equal(result[3].at.getMinutes(), 15)
  assert.equal(result[3].call, daily)
  assert.equal(daily.at, first.toISOString())
})

test('a materialized invitation wins over a projected date, unrelated same-time calls remain', () => {
  const days = [1, 8, 15].map((d) => new Date(2027, 1, d))
  const series = meeting('series', days[0], { invitation_id: 'series-id', repeat: 'weekly' })
  const actual = meeting('real', days[1], { invitation_id: 'series-id', status: 'ringing' })
  const other = meeting('another', days[1])
  const entries = occurrences([series, actual, other], days.slice(1))
  assert.deepEqual(
    entries.map((e) => [e.call.id, e.projected]),
    [
      ['real', false],
      ['another', false],
      ['series', true],
    ],
  )
})

test('Toronto wall times follow the Core overlap and gap rules across DST changes', (t) => {
  const original = process.env.TZ
  t.after(() => {
    if (original === undefined) delete process.env.TZ
    else process.env.TZ = original
  })
  process.env.TZ = 'America/Toronto'
  assert.equal(dayKey(new Date('2026-11-01T01:00:00Z')), '2026-10-31')
  const spring = meeting('spring', new Date(2026, 2, 7, 2, 30), { repeat: 'daily' })
  const autumn = meeting('autumn', new Date(2026, 9, 25, 1, 30), { repeat: 'weekly' })
  assert.equal(occurrences([spring], [new Date(2026, 2, 8)])[0].at.toISOString(), '2026-03-08T07:00:00.000Z')
  assert.equal(occurrences([autumn], [new Date(2026, 10, 1)])[0].at.toISOString(), '2026-11-01T05:30:00.000Z')
  const regular = meeting('standup', new Date(2026, 2, 7, 10, 15), { repeat: 'daily' })
  const entries = occurrences([regular], monthDays(new Date(2026, 2, 8)))
  assert.ok(entries.every(({ at }) => at.getHours() === 10 && at.getMinutes() === 15))
  assert.equal(entries[1].at.getTime() - entries[0].at.getTime(), 23 * 60 * 60 * 1000)
})
