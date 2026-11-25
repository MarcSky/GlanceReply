import type {
  BlockReason,
  BusyMinutes,
  FocusMinutes,
  InboxMessage,
  Notice,
  OptionId,
  Preview,
  ReadyState,
} from '@glancereply/contract'
import { TEXT } from './i18n.ts'

export const LINE_CHARS = 40
export const ITEM_MAX = 64
export const HEADER_MAX = 1000
export const EASY_LINE_CHARS = 24
const EASY_LINES = 4
const TEXT_LINES = 2
export const READING_MAX = 20_000

export type Action =
  | { type: 'reply'; messageId: number; option: OptionId }
  | { type: 'skip'; messageId: number }
  | { type: 'send'; previewId: string }
  | { type: 'late'; bookingId: string }
  | { type: 'ack'; noticeId: string }
  | { type: 'refund'; passId: string }
  | { type: 'busy'; minutes: BusyMinutes }
  | { type: 'focus'; minutes: FocusMinutes; taskId: number | null }
  | { type: 'free' }
  | { type: 'complete'; taskId: number; noticeId?: string }
  | { type: 'replied'; id: number }
  | { type: 'read'; page: number }
  | { type: 'readDone' }
  | { type: 'go'; nav: Nav }
  | { type: 'back' }
  | { type: 'exit' }

export type Outcome =
  | { kind: 'sent' }
  | { kind: 'failed' }
  | { kind: 'unknown' }
  | { kind: 'blocked'; reason: BlockReason }
  | { kind: 'error'; code: string }

// On the home screen a pin overrides what is shown by default: 'menu' keeps the meeting screen while messages
// wait, 'inbox' opens the queue during focus. A pin holds while the number of waiting items stays within
// `count`, so that a new arrival, or an emptied queue, brings the default back.
export type Nav =
  | { screen: 'home'; pin?: 'menu' | 'inbox'; count?: number; read?: { id: number; page: number } }
  | { screen: 'reader' }
  // Reading the note of the task in focus. The text comes with the state, so only the page is kept here.
  | { screen: 'note'; page: number }
  // Choosing a focus session. `task` is undefined until a task, or null for no task, is picked.
  | { screen: 'focus'; task?: number | null }
  | { screen: 'followups' }
  | { screen: 'preview'; preview: Preview; updated?: boolean }
  | { screen: 'result'; preview: Preview | null; outcome: Outcome }

export type View =
  | { status: 'loading' }
  | { status: 'offline' }
  | { status: 'pairing'; code: string; bot: string }
  | ReadyState

export type Reading = { text: string; page: number; easy: boolean }

export type Item = { label: string; action: Action }
export type Page = { header: string; items: Item[] }

const OUTCOMES = ['sent', 'failed', 'unknown', 'blocked', 'error']
const BUSY_MINUTES: BusyMinutes[] = [30, 45, 60]
// A short sprint, a long one and a deep-work block. No length is proven best, so the wearer picks.
const FOCUS_MINUTES: FocusMinutes[] = [25, 50, 90]
// The ring scrolls one item at a time, so lists stay short.
const LIST_MAX = 6

function isPreview(v: unknown): v is Preview {
  if (!v || typeof v !== 'object') return false
  const candidate = v as Record<string, unknown>
  return (
    typeof candidate.id === 'string' &&
    typeof candidate.contact === 'string' &&
    typeof candidate.text === 'string' &&
    typeof candidate.created === 'number' &&
    (candidate.messageId === null || typeof candidate.messageId === 'number') &&
    (candidate.bookingId === null || typeof candidate.bookingId === 'string') &&
    Array.isArray(candidate.slots) &&
    candidate.slots.every((slot) => typeof slot === 'string')
  )
}

export function restoreNav(raw: string): Nav {
  const home: Nav = { screen: 'home' }
  try {
    const saved = JSON.parse(raw) as Record<string, unknown> | null
    if (saved?.screen === 'preview' && isPreview(saved.preview))
      return { screen: 'preview', preview: saved.preview, updated: saved.updated === true }
    const outcome = saved?.outcome as Outcome | undefined
    if (
      saved?.screen === 'result' &&
      (saved.preview === null || isPreview(saved.preview)) &&
      OUTCOMES.includes(outcome?.kind ?? '')
    )
      return { screen: 'result', preview: saved.preview, outcome: outcome as Outcome }
    if (saved?.screen === 'reader') return { screen: 'reader' }
    return home
  } catch {
    return home
  }
}

const clocks = new Map<string, Intl.DateTimeFormat>()

