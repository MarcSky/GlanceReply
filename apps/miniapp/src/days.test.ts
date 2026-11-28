import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bucketOf, greeting, planDays } from './days.ts'

const at = (iso: string) => Date.parse(iso)

test('plan days are the next seven dates in the wearer time zone', () => {
  const days = planDays(at('2026-11-25T09:00:00Z'), 'Asia/Tbilisi')
  assert.deepEqual(
    days.map((d) => d.value),
    ['2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01'],
  )
  assert.deepEqual(
    days.map((d) => d.label),
    ['Today', 'Tomorrow', 'Fri 27', 'Sat 28', 'Sun 29', 'Mon 30', 'Tue 1'],
  )
})

test('today follows the wearer midnight, not UTC', () => {
  assert.equal(planDays(at('2026-11-25T20:30:00Z'), 'Asia/Tbilisi')[0]?.value, '2026-11-26')
  assert.equal(planDays(at('2026-11-25T03:00:00Z'), 'America/New_York')[0]?.value, '2026-11-24')
})

test('plan days cross a clock change without skipping or repeating a date', () => {
  const values = planDays(at('2026-10-24T12:00:00Z'), 'Europe/Berlin').map((d) => d.value)
  assert.deepEqual(values.slice(0, 3), ['2026-10-24', '2026-10-25', '2026-10-26'])
  assert.equal(new Set(values).size, 7)
})

test('a task falls into one list by its day', () => {
  assert.equal(bucketOf(null, '2026-11-25'), 'any')
  assert.equal(bucketOf('2026-11-20', '2026-11-25'), 'today')
  assert.equal(bucketOf('2026-11-25', '2026-11-25'), 'today')
  assert.equal(bucketOf('2026-11-26', '2026-11-25'), 'upcoming')
})

test('the greeting follows the hour in the wearer time zone', () => {
  // 09:00 UTC is 13:00 in Dubai and 04:00 in New York.
  assert.equal(greeting(at('2026-11-27T09:00:00Z'), 'Asia/Dubai'), 'Good afternoon')
  assert.equal(greeting(at('2026-11-27T09:00:00Z'), 'America/New_York'), 'Good evening')
  assert.equal(greeting(at('2026-11-27T04:00:00Z'), 'Asia/Dubai'), 'Good morning')
})
