import { atLocal, MIN, parts, startOfDay, weekday } from './time.ts'

export type Interval = { start: number; end: number }

export type SlotSettings = {
  timeZone: string
  dayStart: string
  dayEnd: string
  callMinutes: number
  bufferMinutes: number
  workDays: number[]
  breakStart: string
  breakEnd: string
}

export const LATE_SHIFT = 10 * MIN

const STEP = 10 * MIN

export function merge(busy: Interval[], gap: number): Interval[] {
  const sorted = busy.filter((i) => i.end > i.start).sort((a, b) => a.start - b.start)
  const blocks: Interval[] = []
  for (const interval of sorted) {
    const last = blocks[blocks.length - 1]
    if (last && (interval.start <= last.end || interval.start - last.end < gap))
      last.end = Math.max(last.end, interval.end)
    else blocks.push({ start: interval.start, end: interval.end })
  }
  return blocks
}

export function subtract(busy: Interval[], cut: Interval): Interval[] {
  return busy.flatMap((interval) => {
    if (interval.end <= cut.start || interval.start >= cut.end) return [interval]
    const rest: Interval[] = []
    if (interval.start < cut.start) rest.push({ start: interval.start, end: cut.start })
    if (interval.end > cut.end) rest.push({ start: cut.end, end: interval.end })
    return rest
  })
}

export const blockAt = (blocks: Interval[], now: number) => blocks.find((b) => b.start <= now && now < b.end) ?? null

export const nextBusy = (blocks: Interval[], now: number) => blocks.find((b) => b.start > now)?.start ?? null

// The daily break on the local day of `t`. It blocks call offers but does not make the wearer busy.
const breakOf = (t: number, settings: SlotSettings): Interval | null =>
  settings.breakStart && settings.breakEnd
    ? {
        start: atLocal(t, settings.timeZone, settings.breakStart),
        end: atLocal(t, settings.timeZone, settings.breakEnd),
      }
    : null

function withinPreferredHours(start: number, settings: SlotSettings): boolean {
  const end = start + settings.callMinutes * MIN
  const startDay = parts(start, settings.timeZone)
  const endDay = parts(end - 1, settings.timeZone)
  const sameDay = startDay.y === endDay.y && startDay.m === endDay.m && startDay.d === endDay.d
  const pause = breakOf(start, settings)
  return (
    sameDay &&
    settings.workDays.includes(weekday(start, settings.timeZone)) &&
    start >= atLocal(start, settings.timeZone, settings.dayStart) &&
    end <= atLocal(start, settings.timeZone, settings.dayEnd) &&
    !(pause && start < pause.end && end > pause.start)
  )
}

export function slotFits(blocks: Interval[], start: number, settings: SlotSettings): boolean {
  const buffer = settings.bufferMinutes * MIN
  const from = start - buffer
  const to = start + settings.callMinutes * MIN + buffer
  return withinPreferredHours(start, settings) && !blocks.some((b) => b.start < to && b.end > from)
}

export function firstFreeSlot(blocks: Interval[], from: number, until: number, settings: SlotSettings) {
  for (let start = Math.ceil(from / STEP) * STEP; start < until; start += STEP)
    if (slotFits(blocks, start, settings)) return start
  return null
}

export function computeSlots(blocks: Interval[], now: number, settings: SlotSettings): number[] {
  const endOfToday = startOfDay(now, settings.timeZone, 1)
  const endOfTomorrow = startOfDay(now, settings.timeZone, 2)
  const slots: number[] = []
  const first = firstFreeSlot(blocks, now + 1, endOfToday, settings)
  if (first !== null) {
    slots.push(first)
    const gap = (settings.callMinutes + settings.bufferMinutes) * MIN
    const second = firstFreeSlot(blocks, first + gap, endOfToday, settings)
    if (second !== null) slots.push(second)
  }
  const tomorrow = firstFreeSlot(blocks, endOfToday, endOfTomorrow, settings)
  if (tomorrow !== null) slots.push(tomorrow)
  return slots
}

// The rest of today: merged busy blocks, and the free windows left inside working hours.
export function timeline(blocks: Interval[], now: number, settings: SlotSettings) {
  const dayEnd = startOfDay(now, settings.timeZone, 1)
  const busy = blocks
    .filter((b) => b.end > now && b.start < dayEnd)
    .map((b) => ({ start: Math.max(b.start, now), end: Math.min(b.end, dayEnd), kind: 'busy' as const }))
  const workEnd = atLocal(now, settings.timeZone, settings.dayEnd)
  const workStart = Math.max(now, atLocal(now, settings.timeZone, settings.dayStart))
  let free: Interval[] =
    settings.workDays.includes(weekday(now, settings.timeZone)) && workStart < workEnd
      ? [{ start: workStart, end: workEnd }]
      : []
  const pause = breakOf(now, settings)
  for (const cut of pause ? [...blocks, pause] : blocks) free = subtract(free, cut)
  return [...busy, ...free.map((f) => ({ ...f, kind: 'free' as const }))].sort((a, b) => a.start - b.start)
}

export function lateSlot(busy: Interval[], booking: Interval, now: number, settings: SlotSettings) {
  const blocks = merge(subtract(busy, booking), settings.bufferMinutes * MIN)
  const target = booking.start + LATE_SHIFT
  if (target > now && slotFits(blocks, target, settings)) return target
  return firstFreeSlot(blocks, Math.max(target, now + 1), startOfDay(now, settings.timeZone, 2), settings)
}

export const slotValid = (busy: Interval[], start: number, now: number, settings: SlotSettings) =>
  start > now && slotFits(merge(busy, settings.bufferMinutes * MIN), start, settings)