export function hm(t: number, tz: string): string {
  let format = clocks.get(tz)
  if (!format) {
    format = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz })
    clocks.set(tz, format)
  }
  return format.format(t)
}

export function wrap(text: string, width: number, clauses: boolean): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(/\s+/)) {
    if (!word) continue
    const parts = word.length > width ? (word.match(new RegExp(`.{1,${width}}`, 'gu')) ?? [word]) : [word]
    for (const part of parts) {
      if (line && line.length + 1 + part.length > width) {
        lines.push(line)
        line = ''
      }
      line = line ? `${line} ${part}` : part
    }
    if (clauses && line.length * 3 >= width && /[.!?,;:]$/.test(line)) {
      lines.push(line)
      line = ''
    }
  }
  if (line) lines.push(line)
  return lines
}

function paginate(text: string, easy: boolean): string[] {
  if (!easy) return wrap(text, LINE_CHARS * TEXT_LINES, false)
  const lines = wrap(text, EASY_LINE_CHARS, true)
  const pages: string[] = []
  for (let i = 0; i < lines.length; i += EASY_LINES) pages.push(lines.slice(i, i + EASY_LINES).join('\n'))
  return pages
}

const BLOCK_START = /\n\s*\n|\n(?=\s*(?:[-•*–]|\d{1,3}[.)])\s)/

let cachedPages: { text: string; easy: boolean; pages: string[] } | null = null

function readingPages({ text, easy }: Reading): string[] {
  if (cachedPages?.text !== text || cachedPages.easy !== easy)
    cachedPages = { text, easy, pages: text.split(BLOCK_START).flatMap((block) => paginate(block, easy)) }
  return cachedPages.pages
}

export function restoreReading(text: string, page: string, easy: string): Reading | null {
  const kept = text.slice(0, READING_MAX).trim()
  return kept ? { text: kept, page: Number.parseInt(page, 10) || 0, easy: easy === '1' } : null
}

const clampPage = (page: number, pages: number) => Math.min(Math.max(Math.trunc(page) || 0, 0), Math.max(pages - 1, 0))

const page = (lines: (string | null | false | undefined)[], items: Item[]): Page => ({
  header: lines
    .filter((line): line is string => typeof line === 'string' && line.length > 0)
    .join('\n')
    .slice(0, HEADER_MAX),
  items: items.map((item) => ({ ...item, label: item.label.slice(0, ITEM_MAX) })),
})

const go = (label: string, nav: Nav): Item => ({ label, action: { type: 'go', nav } })
const back: Item = { label: TEXT.back, action: { type: 'back' } }

function calendarLines(state: ReadyState, now: number): (string | null)[] {
  const cal = state.calendar
  const next = cal.status === 'busy' || cal.status === 'free' ? cal.next : null
  const left = (until: number) => Math.max(1, Math.ceil((until - now) / 60_000))
  const first =
    state.focus !== null
      ? TEXT.focusTill(hm(state.focus.until, state.timeZone), left(state.focus.until))
      : cal.status === 'busy'
        ? TEXT.busyTill(hm(cal.until, state.timeZone), left(cal.until))
        : cal.status === 'free'
          ? TEXT.freeNow
          : cal.status === 'not_connected'
            ? TEXT.calNotConnected
            : TEXT.calUnavailable
  return [first, state.focus?.task ?? null, next ? TEXT.next(hm(next, state.timeZone)) : null]
}

