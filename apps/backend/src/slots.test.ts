import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blockAt, computeSlots, lateSlot, merge, nextBusy, type SlotSettings, subtract, timeline } from './slots.ts'
import { gmtLabel, hhmm, startOfDay, toUtc } from './time.ts'

const S: SlotSettings = {
  timeZone: 'Asia/Dubai',
  dayStart: '09:00',
  dayEnd: '19:00',
  callMinutes: 30,
  bufferMinutes: 10,
  workDays: [0, 1, 2, 3, 4, 5, 6],
  breakStart: '',
  breakEnd: '',
}
const at = (h: number, m = 0, day = 25) => Date.UTC(2026, 10, day, h - 4, m)
const iv = (a: number, b: number) => ({ start: a, end: b })
const MIN = 60_000

test('merge joins overlapping, touching and closer-than-buffer intervals only', () => {
  const blocks = merge(
    [
      iv(at(10), at(11)),
      iv(at(10, 30), at(11, 30)),
      iv(at(11, 30), at(12)),
      iv(at(12, 5), at(13)),
      iv(at(13, 10), at(14)),
    ],
    10 * MIN,
  )
  assert.deepEqual(blocks, [iv(at(10), at(13)), iv(at(13, 10), at(14))])
  assert.deepEqual(merge([iv(at(10), at(11)), iv(at(11), at(12))], 0), [iv(at(10), at(12))])
  assert.deepEqual(merge([iv(at(12), at(11))], 0), [])
})

test('busy block and next busy start', () => {
  const blocks = merge([iv(at(14, 30), at(15, 30)), iv(at(16), at(17))], 10 * MIN)
  assert.deepEqual(blockAt(blocks, at(15)), iv(at(14, 30), at(15, 30)))
  assert.equal(blockAt(blocks, at(15, 30)), null)
  assert.equal(nextBusy(blocks, at(15)), at(16))
  assert.equal(nextBusy(blocks, at(17)), null)
})

test('slots start after busy-until plus buffer, then the next window today, then tomorrow', () => {
  const blocks = merge([iv(at(14, 30), at(15, 30))], 10 * MIN)
  assert.deepEqual(computeSlots(blocks, at(15), S), [at(15, 40), at(16, 20), at(9, 0, 26)])
})

test('a call that does not fit before the next busy block moves past it', () => {
  const blocks = merge([iv(at(14, 30), at(15, 30)), iv(at(16), at(17))], 10 * MIN)
  assert.deepEqual(computeSlots(blocks, at(15), S), [at(17, 10), at(17, 50), at(9, 0, 26)])
})

test('slots respect preferred hours', () => {
  assert.deepEqual(computeSlots([], at(17), { ...S, dayEnd: '18:00' }), [at(17, 10), at(9, 0, 26)])
  assert.deepEqual(computeSlots([], at(20), S), [at(9, 0, 26)])
  assert.deepEqual(computeSlots([], at(7, 3), S), [at(9), at(9, 40), at(9, 0, 26)])
})

test('a call never crosses midnight', () => {
  const late = { ...S, dayStart: '00:00', dayEnd: '23:59' }
  const slots = computeSlots([], at(23, 20), late)
  assert.equal(slots.length, 1)
  assert.equal(slots[0], at(0, 0, 26))
})

test('a busy block crossing midnight keeps its end as busy-until', () => {
  const blocks = merge([iv(at(23), at(1, 0, 26))], 10 * MIN)
  assert.deepEqual(blockAt(blocks, at(23, 30)), iv(at(23), at(1, 0, 26)))
  assert.deepEqual(computeSlots(blocks, at(23, 30), S), [at(9, 0, 26)])
})

