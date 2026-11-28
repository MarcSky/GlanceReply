import type { CalendarState, OptionId, ReplyOption } from '@glancereply/contract'
import { LATE_SHIFT } from './slots.ts'
import { dayDiff, gmtLabel, hhmm } from './time.ts'

export const LABEL_MAX = 28

export type ReplyCtx = {
  timeZone: string
  tzSuffix: boolean
  now: number
  calendar: CalendarState
  slots: number[]
}

export const TEXT = {
  offerBusy: (u: string, z: string) => `Busy till ${u}${z}. Free for a call at:`,
  offerFree: (z: string) => `Free now. Or later at${z}:`,
  after: (u: string, z: string) => `Busy till ${u}${z}. Will reply after.`,
  busy: "Can't talk right now.",
  now: 'Free now, call me.',
  notToday: 'Not today, sorry.',
  laterReply: 'Will reply later.',
  labelOffer: (s: string) => `Offer ${s}`,
  labelAfter: (u: string) => `Reply after ${u}`,
  labelBusy: "Can't talk now",
  labelNow: 'Call me now',
  labelNotToday: 'Not today',
  labelLaterReply: 'Will reply later',
  late10: (t: string, z: string) => `Running 10 min late. Moved our call to ${t}${z}.`,
  lateMove: (t: string, z: string) => `Running late. Moved our call to ${t}${z}.`,
  booked: (d: string) => `Booked: ${d}.`,
  taken: 'That time just got taken. Free at:',
  takenNone: 'That time just got taken.',
  expired: 'This offer has expired.',
  ackBooked: 'Booked',
  ackAlready: 'Already booked',
  ackWearer: 'Only the contact can pick a time.',
  ackError: "Couldn't book, try again",
  event: (c: string) => `Call: ${c}`,
  // Generic on purpose: a task name could show private details in a shared calendar.
  focusEvent: 'Focus time',
  // Telegram HTML, sent as a photo caption (at most 1024 characters). The text is fixed, so nothing needs escaping.
  welcome: [
    '<b>👓 GlanceReply</b>',
    '<i>Answer Telegram from your Even Realities G2 glasses.</i>',
    '',
    '📩 <b>Read at a glance.</b> New messages show on the glasses, no phone in hand.',
    '🔤 <b>Easy to read, even with dyslexia.</b> Every message comes whole, page by page, and Easy read sets it in short lines of about four words.',
    '📅 <b>Reply with a real time.</b> Replies offer times that are free in your calendar, and a contact books a call with one tap.',
    '🎯 <b>Focus for 25, 50 or 90 min.</b> Messages wait until you are done.',
    '⭐ <b>Urgent, if you want it.</b> Someone who must reach you pays a few Stars to get through.',
    '🔒 <b>Nothing is sent</b> until you tap Send.',
    '',
    '<blockquote>Setup takes a minute: pair the glasses, then connect Telegram. Google Calendar is optional.</blockquote>',
  ].join('\n'),
  // Plain text: Telegram shows the bot description (up to 512 characters) and the short one (up to 120) unformatted.
  botDescription: [
    '👓 Answer Telegram from your Even Realities G2 glasses.',
    '',
    '🔤 Easy to read, even with dyslexia: whole messages, page by page, in short lines.',
    '📅 Replies offer times that are free in your calendar, and a contact books a call with one tap.',
    '🎯 Focus for 25, 50 or 90 minutes: messages wait until you are done.',
    '🔒 Nothing is sent until you tap Send.',
    '',
    'Tap Start to set it up.',
  ].join('\n'),
  botAbout: 'Answer Telegram from your G2 glasses, with call times from your calendar.',
  openApp: 'Open GlanceReply',
  practiceContact: 'Sam',
  practiceText: 'Hi! Can we have a quick call today?',
  urgentButton: (stars: number) => `Urgent · ${stars} ⭐`,
  invoiceTitle: 'Get through now',
  invoiceDescription:
    'Your messages show on their glasses right away, even during focus, until their meeting ends. Ordinary messages stay free.',
  checkoutClosed: 'This offer is no longer open.',
  urgentHint:
    'Busy and someone really needs you? Turn on Urgent in GlanceReply: during a meeting your replies carry a button, a contact pays a few Stars, and your glasses show them at once. You can give the Stars back with one tap.',
}