function homeScreen(state: ReadyState, now: number, readItem: Item[]): Page {
  const upcoming = state.bookings.find((b) => b.start > now)
  const lateItem: Item[] = upcoming
    ? [
        {
          label: TEXT.late(upcoming.contact, hm(upcoming.start, state.timeZone)),
          action: { type: 'late', bookingId: upcoming.id },
        },
      ]
    : []
  const cal = state.calendar
  const busyItems: Item[] =
    state.focus !== null
      ? [
          // First in the list, where the ring starts: reading the note is the common action, ending focus is not.
          ...(state.focus.note ? [go(TEXT.readNote, { screen: 'note', page: 0 })] : []),
          // Offered whatever the calendar state is, so that focus can always be left.
          { label: TEXT.endFocus, action: { type: 'free' } },
        ]
      : cal.status === 'busy' && cal.manual
        ? [{ label: TEXT.endBusy, action: { type: 'free' } }]
        : cal.status === 'unavailable'
          ? []
          : [
              ...(cal.status === 'busy'
                ? []
                : BUSY_MINUTES.map(
                    (minutes): Item => ({ label: TEXT.busyFor(minutes), action: { type: 'busy', minutes } }),
                  )),
              // Also offered during a calendar meeting, to hold messages back for a part of it.
              go(TEXT.focus, { screen: 'focus' }),
            ]
  // Messages wait here during focus, or when the wearer left the queue for this screen. The count stays
  // visible: in studies, batching messages lowered stress, and hiding them fully did not.
  const waiting = state.notices.length + state.inbox.length
  const queueItem = waiting ? [go(TEXT.openQueue(waiting), { screen: 'home', pin: 'inbox', count: waiting })] : []
  const followItem = state.followUps.length ? [go(TEXT.followUps(state.followUps.length), { screen: 'followups' })] : []
  const telegramLine = state.telegram === 'connected' ? null : TEXT.telegram[state.telegram]
  return page(
    [
      ...calendarLines(state, now),
      telegramLine,
      state.inbox.length ? TEXT.held(state.inbox.length) : TEXT.noMessages,
      state.followUps.length ? TEXT.promised(state.followUps.map((f) => f.contact).join(', ')) : null,
    ],
    [
      ...lateItem,
      ...busyItems,
      ...queueItem,
      ...followItem,
      ...readItem,
      { label: TEXT.exit, action: { type: 'exit' } },
    ],
  )
}

// Picking a focus session: first a task, when there are any, then a length that ends before the next commitment.
function focusScreen(state: ReadyState, nav: Extract<Nav, { screen: 'focus' }>, now: number): Page {
  const tasks = state.tasks.slice(0, LIST_MAX)
  if (nav.task === undefined && tasks.length)
    return page(
      [TEXT.pickTask],
      [
        go(TEXT.noTask, { screen: 'focus', task: null }),
        ...tasks.map((task) => go(task.title, { screen: 'focus', task: task.id })),
        back,
      ],
    )
  const task = state.tasks.find((t) => t.id === nav.task) ?? null
  const cal = state.calendar
  const next = cal.status === 'busy' || cal.status === 'free' ? cal.next : null
  const fits = FOCUS_MINUTES.filter((minutes) => next === null || now + minutes * 60_000 <= next)
  return page(
    [
      task ? TEXT.focusOn(task.title) : TEXT.focusHint,
      next !== null && !fits.length ? TEXT.noRoom(hm(next, state.timeZone)) : null,
    ],
    [
      ...fits.map(
        (minutes): Item => ({
          label: TEXT.focusFor(minutes),
          action: { type: 'focus', minutes, taskId: task?.id ?? null },
        }),
      ),
      ...(task ? [{ label: TEXT.taskDone, action: { type: 'complete', taskId: task.id } } satisfies Item] : []),
      back,
    ],
  )
}

function followUpScreen(state: ReadyState): Page {
  return page(
    [TEXT.followUpHint],
    [
      ...state.followUps
        .slice(0, LIST_MAX)
        .map((f): Item => ({ label: TEXT.replied(f.contact), action: { type: 'replied', id: f.id } })),
      back,
    ],
  )
}

function messageScreen(state: ReadyState, message: InboxMessage, nav: Nav): Page {
  const waiting = state.inbox.length - 1
  const mark = message.practice ? `${TEXT.practice} · ` : message.urgent ? `${TEXT.urgent} · ` : ''
  const pages = paginate(message.text, state.easyRead)
  const home: Nav = nav.screen === 'home' ? nav : { screen: 'home' }
  const index = clampPage(home.read?.id === message.id ? home.read.page : 0, pages.length)
  const turn = (label: string, to: number) => go(label, { ...home, read: { id: message.id, page: to } })
  const more = index < pages.length - 1 ? [turn(TEXT.nextPage, index + 1)] : []
  const restart = index > 0 && !more.length ? [turn(TEXT.firstPage, 0)] : []
  const position = pages.length > 1 ? ` · ${TEXT.pageOf(index + 1, pages.length)}` : ''
  const sender = `${mark}${message.contact} · ${hm(message.received, state.timeZone)}${position}`
  const head = waiting > 0 ? `${sender} ${TEXT.more(waiting)}` : sender
  const body = pages[index]
  const cal = state.calendar
  // The backend applies the same rule: during a busy block the message comes back when the block ends.
  const later: Item = {
    label: cal.status === 'busy' && !message.practice ? TEXT.laterAt(hm(cal.until, state.timeZone)) : TEXT.skip,
    action: { type: 'skip', messageId: message.id },
  }
  // A way out of the queue, so that waiting messages never lock the wearer out of the meeting screen.
  // An urgent message is shown during focus unless pinned away, so leaving it pins the focus screen.
  const pinned: Nav = { screen: 'home', pin: 'menu', count: state.notices.length + state.inbox.length }
  const leave =
    state.focus !== null ? go(TEXT.backToFocus, message.urgent ? pinned : { screen: 'home' }) : go(TEXT.menu, pinned)
  const blocked = !message.answerable
    ? TEXT.tooOld
    : state.telegram !== 'connected' && !message.practice
      ? TEXT.telegram[state.telegram]
      : null
  const replies = blocked
    ? []
    : message.options.map(
        (option): Item => ({
          label: option.label,
          action: { type: 'reply', messageId: message.id, option: option.id },
        }),
      )
  return page([head, body, blocked], [...more, ...replies, later, leave, ...restart])
}

