import assert from 'node:assert/strict'
import { test } from 'node:test'
import { duration, focusWeek } from './kit.ts'

test('focus time reads in hours and minutes', () => {
  assert.deepEqual([0, 45, 60, 75, 250].map(duration), ['0 min', '45 min', '1 h', '1 h 15 min', '4 h 10 min'])
})

test('a week is drawn only when all seven days are well formed', () => {
  const day = (d: string, o: object = {}) => ({ day: d, minutes: 25, sessions: 1, held: 2, stars: 0, ...o })
  const week = Array.from({ length: 7 }, (_, i) => day(`2026-11-2${i}`))
  assert.equal(focusWeek(week), week)
  // More was refunded than paid that day: the chart still draws it.
  const refunded = week.map((d, i) => (i === 3 ? { ...d, stars: -5 } : d))
  assert.equal(focusWeek(refunded), refunded)

  const broken = (i: number, o: object) => week.map((d, j) => (j === i ? { ...d, ...o } : d))
  for (const bad of [
    undefined,
    null,
    'week',
    {},
    week.slice(1),
    [...week, day('2026-11-27')],
    broken(0, { day: '2026-13-01' }),
    broken(1, { day: 'Monday' }),
    broken(2, { day: 20261122 }),
    broken(3, { minutes: Number.NaN }),
    broken(4, { sessions: -1 }),
    broken(5, { held: '2' }),
    broken(6, { stars: Number.POSITIVE_INFINITY }),
    week.map((d, j) => (j === 6 ? null : d)),
  ])
    assert.equal(focusWeek(bad), null, JSON.stringify(bad))
})
