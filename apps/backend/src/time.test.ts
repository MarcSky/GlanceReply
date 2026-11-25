import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localDate } from './time.ts'

test('localDate is the calendar date in the time zone', () => {
  const t = Date.UTC(2026, 10, 25, 20, 30)
  assert.equal(localDate(t, 'UTC'), '2026-11-25')
  assert.equal(localDate(t, 'Asia/Tbilisi'), '2026-11-26')
  assert.equal(localDate(Date.UTC(2026, 0, 1, 3), 'America/New_York'), '2025-12-31')
})

test('localDate pads month and day, so dates compare as strings', () => {
  assert.equal(localDate(Date.UTC(2026, 0, 5, 12), 'UTC'), '2026-01-05')
  assert.ok(localDate(Date.UTC(2026, 0, 5, 12), 'UTC') < localDate(Date.UTC(2026, 9, 1, 12), 'UTC'))
})
