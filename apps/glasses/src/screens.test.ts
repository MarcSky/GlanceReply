import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Booking, InboxMessage, Notice, Preview, ReadyState } from '@glancereply/contract'
import { TEXT } from './i18n.ts'
import {
  bytes,
  EASY_LINE_CHARS,
  GLYPHS,
  HEADER_MAX,
  ITEM_MAX,
  LINE_CHARS,
  MENU_MAX,
  type Nav,
  READING_MAX,
  type Reading,
  render,
  restoreNav,
  restoreReading,
  settle,
  wrap,
} from './screens.ts'

const at = (h: number, m = 0) => Date.UTC(2026, 10, 25, h - 4, m)
const now = at(15)

const base: ReadyState = {
  status: 'ready',
  now,
  timeZone: 'Asia/Dubai',
  calendar: { status: 'busy', until: at(15, 30), next: at(16), manual: false },
  focus: null,
  telegram: 'connected',
  easyRead: false,
  inbox: [],
  bookings: [],
  notices: [],
  tasks: [],
  followUps: [],
}

const msg = (o: Partial<InboxMessage> = {}): InboxMessage => ({
  id: 1,
  contact: 'Anna',
  text: 'Hi! Can we have a quick call today?',
  received: at(14, 52),
  edited: null,
  answerable: true,
  options: [
    { id: 'offer', label: 'Offer 15:40 +2' },
    { id: 'after', label: 'Reply after 15:30' },
    { id: 'busy', label: "Can't talk now" },
  ],
  practice: false,
  urgent: false,
  ...o,
})

const preview: Preview = {
  id: 'p1',
  messageId: 1,
  bookingId: null,
  contact: 'Anna',
  text: 'Busy till 15:30 (GMT+4). Free for a call at:',
  slots: ['15:40', '16:20', 'Tomorrow 09:00'],
  offers: [
    { start: at(15, 40), end: at(16, 25) },
    { start: at(16, 20), end: at(17, 5) },
    { start: at(33), end: at(33, 45) },
  ],
  created: at(14, 55),
  urgent: null,
}

const home = { screen: 'home' } as const
const labels = (p: ReturnType<typeof render>) => p.items.map((i) => i.label)
const menuOf = (p: ReturnType<typeof render>) => (p.menu ?? []).map((i) => i.label)