function readerScreen(reading: Reading, waiting: number): Page {
  const pages = readingPages(reading)
  const index = clampPage(reading.page, pages.length)
  const done: Item = { label: TEXT.readDone, action: { type: 'readDone' } }
  const restart: Item[] = index > 0 ? [{ label: TEXT.firstPage, action: { type: 'read', page: 0 } }] : []
  return page(
    [TEXT.pageOf(index + 1, Math.max(pages.length, 1)), pages[index], waiting ? TEXT.held(waiting) : null],
    index < pages.length - 1
      ? [{ label: TEXT.nextPage, action: { type: 'read', page: index + 1 } }, ...restart, done, back]
      : [done, ...restart, back],
  )
}

function noteScreen(state: ReadyState, index: number): Page {
  const pages = readingPages({ text: state.focus?.note ?? '', page: 0, easy: state.easyRead })
  const at = clampPage(index, pages.length)
  const turn = (label: string, to: number) => go(label, { screen: 'note', page: to })
  return page(
    [`${state.focus?.task ?? TEXT.focus} · ${TEXT.pageOf(at + 1, Math.max(pages.length, 1))}`, pages[at]],
    [
      ...(at < pages.length - 1 ? [turn(TEXT.nextPage, at + 1)] : []),
      ...(at > 0 ? [turn(TEXT.firstPage, 0)] : []),
      back,
    ],
  )
}

function noticeScreen(state: ReadyState, notice: Notice): Page {
  const ack = (label: string): Item => ({ label, action: { type: 'ack', noticeId: notice.id } })
  if (notice.kind === 'booked')
    return page(
      [(notice.local ? TEXT.bookedLocal : TEXT.booked)(notice.contact, hm(notice.start, state.timeZone))],
      [ack(TEXT.ok)],
    )
  if (notice.kind === 'late_calendar_failed') return page([TEXT.lateFailed(notice.contact)], [ack(TEXT.ok)])
  if (notice.kind === 'focus_calendar_failed') return page([TEXT.focusCalendarFailed], [ack(TEXT.ok)])
  if (notice.kind === 'urgent')
    return notice.refunded
      ? page([TEXT.urgentRefunded(notice.contact, notice.stars)], [ack(TEXT.ok)])
      : page(
          [TEXT.urgentPaid(notice.contact, notice.stars)],
          [ack(TEXT.keep), { label: TEXT.refund, action: { type: 'refund', passId: notice.passId } }],
        )
  const task = notice.task
  return page(
    [
      notice.focus ? TEXT.focusOver : TEXT.meetingOver,
      task ? TEXT.taskLine(task.title) : null,
      ...notice.bookings.map((b) => `${hm(b.start, state.timeZone)} ${b.contact}`),
      notice.promised.length ? TEXT.promised(notice.promised.join(', ')) : null,
      notice.replies > 0 ? TEXT.repliesSent(notice.replies) : null,
      notice.stars > 0 ? TEXT.starsReceived(notice.stars) : null,
    ],
    // The end of the timer does not finish the task; the wearer says whether it is done.
    task
      ? [
          { label: TEXT.taskDone, action: { type: 'complete', taskId: task.id, noticeId: notice.id } },
          ack(TEXT.continueLater),
        ]
      : [ack(TEXT.ok)],
  )
}

function previewScreen(state: ReadyState, nav: Extract<Nav, { screen: 'preview' }>): Page {
  const preview = nav.preview
  if (preview.messageId !== null) {
    const message = state.inbox.find((m) => m.id === preview.messageId)
    if (!message) return page([TEXT.gone], [back])
    if (message.edited !== null && message.edited >= preview.created) return page([TEXT.editedMsg], [back])
  }
  return page(
    [
      nav.updated ? TEXT.updated : null,
      TEXT.to(preview.contact),
      state.easyRead
        ? preview.text
            .split('\n')
            .flatMap((line) => wrap(line, EASY_LINE_CHARS, true))
            .join('\n')
        : preview.text,
      preview.slots.map((slot) => `[${slot}]`).join(' '),
      preview.slots.length ? TEXT.bookable : null,
      preview.urgent ? TEXT.urgentOffer(preview.urgent) : null,
    ],
    [{ label: TEXT.send, action: { type: 'send', previewId: preview.id } }, back],
  )
}

