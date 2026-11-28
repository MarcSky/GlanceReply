import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Me } from '@glancereply/contract'
import { changed } from './sync.ts'

const me = (now: number, title = 'Write') =>
  ({
    setup: 'done',
    tasks: [{ id: 't1', title, day: null, note: '' }],
    today: { now, calendar: 'none', focus: null, week: [], bookings: [], followUps: [] },
  }) as unknown as Me

test('a poll redraws when the data or the minute changes, and not for the seconds alone', () => {
  const start = Date.parse('2026-11-28T10:00:05Z')
  assert.equal(changed(null, me(start)), true)
  assert.equal(changed(me(start), me(start + 50_000)), false)
  assert.equal(changed(me(start), me(start + 60_000)), true)
  assert.equal(changed(me(start), me(start, 'Read')), true)
})