const CALL_WORDS = /\b(call|meet|meeting|zoom|chat|talk|ring)\b/i

export const isCallRequest = (text: string) => CALL_WORDS.test(text)

export function slotLabel(t: number, now: number, tz: string, short = false): string {
  const time = hhmm(t, tz)
  return dayDiff(t, now, tz) === 0 ? time : `${short ? 'Tmrw' : 'Tomorrow'} ${time}`
}

export const dayPhrase = (t: number, now: number, tz: string) =>
  `${dayDiff(t, now, tz) === 0 ? 'today' : 'tomorrow'} ${hhmm(t, tz)}`

const zoneSuffix = (ctx: ReplyCtx) => (ctx.tzSuffix ? ` (${gmtLabel(ctx.now, ctx.timeZone)})` : '')

function offerLabel(ctx: ReplyCtx): string {
  const labels = ctx.slots.map((t) => slotLabel(t, ctx.now, ctx.timeZone, true))
  const full = TEXT.labelOffer(labels.join(' · '))
  return full.length <= LABEL_MAX ? full : TEXT.labelOffer(`${labels[0]} +${labels.length - 1}`)
}

export function options(ctx: ReplyCtx, callRequest: boolean): ReplyOption[] {
  const cal = ctx.calendar
  const offer: ReplyOption[] = ctx.slots.length ? [{ id: 'offer', label: offerLabel(ctx) }] : []
  if (cal.status === 'busy') {
    const after: ReplyOption = { id: 'after', label: TEXT.labelAfter(hhmm(cal.until, ctx.timeZone)) }
    const busy: ReplyOption = { id: 'busy', label: TEXT.labelBusy }
    return callRequest ? [...offer, after, busy] : [after, ...offer, busy]
  }
  if (cal.status === 'free') {
    const now: ReplyOption = { id: 'now', label: TEXT.labelNow }
    const later: ReplyOption = { id: 'later_reply', label: TEXT.labelLaterReply }
    return callRequest ? [...offer, now, { id: 'not_today', label: TEXT.labelNotToday }] : [later, ...offer, now]
  }
  return [
    { id: 'busy', label: TEXT.labelBusy },
    { id: 'later_reply', label: TEXT.labelLaterReply },
  ]
}

export function replyText(ctx: ReplyCtx, id: OptionId): string | null {
  const cal = ctx.calendar
  switch (id) {
    case 'offer':
      if (!ctx.slots.length) return null
      if (cal.status === 'busy') return TEXT.offerBusy(hhmm(cal.until, ctx.timeZone), zoneSuffix(ctx))
      if (cal.status === 'free') return TEXT.offerFree(zoneSuffix(ctx))
      return null
    case 'after':
      return cal.status === 'busy' ? TEXT.after(hhmm(cal.until, ctx.timeZone), zoneSuffix(ctx)) : null
    case 'busy':
      return cal.status === 'free' ? null : TEXT.busy
    case 'now':
      return cal.status === 'free' ? TEXT.now : null
    case 'not_today':
      return cal.status === 'free' ? TEXT.notToday : null
    case 'later_reply':
      return cal.status === 'busy' ? null : TEXT.laterReply
  }
}

export function lateText(ctx: ReplyCtx, start: number, target: number): string {
  const t = slotLabel(target, ctx.now, ctx.timeZone)
  return target === start + LATE_SHIFT ? TEXT.late10(t, zoneSuffix(ctx)) : TEXT.lateMove(t, zoneSuffix(ctx))
}