function resultScreen(nav: Extract<Nav, { screen: 'result' }>): Page {
  const outcome = nav.outcome
  switch (outcome.kind) {
    case 'sent':
      return page([TEXT.sent], [{ label: TEXT.ok, action: { type: 'back' } }])
    case 'failed':
      return page(
        [TEXT.notSent],
        nav.preview ? [{ label: TEXT.retry, action: { type: 'send', previewId: nav.preview.id } }, back] : [back],
      )
    case 'unknown':
      return page([TEXT.unknown], [back])
    case 'blocked':
      return page([TEXT.blocked[outcome.reason]], [back])
    case 'error':
      return page([TEXT.errors[outcome.code] ?? TEXT.error], [back])
  }
}

// Drops navigation that the new view has made stale. Without this a pin would come back to life with the
// next message, and show it in the middle of a focus session.
export function settle(view: View, nav: Nav): Nav {
  if (view.status !== 'ready') return nav
  const waiting = view.notices.length + view.inbox.length
  const stale =
    (nav.screen === 'home' && nav.pin !== undefined && (waiting === 0 || waiting > (nav.count ?? 0))) ||
    (nav.screen === 'focus' && view.focus !== null) ||
    (nav.screen === 'note' && !view.focus?.note) ||
    (nav.screen === 'followups' && !view.followUps.length)
  if (stale) return { screen: 'home' }
  if (nav.screen === 'home' && nav.read && view.inbox[0]?.id !== nav.read.id) {
    const { read: _read, ...rest } = nav
    return rest
  }
  return nav
}

export function render(view: View, nav: Nav, now: number, reading: Reading | null = null): Page {
  const exit: Item = { label: TEXT.exit, action: { type: 'exit' } }
  const readItem = reading ? [go(TEXT.read, { screen: 'reader' })] : []
  if (view.status !== 'ready') {
    if (nav.screen === 'reader' && reading) return readerScreen(reading, 0)
    const text =
      view.status === 'loading'
        ? TEXT.loading
        : view.status === 'offline'
          ? TEXT.offline
          : TEXT.pair(view.code, view.bot)
    return page([text], [...readItem, exit])
  }
  // A task note is read like pasted text: ordinary messages wait, a notice or a paid Urgent gets through.
  const noteOpen = nav.screen === 'note' && !!view.focus?.note
  if ((nav.screen === 'reader' && reading) || noteOpen) {
    const notice = view.focus === null ? view.notices[0] : view.notices.find((n) => n.kind === 'urgent')
    if (notice) return noticeScreen(view, notice)
    const urgent = view.inbox.find((m) => m.urgent)
    if (urgent) return messageScreen(view, urgent, nav)
    if (nav.screen === 'note') return noteScreen(view, nav.page)
    if (reading) return readerScreen(reading, view.inbox.length)
  }
  if (nav.screen === 'preview') return previewScreen(view, nav)
  if (nav.screen === 'result') return resultScreen(nav)
  if (nav.screen === 'focus' && view.focus === null) return focusScreen(view, nav, now)
  if (nav.screen === 'followups' && view.followUps.length) return followUpScreen(view)
  const waiting = view.notices.length + view.inbox.length
  const pin = nav.screen === 'home' && waiting > 0 && waiting <= (nav.count ?? 0) ? nav.pin : undefined
  // Focus holds notices and messages back. They arrive as one batch when it ends: an interruption costs
  // far more than the time it takes to read it. The wearer can still open the queue, or leave it.
  if (pin ? pin === 'inbox' : view.focus === null) {
    const notice = view.notices[0]
    if (notice) return noticeScreen(view, notice)
    const message = view.inbox[0]
    if (message) return messageScreen(view, message, nav)
  } else if (!pin) {
    // Someone paid to get through: only they pass the focus hold.
    const notice = view.notices.find((n) => n.kind === 'urgent')
    if (notice) return noticeScreen(view, notice)
    const message = view.inbox.find((m) => m.urgent)
    if (message) return messageScreen(view, message, nav)
  }
  return homeScreen(view, now, readItem)
}