test('loading, offline and pairing screens', () => {
  assert.match(render({ status: 'loading' }, home, now).header, /Loading/)
  assert.match(render({ status: 'offline' }, home, now).header, /Can't reach/)
  const pairing = render({ status: 'pairing', code: '123456', bot: '@GlanceReplyBot' }, home, now)
  assert.match(pairing.header, /Code: 123456/)
  assert.match(pairing.header, /@GlanceReplyBot/)
  assert.deepEqual(labels(pairing), ['Waiting for the code...'])
})

test('meeting screen shows busy-until, minutes left and next block', () => {
  const p = render(base, home, now)
  assert.equal(p.header, 'Busy till 15:30 · 30 min left\nNext: 16:00\nNo new messages')
  assert.deepEqual(labels(p), ['Focus'])
  assert.deepEqual(menuOf(p), ['Exit'])
  assert.match(render(base, home, at(15, 29)).header, /1 min left/)
})

test('meeting screen for free, unconnected and unavailable calendars and Telegram problems', () => {
  assert.match(render({ ...base, calendar: { status: 'free', next: null } }, home, now).header, /^Free now\nNo new/)
  assert.match(render({ ...base, calendar: { status: 'not_connected' } }, home, now).header, /Calendar not connected/)
  assert.match(render({ ...base, calendar: { status: 'unavailable' } }, home, now).header, /Calendar unavailable/)
  assert.match(render({ ...base, telegram: 'not_connected' }, home, now).header, /Telegram not connected/)
})

test('running late appears only close to an upcoming booking, and only until it is moved once', () => {
  const call = { id: 'b1', contact: 'Anna', start: at(15, 20), end: at(15, 50), moved: false }
  const booked = { ...base, bookings: [call] }
  const p = render(booked, home, now)
  assert.deepEqual(labels(p), ['Running late +10 · Anna 15:20', 'Focus'])
  assert.deepEqual(p.items[0]?.action, { type: 'late', bookingId: 'b1' })
  assert.deepEqual(labels(render(booked, home, at(15, 25))), ['Focus'])
  assert.deepEqual(labels(render({ ...base, bookings: [{ ...call, start: at(15, 40) }] }, home, now)), ['Focus'])
  assert.deepEqual(labels(render({ ...base, bookings: [{ ...call, moved: true }] }, home, now)), ['Focus'])
})

test('a message shows sender, time, text, reply options and two ways out', () => {
  const p = render(
    { ...base, inbox: [msg({ text: ' Hi!  Can we\nhave a quick call today? ' }), msg({ id: 2 })] },
    home,
    now,
  )
  assert.equal(p.header, 'Anna · 14:52 (+1 waiting)\nHi! Can we have a quick call today?')
  assert.deepEqual(labels(p), [
    'Offer 15:40 +2',
    'Reply after 15:30',
    "Can't talk now",
    'Offer times to all (2)',
    'Later · back at 15:30',
  ])
  assert.deepEqual(p.items[0]?.action, { type: 'reply', messageId: 1, option: 'offer' })
  assert.deepEqual(p.items[3]?.action, { type: 'offerAll', messageIds: [1, 2] })
  assert.deepEqual(p.items[4]?.action, { type: 'skip', messageId: 1 })
  // The way back to the meeting screen is in the long-press menu, with Exit.
  assert.deepEqual(menuOf(p), ['Menu', 'Exit'])
  assert.deepEqual(p.menu?.[0]?.action, { type: 'go', nav: { screen: 'home', pin: 'menu', count: 2 } })
  assert.ok(p.items.every((i) => i.label.length <= ITEM_MAX))
  // With no busy block there is nothing to come back after, so the message can only be dropped.
  const free = render({ ...base, calendar: { status: 'free', next: null }, inbox: [msg({ options: [] })] }, home, now)
  assert.deepEqual(labels(free), ['Skip'])
})

test('a message that cannot be answered offers no replies', () => {
  const old = render({ ...base, inbox: [msg({ answerable: false })] }, home, now)
  assert.match(old.header, /older than 24 h/)
  assert.deepEqual(labels(old), ['Later · back at 15:30'])
  const noRight = render({ ...base, telegram: 'no_reply_right', inbox: [msg()] }, home, now)
  assert.match(noRight.header, /No permission to reply/)
  assert.deepEqual(labels(noRight), ['Later · back at 15:30'])
})

test('the meeting screen stays reachable while messages wait, until something new arrives', () => {
  const s = { ...base, inbox: [msg(), msg({ id: 2 })] }
  const menu = { screen: 'home', pin: 'menu', count: 2 } as const
  const p = render(s, menu, now)
  assert.match(p.header, /\n2 messages waiting$/)
  assert.deepEqual(labels(p), ['Focus'])
  assert.deepEqual(menuOf(p), ['Open queue (2)', 'Exit'])
  assert.deepEqual(p.menu?.[0]?.action, { type: 'go', nav: { screen: 'queue' } })
  // With one message there is nothing to choose between, so the queue opens on it.
  const one = render({ ...s, inbox: [msg()] }, { screen: 'home', pin: 'menu', count: 1 }, now)
  assert.deepEqual(one.menu?.[0]?.action, { type: 'go', nav: { screen: 'home', pin: 'inbox', count: 1 } })
  const grown = { ...s, inbox: [...s.inbox, msg({ id: 3 })] }
  assert.match(render(grown, menu, now).header, /^Anna · 14:52/)
  assert.deepEqual(settle(grown, menu), home)
  assert.equal(settle(s, menu), menu)
  assert.deepEqual(restoreNav(JSON.stringify(menu)), home)
})

test('notices come before messages', () => {
  const s = {
    ...base,
    inbox: [msg()],
    notices: [{ id: 'n1', kind: 'booked' as const, contact: 'Anna', start: at(15, 40), local: false }],
  }
  const p = render(s, home, now)
  assert.equal(p.header, 'Anna picked 15:40.\nAdded to calendar.')
  assert.deepEqual(p.items[0]?.action, { type: 'ack', noticeId: 'n1' })
  const over = render(
    {
      ...base,
      notices: [
        {
          id: 'n2',
          kind: 'meeting_over',
          bookings: [{ contact: 'Bob', start: at(15, 40) }],
          promised: ['Anna'],
          focus: false,
          task: null,
          replies: 0,
          stars: 0,
        },
      ],
    },
    home,
    now,
  )
  assert.equal(over.header, 'Meeting over.\n15:40 Bob\nPromised: Anna')
  assert.deepEqual(labels(over), ['OK'])
  const local = {
    ...base,
    notices: [{ id: 'n3', kind: 'booked' as const, contact: 'Anna', start: at(15, 40), local: true }],
  }
  assert.equal(render(local, home, now).header, 'Anna picked 15:40.\nSaved in GlanceReply.')
  const failed = render({ ...base, notices: [{ id: 'n4', kind: 'focus_calendar_failed' }] }, home, now)
  assert.match(failed.header, /calendar\nwas not updated/)
})

test('manual busy: offered when not busy, ended only when it was set by hand', () => {
  const busyLabels = ['Busy 30 min', 'Busy 45 min', 'Busy 60 min', 'Focus']
  const unconnected = render({ ...base, calendar: { status: 'not_connected' } }, home, now)
  assert.deepEqual(labels(unconnected), busyLabels)
  assert.deepEqual(unconnected.items[1]?.action, { type: 'busy', minutes: 45 })
  assert.deepEqual(labels(render({ ...base, calendar: { status: 'free', next: null } }, home, now)), busyLabels)
  assert.deepEqual(labels(render({ ...base, calendar: { status: 'unavailable' } }, home, now)), ['Exit'])
  assert.equal(render({ ...base, calendar: { status: 'unavailable' } }, home, now).menu, undefined)
  const manual = render(
    { ...base, calendar: { status: 'busy', until: at(15, 30), next: null, manual: true } },
    home,
    now,
  )
  assert.equal(manual.header, 'Busy till 15:30 · 30 min left\nNo new messages')
  // Nothing else to do here. The one list item asks before the block ends, so a stray tap cannot end it.
  assert.deepEqual(labels(manual), ['Busy · Tap to end'])
  assert.deepEqual(menuOf(manual), ['End busy now', 'Exit'])
  assert.deepEqual(manual.items[0]?.action, { type: 'go', nav: { screen: 'end' } })
  assert.deepEqual(manual.menu?.[0]?.action, { type: 'free' })
})

test('starting focus: a task first when there are any, then a length that ends before the next block', () => {
  const free = {
    ...base,
    calendar: { status: 'free' as const, next: at(16) },
    tasks: [{ id: 7, title: 'Write report' }],
  }
  assert.deepEqual(render(free, home, now).items[3]?.action, { type: 'go', nav: { screen: 'focus' } })
  const pick = render(free, { screen: 'focus' }, now)
  assert.deepEqual(labels(pick), ['No task', 'Write report', 'Back'])
  assert.deepEqual(pick.items[0]?.action, { type: 'go', nav: { screen: 'focus', task: null } })
  assert.deepEqual(pick.items[1]?.action, { type: 'go', nav: { screen: 'focus', task: 7 } })
  // A long Cyrillic title fits the list's byte limit, not just its character count.
  const russian = render(
    { ...free, tasks: [{ id: 8, title: 'Подготовить презентацию для хакатона 👓 и отрепетировать' }] },
    { screen: 'focus' },
    now,
  )
  const title = labels(russian)[1] ?? ''
  assert.ok(bytes(title) <= ITEM_MAX && title.startsWith('Подготовить') && !title.includes('�'))

  const lengths = render(free, { screen: 'focus', task: 7 }, now)
  assert.equal(lengths.header, 'Focus on:\nWrite report')
  // 90 minutes would run into the block at 16:00.
  assert.deepEqual(labels(lengths), ['Focus 25 min', 'Focus 50 min', 'Task done', 'Back'])
  assert.deepEqual(lengths.items[0]?.action, { type: 'focus', minutes: 25, taskId: 7 })
  assert.deepEqual(lengths.items[2]?.action, { type: 'complete', taskId: 7 })

  const plain = render({ ...free, tasks: [] }, { screen: 'focus' }, now)
  assert.deepEqual(labels(plain), ['Focus 25 min', 'Focus 50 min', 'Back'])
  assert.deepEqual(plain.items[1]?.action, { type: 'focus', minutes: 50, taskId: null })
  assert.deepEqual(labels(render(free, { screen: 'focus', task: null }, now)), ['Focus 25 min', 'Focus 50 min', 'Back'])

  const tight = { ...free, tasks: [], calendar: { status: 'free' as const, next: at(15, 20) } }
  const none = render(tight, { screen: 'focus' }, now)
  assert.match(none.header, /No room before 15:20\./)
  assert.deepEqual(labels(none), ['Back'])
})

test('focus holds messages and notices back, shows a count, and can always be ended', () => {
  const focused = {
    ...base,
    focus: { until: at(15, 25), task: null, note: null },
    calendar: { status: 'busy' as const, until: at(15, 25), next: null, manual: true },
    inbox: [msg(), msg({ id: 2 })],
    notices: [{ id: 'n1', kind: 'late_calendar_failed' as const, contact: 'Anna' }],
  }
  const p = render(focused, home, now)
  assert.equal(p.header, 'Focus till 15:25 · 25 min left\n2 messages waiting')
  // A tap on "In focus" does not end focus by itself: it asks first, with Back as the default.
  assert.deepEqual(labels(p), ['Open queue (3)', 'In focus · Tap to end'])
  assert.deepEqual(menuOf(p), ['End focus now', 'Open queue (3)', 'Exit'])
  assert.deepEqual(p.items[0]?.action, { type: 'go', nav: { screen: 'queue' } })
  assert.deepEqual(p.items[1]?.action, { type: 'go', nav: { screen: 'end' } })
  const ask = render(focused, { screen: 'end' }, now)
  assert.equal(ask.header, 'End focus now?')
  assert.deepEqual(labels(ask), ['Back', 'End focus now'])
  assert.deepEqual(ask.items[1]?.action, { type: 'free' })
  assert.deepEqual(settle({ ...base, inbox: [], notices: [] }, { screen: 'end' }), { screen: 'home' })
  assert.deepEqual(p.menu?.[0]?.action, { type: 'free' })
  assert.match(render({ ...focused, inbox: [msg()], notices: [] }, home, now).header, /\n1 message waiting$/)
  const quiet = render({ ...focused, inbox: [], notices: [] }, home, now)
  assert.match(quiet.header, /\nNo new messages$/)
  assert.deepEqual(labels(quiet), ['In focus · Tap to end'])
  assert.deepEqual(menuOf(render({ ...focused, calendar: { status: 'unavailable' } }, home, now)).slice(0, 1), [
    'End focus now',
  ])
  const onTask = { ...focused, focus: { until: at(15, 25), task: 'Write report', note: null } }
  assert.match(render(onTask, home, now).header, /^Focus till 15:25 · 25 min left\nWrite report\n/)
  // A preview opened from the focus screen (running late) is still shown.
  assert.deepEqual(labels(render(focused, { screen: 'preview', preview }, now)), ['Send', 'Back'])
  // A focus that is already running replaces the screen that starts one.
  assert.deepEqual(labels(render(focused, { screen: 'focus' }, now)), labels(p))
  assert.deepEqual(settle(focused, { screen: 'focus' }), home)
})

test('the note of the task in focus is read page by page, and only Urgent interrupts it', () => {
  const focus = { until: at(15, 25), task: 'Deck', note: 'Open with the numbers.\n\nThen the ask.' }
  const focused = {
    ...base,
    focus,
    calendar: { status: 'busy' as const, until: at(15, 25), next: null, manual: true },
    inbox: [msg()],
  }
  assert.deepEqual(labels(render(focused, home, now)), ['Read note', 'Open queue (1)', 'In focus · Tap to end'])
  assert.deepEqual(menuOf(render(focused, home, now)), ['End focus now', 'Open queue (1)', 'Exit'])
  const first = render(focused, { screen: 'note', page: 0 }, now)
  assert.equal(first.header, 'Deck · 1/2\nOpen with the numbers.')
  assert.deepEqual(labels(first), ['More', 'Back'])
  assert.deepEqual(first.items[0]?.action, { type: 'go', nav: { screen: 'note', page: 1 } })
  const last = render(focused, { screen: 'note', page: 9 }, now)
  assert.equal(last.header, 'Deck · 2/2\nThen the ask.')
  assert.deepEqual(labels(last), ['From start', 'Back'])
  // Easy read breaks the note into short lines, as it does for messages.
  const easy = render(
    { ...focused, easyRead: true, focus: { ...focus, note: 'Open with the numbers, then make the ask.' } },
    { screen: 'note', page: 0 },
    now,
  )
  assert.equal(easy.header, 'Deck · 1/1\nOpen with the numbers,\nthen make the ask.')
  const urgent = render({ ...focused, inbox: [msg({ urgent: true })] }, { screen: 'note', page: 0 }, now)
  assert.match(urgent.header, /^URGENT · /)
  // The note goes away with the focus session, or with the task.
  assert.deepEqual(settle({ ...focused, focus: null }, { screen: 'note', page: 1 }), home)
  assert.deepEqual(settle({ ...focused, focus: { ...focus, note: null } }, { screen: 'note', page: 1 }), home)
  assert.deepEqual(settle(focused, { screen: 'note', page: 1 }), { screen: 'note', page: 1 })
})

test('the queue can be opened during focus, and closes again by itself', () => {
  const focused = {
    ...base,
    focus: { until: at(15, 25), task: null, note: null },
    calendar: { status: 'busy' as const, until: at(15, 25), next: null, manual: true },
    inbox: [msg(), msg({ id: 2 })],
  }
  const peek = { screen: 'home', pin: 'inbox', count: 2 } as const
  const open = render(focused, peek, now)
  assert.match(open.header, /^Anna · 14:52/)
  assert.deepEqual(labels(open).at(-1), 'Later · back at 15:25')
  assert.deepEqual(menuOf(open), ['Back to focus', 'Exit'])
  assert.deepEqual(open.menu?.[0]?.action, { type: 'go', nav: { screen: 'home' } })
  assert.equal(settle(focused, peek), peek)
  // Emptied, or grown by a new message: the pin is over, and that message is held back like any other.
  assert.deepEqual(settle({ ...focused, inbox: [] }, peek), home)
  const grown = { ...focused, inbox: [...focused.inbox, msg({ id: 3 })] }
  assert.match(render(grown, peek, now).header, /^Focus till/)
  assert.deepEqual(settle(grown, peek), home)
})

test('the end of focus asks about the task; promised replies stay listed until marked', () => {
  const over = {
    id: 'n2',
    kind: 'meeting_over' as const,
    bookings: [],
    promised: ['Anna'],
    focus: true,
    replies: 0,
    stars: 0,
  }
  const task = { id: 7, title: 'Write report' }
  const asked = render({ ...base, notices: [{ ...over, task }] }, home, now)
  assert.equal(asked.header, 'Focus done. Take a short break.\nTask: Write report\nPromised: Anna')
  assert.deepEqual(labels(asked), ['Task done', 'Continue later'])
  assert.deepEqual(asked.items[0]?.action, { type: 'complete', taskId: 7, noticeId: 'n2' })
  assert.deepEqual(asked.items[1]?.action, { type: 'ack', noticeId: 'n2' })
  const plain = render({ ...base, notices: [{ ...over, task: null }] }, home, now)
  assert.equal(plain.header, 'Focus done. Take a short break.\nPromised: Anna')
  assert.deepEqual(labels(plain), ['OK'])

  const owing = {
    ...base,
    followUps: [
      { id: 3, contact: 'Anna' },
      { id: 4, contact: 'Bob' },
    ],
  }
  const p = render(owing, home, now)
  assert.match(p.header, /\nPromised: Anna, Bob$/)
  assert.deepEqual(labels(p), ['Focus'])
  assert.deepEqual(menuOf(p), ['Promised (2)', 'Exit'])
  assert.deepEqual(p.menu?.[0]?.action, { type: 'go', nav: { screen: 'followups' } })
  const list = render(owing, { screen: 'followups' }, now)
  // A promise is kept from here with an offer of times; Done only marks it, for an answer sent elsewhere.
  assert.deepEqual(labels(list), ['Offer times · Anna', 'Done · Anna', 'Offer times · Bob', 'Done · Bob', 'Back'])
  assert.deepEqual(list.items[0]?.action, { type: 'offerFollowUp', id: 3 })
  assert.deepEqual(list.items[1]?.action, { type: 'replied', id: 3 })
  // Without a readable calendar there are no times to offer.
  const blind = render({ ...owing, calendar: { status: 'unavailable' } }, { screen: 'followups' }, now)
  assert.deepEqual(labels(blind), ['Done · Anna', 'Done · Bob', 'Back'])
  assert.deepEqual(settle(base, { screen: 'followups' }), home)
})

test('a summary saved before focus time, without its newer fields, still renders', () => {
  const old = { id: 'n9', kind: 'meeting_over', bookings: [], promised: [] } as unknown as Notice
  const p = render({ ...base, notices: [old] }, home, now)
  assert.equal(p.header, 'Meeting over.')
  assert.deepEqual(labels(p), ['OK'])
})

test('preview shows recipient, full text, slots and Send', () => {
  const s = { ...base, inbox: [msg()] }
  const p = render(s, { screen: 'preview', preview }, now)
  assert.equal(
    p.header,
    'To Anna:\nBusy till 15:30 (GMT+4). Free for a call at:\n[15:40] [16:20] [Tomorrow 09:00]\nTimes will be bookable by tap.',
  )
  assert.deepEqual(labels(p), ['Send', 'Back'])
  assert.deepEqual(p.items[0]?.action, { type: 'send', previewId: 'p1' })
  assert.match(render(s, { screen: 'preview', preview, updated: true }, now).header, /^Times updated/)
})

test('preview of a deleted or edited message cannot be sent', () => {
  assert.deepEqual(labels(render(base, { screen: 'preview', preview }, now)), ['Back'])
  const edited = render({ ...base, inbox: [msg({ edited: at(14, 56) })] }, { screen: 'preview', preview }, now)
  assert.match(edited.header, /edited/)
  assert.deepEqual(labels(edited), ['Back'])
  const late = {
    ...preview,
    messageId: null,
    bookingId: 'b1',
    slots: [],
    text: 'Running 10 min late. Moved our call to 15:50 (GMT+4).',
  }
  assert.deepEqual(labels(render(base, { screen: 'preview', preview: late }, now)), ['Send', 'Back'])
})

test('result screens: retry only after a certain failure', () => {
  const r = (outcome: Parameters<typeof render>[1] & { screen: 'result' }) => render(base, outcome, now)
  assert.deepEqual(labels(r({ screen: 'result', preview, outcome: { kind: 'sent' } })), ['OK'])
  const failed = r({ screen: 'result', preview, outcome: { kind: 'failed' } })
  assert.deepEqual(labels(failed), ['Retry', 'Back'])
  assert.deepEqual(failed.items[0]?.action, { type: 'send', previewId: 'p1' })
  assert.deepEqual(labels(r({ screen: 'result', preview, outcome: { kind: 'unknown' } })), ['Back'])
  assert.match(
    r({ screen: 'result', preview, outcome: { kind: 'blocked', reason: 'window_expired' } }).header,
    /older than 24 h/,
  )
  assert.match(
    r({ screen: 'result', preview: null, outcome: { kind: 'error', code: 'no_slot' } }).header,
    /No free time/,
  )
  assert.match(r({ screen: 'result', preview: null, outcome: { kind: 'error', code: 'weird' } }).header, /went wrong/)
})

test('saved screen state is restored only when it has the right shape', () => {
  assert.deepEqual(restoreNav(JSON.stringify({ screen: 'preview', preview })), {
    screen: 'preview',
    preview,
    updated: false,
  })
  const result = { screen: 'result', preview: null, outcome: { kind: 'failed' } }
  assert.deepEqual(restoreNav(JSON.stringify(result)), result)
  for (const raw of [
    '',
    '{broken',
    'null',
    JSON.stringify({ screen: 'preview', preview: { ...preview, slots: [1] } }),
    JSON.stringify({ screen: 'preview' }),
    JSON.stringify({ screen: 'result', preview: null, outcome: { kind: 'exploded' } }),
    JSON.stringify({ screen: 'settings' }),
  ])
    assert.deepEqual(restoreNav(raw), { screen: 'home' }, raw)
})

test('a practice message is marked, can only be skipped, and is answered even without Telegram', () => {
  const practice = msg({ id: 9, contact: 'Sam', practice: true })
  const p = render({ ...base, telegram: 'not_connected', inbox: [practice] }, home, now)
  assert.match(p.header, /^Practice · Sam · 14:52\n/)
  assert.deepEqual(labels(p), ['Offer 15:40 +2', 'Reply after 15:30', "Can't talk now", 'Skip'])
  assert.deepEqual(p.items[3]?.action, { type: 'skip', messageId: 9 })
  const real = render({ ...base, telegram: 'not_connected', inbox: [msg()] }, home, now)
  assert.match(real.header, /Telegram not connected/)
})

test('the summary counts replies and Stars only when there are any', () => {
  const over = {
    id: 'n1',
    kind: 'meeting_over' as const,
    bookings: [],
    promised: [],
    focus: false,
    task: null,
    replies: 3,
    stars: 10,
  }
  const p = render({ ...base, notices: [over] }, home, now)
  assert.equal(p.header, 'Meeting over.\n3 replies sent from the glasses.\n10 ★ from urgent messages.')
  assert.equal(
    render({ ...base, notices: [{ ...over, replies: 1, stars: 0 }] }, home, now).header,
    'Meeting over.\n1 reply sent from the glasses.',
  )
  assert.equal(render({ ...base, notices: [{ ...over, replies: 0, stars: 0 }] }, home, now).header, 'Meeting over.')
})

test('a preview with an Urgent button states its price', () => {
  const p = render({ ...base, inbox: [msg()] }, { screen: 'preview', preview: { ...preview, urgent: 10 } }, now)
  assert.match(p.header, /\nAdds an Urgent button: 10 ★ to get through\.$/)
  assert.doesNotMatch(render({ ...base, inbox: [msg()] }, { screen: 'preview', preview }, now).header, /Urgent/)
})

test('urgent and booked notices and urgent messages get through focus; ordinary ones stay held', () => {
  const urgentNotice = {
    id: 'u1',
    kind: 'urgent' as const,
    passId: 'pass1',
    contact: 'Anna',
    stars: 10,
    refunded: false,
  }
  const focused = {
    ...base,
    focus: { until: at(15, 25), task: null, note: null },
    calendar: { status: 'busy' as const, until: at(15, 25), next: null, manual: true },
    inbox: [msg({ id: 1, urgent: true }), msg({ id: 2, contact: 'Bob' })],
    notices: [{ id: 'n1', kind: 'booked' as const, contact: 'Bob', start: at(15, 40), local: false }, urgentNotice],
  }
  const notice = render(focused, home, now)
  assert.equal(notice.header, 'URGENT\nAnna paid 10 ★ to reach you.')
  assert.deepEqual(labels(notice), ['Keep', 'Refund'])
  assert.deepEqual(notice.items[0]?.action, { type: 'ack', noticeId: 'u1' })
  assert.deepEqual(notice.items[1]?.action, { type: 'refund', passId: 'pass1' })
  const refunded = render({ ...focused, notices: [{ ...urgentNotice, refunded: true }] }, home, now)
  assert.equal(refunded.header, '10 ★ returned to Anna.')
  assert.deepEqual(labels(refunded), ['OK'])
  // A booking gets through too, after Urgent: a contact took a time after the session.
  const booked = render({ ...focused, notices: focused.notices.slice(0, 1) }, home, now)
  assert.equal(booked.hero?.kind, 'check')
  assert.deepEqual(booked.items[0]?.action, { type: 'ack', noticeId: 'n1' })

  // An ordinary notice stays held.
  const withoutNotice = { ...focused, notices: [{ id: 'n2', kind: 'late_calendar_failed', contact: 'Bob' } as Notice] }
  const message = render(withoutNotice, home, now)
  assert.match(message.header, /^URGENT · Anna · 14:52/)
  const leave = message.menu?.[0]
  assert.equal(leave?.label, 'Back to focus')
  assert.deepEqual(leave?.action, { type: 'go', nav: { screen: 'home', pin: 'menu', count: 3 } })
  const pinned = { screen: 'home', pin: 'menu', count: 3 } as const
  assert.match(render(withoutNotice, pinned, now).header, /^Focus till/)

  const ordinary = { ...withoutNotice, inbox: [msg({ id: 2, contact: 'Bob' })] }
  assert.match(render(ordinary, home, now).header, /^Focus till/)
  assert.ok(labels(message).every((label) => label.length <= ITEM_MAX))
})

const bodyOf = (p: ReturnType<typeof render>) => p.header.split('\n').slice(1).join('\n')
const turnTo = (p: ReturnType<typeof render>, label: string) => {
  const action = p.items.find((i) => i.label === label)?.action
  assert.equal(action?.type, 'go', label)
  return action?.type === 'go' ? action.nav : home
}

test('a long message is read page by page, with the replies on every page', () => {
  const text = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ')
  const s = { ...base, inbox: [msg({ text }), msg({ id: 2, contact: 'Bob' })] }
  const replies = [
    'Offer 15:40 +2',
    'Reply after 15:30',
    "Can't talk now",
    'Offer times to all (2)',
    'Later · back at 15:30',
  ]
  const seen: string[] = []
  let nav: Parameters<typeof render>[1] = home
  let p = render(s, nav, now)
  assert.match(p.header, /^Anna · 14:52 · 1\/4 \(\+1 waiting\)\n/)
  while (labels(p).includes('More')) {
    assert.deepEqual(labels(p), ['More', ...replies])
    assert.ok(bodyOf(p).length <= LINE_CHARS * 2)
    seen.push(bodyOf(p))
    nav = turnTo(p, 'More')
    assert.equal(settle(s, nav), nav)
    p = render(s, nav, now)
  }
  seen.push(bodyOf(p))
  assert.equal(seen.join(' '), text)
  assert.match(p.header, /^Anna · 14:52 · 4\/4 /)
  assert.deepEqual(labels(p), [...replies, 'From start'])
  assert.deepEqual(turnTo(p, 'From start'), { screen: 'home', read: { id: 1, page: 0 } })
  assert.deepEqual(p.items[0]?.action, { type: 'reply', messageId: 1, option: 'offer' })

  const answered = { ...s, inbox: [msg({ id: 2, contact: 'Bob', text })] }
  assert.deepEqual(settle(answered, nav), home)
  assert.match(render(answered, nav, now).header, /^Bob · 14:52 · 1\/4\n/)
  const edited = render({ ...s, inbox: [msg({ text: 'Short now' })] }, nav, now)
  assert.equal(edited.header, 'Anna · 14:52\nShort now')
  const queue = { screen: 'home', pin: 'inbox', count: 2 } as const
  assert.deepEqual(turnTo(render(s, queue, now), 'More'), { ...queue, read: { id: 1, page: 1 } })
  assert.deepEqual(labels(render({ ...s, inbox: [msg({ text, answerable: false })] }, home, now)), [
    'More',
    'Later · back at 15:30',
  ])
})

test('very long words and the longest stored message stay within the display limits', () => {
  const url = `https://example.com/${'a'.repeat(200)}`
  const parts = wrap(`see ${url} 👍`, 80, false)
  assert.ok(parts.every((part) => part.length <= 80))
  assert.equal(parts.join('').replaceAll(' ', ''), `see${url}👍`)
  assert.deepEqual(wrap('👍'.repeat(5), 2, false), ['👍👍', '👍👍', '👍'])
  assert.deepEqual(wrap('  \n ', 80, false), [])
  for (const easyRead of [false, true]) {
    const s = { ...base, easyRead, inbox: [msg({ text: 'Tell me, please. '.repeat(241).slice(0, 4096) })] }
    const pages = Number(render(s, home, now).header.match(/1\/(\d+)/)?.[1])
    assert.ok(pages > 10)
    for (const page of [0, pages - 1, pages + 5, -3, 1.5, Number.NaN]) {
      const p = render(s, { screen: 'home', read: { id: 1, page } }, now)
      assert.ok(p.header.length <= HEADER_MAX)
      assert.ok(bodyOf(p).length > 0, String(page))
      assert.ok(p.items.every((i) => i.label.length <= ITEM_MAX))
    }
  }
  assert.equal(render({ ...base, inbox: [msg({ text: '' })] }, home, now).header, 'Anna · 14:52')
})

test('Easy read lays text out in short lines that end with a sentence or clause where they can', () => {
  const text = 'Hi! Can we have a quick call today, or tomorrow morning? I need ten minutes about the contract.'
  assert.deepEqual(wrap(text, EASY_LINE_CHARS, true), [
    'Hi! Can we have a quick',
    'call today,',
    'or tomorrow morning?',
    'I need ten minutes about',
    'the contract.',
  ])
  const easy = { ...base, easyRead: true, inbox: [msg({ text })] }
  const first = render(easy, home, now)
  assert.equal(
    first.header,
    'Anna · 14:52 · 1/2\nHi! Can we have a quick\ncall today,\nor tomorrow morning?\nI need ten minutes about',
  )
  assert.equal(labels(first)[0], 'More')
  assert.equal(bodyOf(render(easy, turnTo(first, 'More'), now)), 'the contract.')
  const off = render({ ...easy, easyRead: false }, home, now)
  assert.ok(bodyOf(off).length > EASY_LINE_CHARS && !bodyOf(off).includes('\n'))
  const lines = wrap('Supercalifragilistic words, and a few more of them here.', EASY_LINE_CHARS, true)
  assert.ok(lines.every((line) => line.length <= EASY_LINE_CHARS))
  assert.equal(lines.join(' '), 'Supercalifragilistic words, and a few more of them here.')

  const shown = render(easy, { screen: 'preview', preview }, now)
  assert.equal(
    shown.header,
    'To Anna:\nBusy till 15:30 (GMT+4).\nFree for a call at:\n[15:40] [16:20] [Tomorrow 09:00]\nTimes will be bookable by tap.',
  )
  assert.deepEqual(labels(shown), ['Send', 'Back'])
})

test('pasted text is read page by page, before pairing and offline too', () => {
  const summary =
    'Decisions:\n- Ship on Friday.\n- Anna owns the launch email.\n\nNext steps\n1. Book the room.\n2) Send notes.'
  const reading: Reading = { text: summary, page: 0, easy: false }
  const reader = { screen: 'reader' } as const
  const read = { type: 'go', nav: reader }

  const pairing = { status: 'pairing', code: '123456', bot: '@GlanceReplyBot' } as const
  assert.deepEqual(labels(render(pairing, home, now, reading)), ['Read', 'Waiting for the code...'])
  assert.deepEqual(render(pairing, home, now, reading).items[0]?.action, read)
  assert.deepEqual(labels(render({ status: 'offline' }, home, now, reading)), ['Read', 'Exit'])
  const free = { ...base, calendar: { status: 'free', next: null } as const }
  assert.deepEqual(labels(render(free, home, now, reading)).slice(-1), ['Read'])
  assert.ok(!labels(render(free, home, now)).includes('Read'))
  assert.deepEqual(render(free, reader, now), render(free, home, now))
  assert.deepEqual(restoreNav(JSON.stringify(reader)), reader)

  const pageAt = (page: number, view: Parameters<typeof render>[0] = pairing) =>
    render(view, reader, now, { ...reading, page })
  assert.equal(pageAt(0).header, '1/6\nDecisions:')
  assert.equal(pageAt(1).header, '2/6\n- Ship on Friday.')
  assert.equal(pageAt(2).header, '3/6\n- Anna owns the launch email.')
  assert.equal(pageAt(3).header, '4/6\nNext steps')
  assert.equal(pageAt(4).header, '5/6\n1. Book the room.')
  assert.equal(pageAt(5).header, '6/6\n2) Send notes.')
  assert.deepEqual(labels(pageAt(0)), ['More', 'Done · delete text', 'Back'])
  assert.deepEqual(labels(pageAt(1)), ['More', 'From start', 'Done · delete text', 'Back'])
  assert.deepEqual(labels(pageAt(5)), ['Done · delete text', 'From start', 'Back'])
  assert.deepEqual(pageAt(1).items[0]?.action, { type: 'read', page: 2 })
  assert.deepEqual(pageAt(1).items[1]?.action, { type: 'read', page: 0 })
  assert.deepEqual(pageAt(1).items[2]?.action, { type: 'readDone' })
  assert.deepEqual(pageAt(1).items[3]?.action, { type: 'back' })
  assert.equal(pageAt(99).header, pageAt(5).header)
  assert.equal(pageAt(-1).header, pageAt(0).header)

  const point = `- ${'Call the client about the new contract today. '.repeat(6)}`
  const long = render(pairing, reader, now, { text: point, page: 0, easy: true })
  assert.match(long.header, /^1\/3\n- Call the client about\nthe new contract today\.\nCall the client about\n/)
  assert.ok(
    long.header
      .split('\n')
      .slice(1)
      .every((line) => line.length <= EASY_LINE_CHARS),
  )

  const waiting = { ...base, inbox: [msg(), msg({ id: 2 })] }
  assert.equal(pageAt(0, waiting).header, '1/6\nDecisions:\n2 messages waiting')
  const booked: Notice = { id: 'n1', kind: 'booked', contact: 'Bob', start: at(15, 40), local: false }
  assert.match(pageAt(0, { ...waiting, notices: [booked] }).header, /^Bob picked 15:40/)
  assert.match(pageAt(0, { ...waiting, inbox: [msg({ urgent: true })] }).header, /^URGENT · Anna/)
  const held: Notice = { id: 'n2', kind: 'late_calendar_failed', contact: 'Bob' }
  const focused = { ...waiting, focus: { until: at(15, 25), task: null, note: null }, notices: [held] }
  assert.equal(pageAt(0, focused).header, '1/6\nDecisions:\n2 messages waiting')
})

test('pasted text is restored from storage only in a usable shape', () => {
  assert.equal(restoreReading('', '3', '1'), null)
  assert.equal(restoreReading('  \n ', '0', ''), null)
  assert.deepEqual(restoreReading(' Notes ', '2', '1'), { text: 'Notes', page: 2, easy: true })
  assert.deepEqual(restoreReading('Notes', 'broken', 'yes'), { text: 'Notes', page: 0, easy: false })
  assert.equal(restoreReading('x'.repeat(READING_MAX + 500), '', '')?.text.length, READING_MAX)
  const reading = { text: 'One.\n\nTwo.', page: 0, easy: false }
  const reader = { screen: 'reader' } as const
  assert.equal(render({ status: 'offline' }, reader, now, reading).header, '1/2\nOne.')
  assert.equal(render({ status: 'offline' }, reader, now, { ...reading, easy: true }).header, '1/2\nOne.')
  assert.equal(render({ status: 'offline' }, reader, now, { ...reading, text: 'Three.' }).header, '1/1\nThree.')
})

const day = [
  { start: at(14, 30), end: at(15, 30) },
  { start: at(17), end: at(18) },
]

test('every screen has a status bar, a hint for the ring and Exit in the menu, all within limits', () => {
  assert.equal(render(base, home, now).status, 'Busy · 15:00')
  // On a message the number waiting is said nowhere else, so the status bar has it.
  const waiting = { ...base, inbox: [msg(), msg({ id: 2 })] }
  assert.equal(render(waiting, home, now).status, 'Busy · 2 waiting · 15:00')
  const focused = { ...base, focus: { until: at(15, 25), task: null, note: null } }
  assert.equal(render(focused, home, now).status, 'Focus · 15:00')
  // The home screen and the queue give the number in their text: the bar does not say it twice.
  const held = render({ ...focused, inbox: waiting.inbox }, home, now)
  assert.match(held.header, /2 messages waiting/)
  assert.equal(held.status, 'Focus · 15:00')
  assert.equal(render({ ...focused, inbox: waiting.inbox }, { screen: 'queue' }, now).status, 'Focus · 15:00')
  // A notice held back by focus is not in that text, so the bar keeps the whole number.
  const booked = { id: 'n1', kind: 'booked' as const, contact: 'Anna', start: at(15, 40), local: false }
  assert.equal(
    render({ ...focused, inbox: waiting.inbox, notices: [booked] }, home, now).status,
    'Focus · 3 waiting · 15:00',
  )
  assert.equal(render({ ...base, calendar: { status: 'free', next: null } }, home, now).status, 'Free · 15:00')
  // The app name stands in where there is no state to name.
  assert.equal(render({ ...base, calendar: { status: 'not_connected' } }, home, now).status, 'GlanceReply · 15:00')
  assert.equal(render({ status: 'offline' }, home, now).status, 'GlanceReply')
  assert.equal(render(base, home, now).footer, 'Scroll · Tap · Hold: menu')
  // Pairing can be left through the menu. Exit is not in the list, where a stray tap closed the app before
  // the code was entered.
  const pairing = render({ status: 'pairing', code: '123456', bot: '@GlanceReplyBot' }, home, now)
  assert.deepEqual(labels(pairing), ['Waiting for the code...'])
  assert.deepEqual(menuOf(pairing), ['Exit'])
  assert.equal(pairing.footer, 'Scroll · Tap · Hold: menu')
  const long = { ...base, followUps: [{ id: 1, contact: 'Александра Константинопольская' }] }
  const menu = render({ ...long, followUps: Array.from({ length: 120 }, (_, id) => ({ id, contact: 'A' })) }, home, now)
  assert.ok((menu.menu ?? []).every((item) => bytes(item.label) <= MENU_MAX))
  assert.ok((render(long, home, now).menu ?? []).length <= 10)
})

test('strings written for the glasses use only glyphs the G2 font draws', () => {
  const allowed = (text: string) => Array.from(text).every((ch) => /[\p{L}\p{N}\s]/u.test(ch) || GLYPHS.includes(ch))
  const strings: string[] = []
  const walk = (value: unknown): void => {
    if (typeof value === 'string') strings.push(value)
    else if (typeof value === 'function') strings.push(String(value(7, 7)))
    else if (value && typeof value === 'object') Object.values(value).forEach(walk)
  }
  walk(TEXT)
  for (const text of strings) assert.ok(allowed(text), text)
  const urgent = { id: 'u1', kind: 'urgent' as const, passId: 'p', contact: 'Anna', stars: 10, refunded: false }
  for (const p of [render(base, home, now), render({ ...base, notices: [urgent] }, home, now)])
    for (const text of [p.status, p.footer, p.header, ...labels(p), ...menuOf(p)])
      assert.ok(allowed(text ?? ''), text ?? '')
})

test('focus and busy blocks show a ring with the minutes left, the total and the waiting count', () => {
  const focused = {
    ...base,
    focus: { until: at(15, 25), task: 'Deck', note: null, start: at(14, 35) },
    inbox: [msg(), msg({ id: 2 })],
  }
  assert.deepEqual(render(focused, home, now).hero, { kind: 'ring', left: 25, total: 50, waiting: 2 })
  assert.equal(render(focused, home, now).strip, undefined)
  const meeting = {
    ...base,
    calendar: { status: 'busy' as const, until: at(15, 30), next: null, manual: false, since: at(14, 30) },
  }
  assert.deepEqual(render(meeting, home, now).hero, { kind: 'ring', left: 30, total: 60, waiting: 0 })
  // An older backend sends no start: the ring is drawn full.
  assert.deepEqual(render(base, home, now).hero, { kind: 'ring', left: 30, total: 30, waiting: 0 })
  assert.equal(render({ ...base, calendar: { status: 'free', next: null } }, home, now).hero, undefined)
})

test('a free meeting screen shows the day strip: busy spans, calls booked here, now and hour ticks', () => {
  const free = {
    ...base,
    calendar: { status: 'free' as const, next: at(17), day },
    bookings: [{ id: 'b1', contact: 'Anna', start: at(16), end: at(16, 30), moved: false }],
  }
  const strip = render(free, home, now).strip
  assert.equal(strip?.from, at(14))
  assert.equal(strip?.to, at(23))
  assert.equal(strip?.now, now)
  assert.deepEqual(strip?.busy, day)
  assert.deepEqual(strip?.mine, [{ start: at(16), end: at(16, 30) }])
  assert.deepEqual(strip?.offers, [])
  assert.deepEqual(
    strip?.ticks.map((t) => t.label),
    ['14', '16', '18', '20', '22'],
  )
  assert.equal(strip?.ticks[0]?.at, at(14))
  // Without spans (no calendar, an older backend) or with an unreadable calendar, there is no strip.
  assert.equal(render({ ...base, calendar: { status: 'free', next: null } }, home, now).strip, undefined)
  assert.equal(render({ ...base, calendar: { status: 'unavailable' } }, home, now).strip, undefined)
  // Malformed spans from the network are dropped, and their number is bounded.
  const broken = [
    null,
    { start: 'x', end: 1 },
    { start: at(18), end: at(17) },
    { start: at(18), end: at(18) },
    ...day,
    ...Array.from({ length: 200 }, () => day[0]),
  ] as unknown as typeof day
  const kept = render({ ...free, calendar: { ...free.calendar, day: broken } }, home, now).strip?.busy ?? []
  assert.equal(kept.length, 48)
  assert.deepEqual(kept.slice(0, 2), day)
  assert.equal(
    render({ ...free, calendar: { ...free.calendar, day: 'x' as unknown as typeof day } }, home, now).strip,
    undefined,
  )
  // Ticks follow local hours in a zone with a half-hour offset.
  const india = render({ ...free, timeZone: 'Asia/Kolkata' }, home, now).strip
  assert.ok(india?.ticks.every((t) => Number(t.label) % 2 === 0))
  assert.equal((india?.ticks[0]?.at ?? 0) % (30 * 60_000), 0)
})

test("a preview outlines today's offered slots on the strip, and keeps all its text", () => {
  const s = { ...base, calendar: { ...base.calendar, day }, inbox: [msg()] }
  const p = render(s, { screen: 'preview', preview }, now)
  // Each outline is as long as the call the backend will book, whatever the call length setting is.
  assert.deepEqual(p.strip?.offers, [
    { start: at(15, 40), end: at(16, 25) },
    { start: at(16, 20), end: at(17, 5) },
  ])
  assert.equal(p.footer, 'Times checked against your calendar')
  assert.equal(p.header, 'To Anna:\nBusy till 15:30 (GMT+4). Free for a call at:\n[15:40] [16:20] [Tomorrow 09:00]')
  assert.deepEqual(labels(p), ['Send', 'Back'])
  // Text too long for the space left by the strip: the preview keeps its full height.
  const long = { ...preview, text: 'A long reply. '.repeat(12) }
  const tall = render(s, { screen: 'preview', preview: long }, now)
  assert.equal(tall.strip, undefined)
  assert.match(tall.header, /Times will be bookable by tap\.$/)
  assert.equal(render(s, { screen: 'preview', preview: { ...preview, slots: [] } }, now).strip, undefined)
  // An older backend sends no intervals: the strip is drawn without outlines.
  const { offers: _offers, ...old } = preview
  assert.deepEqual(render(s, { screen: 'preview', preview: old }, now).strip?.offers, [])
})

test('offered times stay on the home strip until a contact takes one, and the text names them', () => {
  const free = { ...base, calendar: { status: 'free' as const, next: at(17), day } }
  const offers = [
    { start: at(15, 40), end: at(16, 10) },
    { start: at(16, 20), end: at(16, 50) },
  ]
  const open = render({ ...free, offers }, home, now)
  assert.deepEqual(open.strip?.offers, offers)
  // The picture repeats the text: the times are named, in the line "No new messages" would take.
  assert.equal(open.header, 'Free now\nNext: 17:00\nOffered: 15:40, 16:20')
  // With a message waiting, both lines are shown.
  assert.match(
    render({ ...free, offers, inbox: [msg()] }, { screen: 'home', pin: 'menu', count: 1 }, now).header,
    /1 message waiting\nOffered: 15:40, 16:20$/,
  )
  // The contact took 15:40: the backend drops the reply's offers and sends the booking, drawn as a solid bar.
  const taken = render({ ...free, bookings: [{ id: 'b1', contact: 'Anna', ...offers[0] }] as Booking[] }, home, now)
  assert.deepEqual(taken.strip?.offers, [])
  assert.deepEqual(taken.strip?.mine, [offers[0]])
  assert.equal(taken.header, 'Free now\nNext: 17:00\nNo new messages')
  // A time that has begun, one beyond the strip and a malformed one are not drawn or named.
  const stale = [{ start: at(14, 50), end: at(15, 20) }, { start: at(23, 30), end: at(24) }, { start: 'x' }, null]
  const none = render({ ...free, offers: stale as unknown as typeof offers }, home, now)
  assert.deepEqual(none.strip?.offers, [])
  assert.doesNotMatch(none.header, /Offered/)
  // During focus the ring takes the place of the strip, and the home screen stays as short as it was.
  const focused = { ...free, offers, focus: { until: at(15, 25), task: null, note: null } }
  assert.doesNotMatch(render(focused, home, now).header, /Offered/)
})

test('booked, urgent and pairing screens carry their picture and keep the same words', () => {
  const booked = { id: 'n1', kind: 'booked' as const, contact: 'Anna', start: at(15, 40), local: true }
  const p = render({ ...base, notices: [booked] }, home, now)
  assert.deepEqual(p.hero, { kind: 'check', time: '15:40', contact: 'Anna', local: true })
  assert.equal(p.header, 'Anna picked 15:40.\nSaved in GlanceReply.')
  const urgent = { id: 'u1', kind: 'urgent' as const, passId: 'p', contact: 'Anna', stars: 10, refunded: false }
  assert.deepEqual(render({ ...base, notices: [urgent] }, home, now).hero, {
    kind: 'big',
    text: '★10',
    caption: 'Anna',
  })
  const pairing = render({ status: 'pairing', code: '123456', bot: '@GlanceReplyBot' }, home, now)
  assert.deepEqual(pairing.hero, { kind: 'big', text: '123456', caption: 'Pairing code' })
  assert.match(pairing.header, /Code: 123456/)
})

test('the queue lists waiting messages with a mark and an age, and opens the one picked', () => {
  const s = {
    ...base,
    focus: { until: at(15, 25), task: null, note: null },
    inbox: [
      msg({ id: 5, contact: 'Sam', urgent: true }),
      msg({ options: [] }),
      msg({ id: 2, contact: 'Max', received: at(13, 40) }),
    ],
  }
  const queue = render(s, { screen: 'queue' }, now)
  assert.deepEqual(labels(queue), ['Offer times to all (2)', '★ Sam · 8m', 'Anna · 8m', '? Max · 1h', 'Back'])
  assert.deepEqual(queue.items[0]?.action, { type: 'offerAll', messageIds: [5, 2] })
  const open = turnTo(queue, '? Max · 1h')
  assert.deepEqual({ ...open }, { screen: 'home', pin: 'inbox', count: 3, open: 2 })
  assert.match(render(s, open, now).header, /^Max · 13:40/)
  // Answered or gone: back to the first waiting message; an empty queue closes.
  const answered = { ...s, inbox: s.inbox.filter((m) => m.id !== 2) }
  assert.deepEqual(settle(answered, open), { screen: 'home', pin: 'inbox', count: 3 })
  assert.deepEqual(settle({ ...s, inbox: [] }, { screen: 'queue' }), home)
  assert.equal(settle(s, open), open)
})

test('one offer goes to every waiting contact who can be offered times, with one Send', () => {
  const s = {
    ...base,
    inbox: [
      msg(),
      msg({ id: 2, contact: 'Bob' }),
      msg({ id: 3, contact: 'Max', options: [] }),
      msg({ id: 4, practice: true }),
    ],
  }
  const preview = (id: string, messageId: number, contact: string): Preview => ({
    id,
    contact,
    text: 'Busy till 15:30. Free for a call at:',
    created: now,
    messageId,
    bookingId: null,
    slots: ['15:40', '16:00'],
    urgent: null,
  })
  const batch: Nav = { screen: 'batch', previews: [preview('p1', 1, 'Anna'), preview('p2', 2, 'Bob')] }
  const p = render(s, batch, now)
  assert.equal(
    p.header,
    'To Anna, Bob:\nBusy till 15:30. Free for a call at:\n[15:40] [16:00]\nTimes will be bookable by tap.',
  )
  assert.deepEqual(labels(p), ['Send to 2', 'Back'])
  assert.deepEqual(p.items[0]?.action, { type: 'sendAll', previewIds: ['p1', 'p2'] })
  // A contact answered meanwhile drops out; when none is left there is nothing to send.
  assert.deepEqual(labels(render({ ...s, inbox: [msg()] }, batch, now)), ['Send to 1', 'Back'])
  assert.deepEqual(labels(render({ ...s, inbox: [] }, batch, now)), ['Back'])
  // A single offerable contact, or Telegram off, offers no batch.
  assert.ok(!labels(render({ ...s, inbox: [msg()] }, home, now)).some((l) => l.startsWith('Offer times to all')))
  assert.ok(!labels(render({ ...s, telegram: 'not_connected' }, home, now)).some((l) => l.startsWith('Offer times')))
  const result = (sent: number, unknown: number): Nav => ({
    screen: 'result',
    preview: null,
    outcome: { kind: 'batch', sent, unknown, total: 3 },
  })
  assert.equal(render(s, result(3, 0), now).header, 'Sent to all 3')
  assert.equal(render(s, result(1, 1), now).header, `Sent to 1 of 3.\n${TEXT.unknown}`)
  // Past three names the rest are counted.
  const many = ['Anna', 'Bob', 'Max', 'Sam', 'Eve'].map((name, i) => preview(`p${i}`, i + 1, name))
  const crowd = { ...s, inbox: many.map((p) => msg({ id: p.messageId ?? 0, contact: p.contact })) }
  assert.match(render(crowd, { screen: 'batch', previews: many }, now).header, /^To Anna, Bob, Max \+2:/)
  // A preview with other times is not sent under this text.
  const odd = { ...preview('p9', 2, 'Bob'), slots: ['17:00'] }
  const mixed = render(s, { screen: 'batch', previews: [preview('p1', 1, 'Anna'), odd] }, now)
  assert.deepEqual(mixed.items[0]?.action, { type: 'sendAll', previewIds: ['p1'] })
})

test('the end of a session shows what it produced as tiles, leaving zeros out', () => {
  const over = {
    id: 'n1',
    kind: 'meeting_over' as const,
    bookings: [{ contact: 'Anna', start: at(15, 40) }],
    promised: [],
    focus: true,
    task: null,
    replies: 2,
    stars: 0,
    minutes: 50,
  }
  assert.deepEqual(render({ ...base, notices: [over] }, home, now).hero, {
    kind: 'tiles',
    items: [
      { big: '50', small: 'min focus' },
      { big: '2', small: 'replies' },
      { big: '1', small: 'booked' },
    ],
  })
  const empty = { ...over, bookings: [], replies: 0, minutes: undefined }
  assert.equal(render({ ...base, notices: [empty] }, home, now).hero, undefined)
})