test('daylight saving change is handled by local time', () => {
  const berlin = { ...S, timeZone: 'Europe/Berlin' }
  const now = Date.UTC(2026, 9, 24, 18, 0)
  assert.deepEqual(computeSlots([], now, berlin), [Date.UTC(2026, 9, 25, 8, 0)])
  assert.equal(startOfDay(now, 'Europe/Berlin', 1), Date.UTC(2026, 9, 24, 22, 0))
  assert.equal(startOfDay(now, 'Europe/Berlin', 2), Date.UTC(2026, 9, 25, 23, 0))
  assert.equal(toUtc({ y: 2026, m: 10, d: 25, h: 12, min: 0 }, 'Europe/Berlin'), Date.UTC(2026, 9, 25, 11, 0))
})

test('time labels', () => {
  assert.equal(hhmm(at(15, 40), 'Asia/Dubai'), '15:40')
  assert.equal(gmtLabel(at(15), 'Asia/Dubai'), 'GMT+4')
  assert.equal(gmtLabel(at(15), 'Asia/Kolkata'), 'GMT+5:30')
  assert.equal(gmtLabel(at(15), 'UTC'), 'GMT')
  assert.equal(gmtLabel(at(15), 'America/New_York'), 'GMT-5')
})

test('subtract removes one interval and keeps the rest', () => {
  assert.deepEqual(subtract([iv(at(10), at(12))], iv(at(10, 30), at(11))), [iv(at(10), at(10, 30)), iv(at(11), at(12))])
  assert.deepEqual(subtract([iv(at(10), at(11))], iv(at(10), at(11))), [])
})

test('running late shifts by ten minutes when free, otherwise to the next fitting slot', () => {
  const booking = iv(at(15, 40), at(16, 10))
  assert.equal(lateSlot([iv(at(14, 30), at(15, 30)), booking], booking, at(15, 35), S), at(15, 50))
  assert.equal(lateSlot([booking, iv(at(15, 55), at(17))], booking, at(15, 35), S), at(17, 10))
  assert.equal(lateSlot([booking], booking, at(18, 50), S), at(9, 0, 26))
})

test('working days and the daily break limit the offered slots', () => {
  // 25 November 2026 is a Wednesday (3).
  const blocks = [iv(at(14, 30), at(15, 30))]
  assert.deepEqual(computeSlots(blocks, at(15), S), [at(15, 40), at(16, 20), at(9, 0, 26)])
  assert.deepEqual(computeSlots(blocks, at(15), { ...S, workDays: [4] }), [at(9, 0, 26)])
  assert.deepEqual(computeSlots(blocks, at(15), { ...S, workDays: [3] }), [at(15, 40), at(16, 20)])
  assert.deepEqual(computeSlots(blocks, at(15), { ...S, breakStart: '15:30', breakEnd: '16:30' }), [
    at(16, 30),
    at(17, 10),
    at(9, 0, 26),
  ])
})

test('timeline lists the rest of today as busy blocks and the free windows inside working hours', () => {
  const blocks = [iv(at(14, 30), at(15, 30)), iv(at(17), at(18))]
  const busy = [
    { start: at(15), end: at(15, 30), kind: 'busy' },
    { start: at(17), end: at(18), kind: 'busy' },
  ]
  assert.deepEqual(timeline(blocks, at(15), S), [
    busy[0],
    { start: at(15, 30), end: at(17), kind: 'free' },
    busy[1],
    { start: at(18), end: at(19), kind: 'free' },
  ])
  assert.deepEqual(timeline(blocks, at(15), { ...S, breakStart: '16:00', breakEnd: '16:30' }), [
    busy[0],
    { start: at(15, 30), end: at(16), kind: 'free' },
    { start: at(16, 30), end: at(17), kind: 'free' },
    busy[1],
    { start: at(18), end: at(19), kind: 'free' },
  ])
  assert.deepEqual(timeline(blocks, at(15), { ...S, workDays: [4] }), busy)
  assert.deepEqual(timeline([], at(7), S), [{ start: at(9), end: at(19), kind: 'free' }])
  assert.deepEqual(timeline([], at(20), S), [])
})
