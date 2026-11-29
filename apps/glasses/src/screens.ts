import type {
  BlockReason,
  BusyMinutes,
  FocusMinutes,
  InboxMessage,
  Notice,
  OptionId,
  Preview,
  ReadyState,
  Span,
} from '@glancereply/contract'
import { TEXT } from './i18n.ts'

export const LINE_CHARS = 40
// In UTF-8 bytes, not characters: the list takes at most 63 bytes per item, and a Cyrillic letter is two.
export const ITEM_MAX = 63
export const HEADER_MAX = 1000
export const EASY_LINE_CHARS = 24
const EASY_LINES = 4
const TEXT_LINES = 2
export const READING_MAX = 20_000

export type Action =
  | { type: 'reply'; messageId: number; option: OptionId }
  | { type: 'skip'; messageId: number }
  | { type: 'send'; previewId: string }
  | { type: 'offerAll'; messageIds: number[] }
  | { type: 'sendAll'; previewIds: string[] }
  | { type: 'late'; bookingId: string }
  | { type: 'ack'; noticeId: string }
  | { type: 'refund'; passId: string }
  | { type: 'busy'; minutes: BusyMinutes }
  | { type: 'focus'; minutes: FocusMinutes; taskId: number | null }
  | { type: 'free' }
  | { type: 'complete'; taskId: number; noticeId?: string }
  | { type: 'replied'; id: number }
  | { type: 'offerFollowUp'; id: number }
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
  // Offering times to several contacts at once: how many got the reply, and how many may have.
  | { kind: 'batch'; sent: number; unknown: number; total: number }

// On the home screen a pin overrides what is shown by default: 'menu' keeps the meeting screen while messages
// wait, 'inbox' opens the queue during focus. A pin holds while the number of waiting items stays within
// `count`, so that a new arrival, or an emptied queue, brings the default back.
export type Nav =
  // `open` is a message the wearer picked from the queue; without it the queue shows its first message.
  | { screen: 'home'; pin?: 'menu' | 'inbox'; count?: number; read?: { id: number; page: number }; open?: number }
  | { screen: 'queue' }
  | { screen: 'reader' }
  // Reading the note of the task in focus. The text comes with the state, so only the page is kept here.
  | { screen: 'note'; page: number }
  // Choosing a focus session. `task` is undefined until a task, or null for no task, is picked.
  | { screen: 'focus'; task?: number | null }
  | { screen: 'followups' }
  // Asking before a focus session or a manual busy block ends.
  | { screen: 'end' }
  | { screen: 'preview'; preview: Preview; updated?: boolean }
  // One offer for several waiting contacts: the same text and times, sent to each with one Send.
  | { screen: 'batch'; previews: Preview[]; updated?: boolean }
  | { screen: 'result'; preview: Preview | null; outcome: Outcome }

export type View =
  | { status: 'loading' }
  | { status: 'offline' }
  | { status: 'pairing'; code: string; bot: string }
  | ReadyState

export type Reading = { text: string; page: number; easy: boolean }

export type Item = { label: string; action: Action }

// Pictures on the lens. They are plain data here; the driver paints them. Every picture repeats what the
// text already says, so a screen stays complete when pictures are off or fail.
export type Art =
  | { kind: 'ring'; left: number; total: number; waiting: number }
  | { kind: 'check'; time: string; contact: string; local: boolean }
  | { kind: 'big'; text: string; caption: string }
  // What a busy block or focus session produced, up to four numbers.
  | { kind: 'tiles'; items: { big: string; small: string }[] }
export type Strip = {
  kind: 'strip'
  from: number
  to: number
  now: number
  busy: Span[]
  // Calls booked through GlanceReply, drawn brighter than other busy time.
  mine: Span[]
  // Offered times that fall inside the strip, drawn as outlines: free time a contact may still take.
  offers: Span[]
  ticks: { at: number; label: string }[]
}

// What a screen returns before `render` adds the frame. `waitingInBody` says the body already gives the number
// waiting, so the status bar does not repeat it.
type Shown = Page & { waitingInBody?: boolean }

// `header` is the body text. `status` and `footer` frame it; `menu` opens on a long press.
export type Page = {
  header: string
  items: Item[]
  status?: string
  footer?: string
  menu?: Item[]
  hero?: Art
  strip?: Strip
}

// Characters outside letters and digits that the G2 font draws, checked in the Even Hub simulator 0.9.5.
// Anything else (⭐, ✓, ▸, emoji) is drawn as nothing, so strings written for the glasses use only these.
export const GLYPHS = ' !"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~·•…→←↑↓★☆●○◆◇■□▶◀▲▼█▒▁▄▇│─┃━┌┐└┘╭╮♥☎ⓘ½¾∞≈±×÷«»‹›※–—'
export const MENU_MAX = 32
const MIN = 60_000
const HOUR = 60 * MIN
// More spans than this cannot be told apart on a 576 px strip of nine hours.
const SPANS_MAX = 48
// Offered times named in one line of text.
const OFFERED_MAX = 4

const OUTCOMES = ['sent', 'failed', 'unknown', 'blocked', 'error']
const BUSY_MINUTES: BusyMinutes[] = [30, 45, 60]
// A short sprint, a long one and a deep-work block. No length is proven best, so the wearer picks.
export const FOCUS_MINUTES: FocusMinutes[] = [25, 50, 90]
// The ring scrolls one item at a time, so lists stay short.
const LIST_MAX = 6
// The backend takes at most this many messages in one batch (BATCH_MAX in service.ts).
const OFFER_ALL_MAX = 20
// Contacts named on the batch screen; the rest are counted, so the offer itself stays on the lens.
const NAMES_MAX = 3
// "Running late" is offered only this close to a call, and only once per call: earlier it is noise on the home screen.
const LATE_WINDOW = 30 * MIN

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

const page = (lines: (string | null | false | undefined)[], items: Item[], extra: Partial<Shown> = {}): Shown => ({
  ...Object.fromEntries(Object.entries(extra).filter(([, value]) => value !== undefined)),
  header: lines
    .filter((line): line is string => typeof line === 'string' && line.length > 0)
    .join('\n')
    .slice(0, HEADER_MAX),
  items: items.map((item) => ({ ...item, label: clip(item.label) })),
})

const utf8 = new TextEncoder()
export const bytes = (text: string) => utf8.encode(text).length

// Cuts by code point, so that an emoji or a surrogate pair is never split in half. Every code point is at least
// one byte, so only the first ITEM_MAX can fit: a long message label is never re-encoded once per character.
function clip(label: string, max = ITEM_MAX): string {
  const chars = Array.from(label).slice(0, max)
  while (bytes(chars.join('')) > max) chars.pop()
  return chars.join('')
}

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

// The strip covers an hour back and eight ahead, as the backend sends it. Hour labels come from the wearer's
// time zone, so a zone with a half-hour offset still puts its ticks on local hours.
// The state comes over the network: keep only well-formed spans, and a bounded number of them.
const spans = (list: unknown): Span[] =>
  (Array.isArray(list) ? (list as Span[]) : [])
    .filter((span) => Number.isFinite(span?.start) && Number.isFinite(span?.end) && span.end > span.start)
    .slice(0, SPANS_MAX)
    .map(({ start, end }) => ({ start, end }))

function dayStrip(state: ReadyState, now: number, offers: unknown): Strip | undefined {
  const cal = state.calendar
  const day = cal.status === 'busy' || cal.status === 'free' ? cal.day : undefined
  if (!Array.isArray(day)) return undefined
  const busy = spans(day)
  const minute = Math.floor(now / MIN) * MIN
  const from = minute - HOUR
  const to = from + 9 * HOUR
  const localMinute = Number(hm(from, state.timeZone).slice(3))
  const ticks: Strip['ticks'] = []
  for (let at = from + ((60 - localMinute) % 60) * MIN; at < to; at += HOUR) {
    const label = hm(at, state.timeZone).slice(0, 2)
    if (Number(label) % 2 === 0) ticks.push({ at, label })
  }
  const mine = spans(state.bookings)
  // A time that has begun can no longer be taken. Whole minutes, so the picture changes once a minute and not
  // on every poll.
  const open = spans(offers).filter((span) => span.start > minute && span.start < to)
  return { kind: 'strip', from, to, now: minute, busy, mine, offers: open, ticks }
}

function ring(state: ReadyState, now: number): Art | undefined {
  const cal = state.calendar
  const span =
    state.focus !== null
      ? { start: state.focus.start, end: state.focus.until }
      : cal.status === 'busy'
        ? { start: cal.since, end: cal.until }
        : null
  if (!span) return undefined
  const left = Math.max(1, Math.ceil((span.end - now) / MIN))
  const total = span.start === undefined ? left : Math.max(left, Math.round((span.end - span.start) / MIN))
  return { kind: 'ring', left, total, waiting: state.notices.length + state.inbox.length }
}

function homeScreen(state: ReadyState, now: number, readItem: Item[]): Page {
  const upcoming = state.bookings.find((b) => b.start > now && b.start - now <= LATE_WINDOW && !b.moved)
  const lateItem: Item[] = upcoming
    ? [
        {
          label: TEXT.late(upcoming.contact, hm(upcoming.start, state.timeZone)),
          action: { type: 'late', bookingId: upcoming.id },
        },
      ]
    : []
  const cal = state.calendar
  const end: Item = { label: state.focus !== null ? TEXT.endFocus : TEXT.endBusy, action: { type: 'free' } }
  // The list holds what the wearer came to do; ending a block is offered in the long-press menu, where it is
  // never chosen by a stray tap. Focus can always be ended, whatever the calendar state.
  const primary: Item[] =
    state.focus !== null
      ? state.focus.note
        ? [go(TEXT.readNote, { screen: 'note', page: 0 })]
        : []
      : (cal.status === 'busy' && cal.manual) || cal.status === 'unavailable'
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
  const ending = inBlock(state) ? [end] : []
  // Messages wait here during focus, or when the wearer left the queue for this screen. The count stays
  // visible: in studies, batching messages lowered stress, and hiding them fully did not.
  const waiting = state.notices.length + state.inbox.length
  const queueNav: Nav = state.inbox.length > 1 ? { screen: 'queue' } : { screen: 'home', pin: 'inbox', count: waiting }
  const queueItem = waiting ? [go(TEXT.openQueue(waiting), queueNav)] : []
  const followItem = state.followUps.length ? [go(TEXT.followUps(state.followUps.length), { screen: 'followups' })] : []
  const menu = [...ending, ...queueItem, ...followItem]
  // A block can always be ended from the list, not only from the long-press menu. The item asks first, so a
  // stray tap does not end focus.
  const idle = go(state.focus !== null ? TEXT.inFocus : TEXT.inBusy, { screen: 'end' })
  // During focus the queue is also a list item: hidden only in the long-press menu, the one visible tap led to
  // ending focus, and wearers ended it just to answer.
  const focusQueue = state.focus !== null ? queueItem : []
  const list = [...lateItem, ...primary, ...focusQueue, ...readItem, ...(ending.length ? [idle] : [])]
  const telegramLine = state.telegram === 'connected' ? null : TEXT.telegram[state.telegram]
  const hero = ring(state, now)
  // Times the wearer offered and nobody took yet stay on the strip as outlines; a booked one becomes a solid bar.
  const strip = hero ? undefined : dayStrip(state, now, state.offers)
  const offered = strip?.offers.length
    ? TEXT.offered(
        strip.offers
          .slice(0, OFFERED_MAX)
          .map((span) => hm(span.start, state.timeZone))
          .join(', '),
      )
    : null
  return page(
    [
      ...calendarLines(state, now),
      telegramLine,
      // "No new messages" gives its line to the offered times: the body has three lines above the strip.
      state.inbox.length ? TEXT.held(state.inbox.length) : offered ? null : TEXT.noMessages,
      offered,
      state.followUps.length ? TEXT.promised(state.followUps.map((f) => f.contact).join(', ')) : null,
    ],
    list.length ? list : menu.length ? [menu[0] as Item] : [],
    // A notice held back by focus is not in the body's count, so the status bar keeps the number then.
    { menu, waitingInBody: !state.notices.length, ...(hero ? { hero } : { strip }) },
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

// With ten people writing at once, choosing times for each one is too much. Every contact who can be offered
// times gets the same ones; an offer does not hold its times, so two contacts cannot book the same one.
function offerAllItem(state: ReadyState): Item[] {
  if (state.telegram !== 'connected') return []
  const ids = state.inbox
    .filter((m) => m.answerable && !m.practice && m.options.some((o) => o.id === 'offer'))
    .slice(0, OFFER_ALL_MAX)
    .map((m) => m.id)
  return ids.length > 1 ? [{ label: TEXT.offerAll(ids.length), action: { type: 'offerAll', messageIds: ids } }] : []
}

const age = (since: number, now: number) => TEXT.age(Math.floor((now - since) / MIN))

// The waiting messages at a glance: ★ paid to get through, ? asks for a time GlanceReply can offer. The mark
// comes from the reply options the backend already chose, not from reading the text with a model.
function queueScreen(state: ReadyState, now: number): Page {
  const waiting = state.notices.length + state.inbox.length
  return page(
    [TEXT.held(state.inbox.length)],
    [
      ...offerAllItem(state),
      ...state.inbox.map(
        (m): Item =>
          go(
            `${m.urgent ? '★ ' : m.options.some((o) => o.id === 'offer') ? '? ' : ''}${m.contact} · ${age(m.received, now)}`,
            { screen: 'home', pin: 'inbox', count: waiting, open: m.id },
          ),
      ),
      back,
    ],
    { waitingInBody: !state.notices.length },
  )
}

// Each promise can be kept from here with an offer of times, or marked done once answered elsewhere.
function followUpScreen(state: ReadyState): Page {
  const canOffer = state.calendar.status === 'busy' || state.calendar.status === 'free'
  return page(
    [canOffer ? TEXT.followUpHint : TEXT.followUpHintDone],
    [
      ...state.followUps.slice(0, LIST_MAX).flatMap((f): Item[] => {
        const done: Item = { label: TEXT.replied(f.contact), action: { type: 'replied', id: f.id } }
        const offer: Item = { label: TEXT.offerTo(f.contact), action: { type: 'offerFollowUp', id: f.id } }
        return canOffer ? [offer, done] : [done]
      }),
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
  // Offered on a message that can itself be offered times, so the item never reaches past what is on screen.
  const all = !blocked && !message.practice && message.options.some((o) => o.id === 'offer') ? offerAllItem(state) : []
  return page([head, body, blocked], [...more, ...replies, ...all, later, ...restart], { menu: [leave] })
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
  if (notice.kind === 'booked') {
    const time = hm(notice.start, state.timeZone)
    return page([(notice.local ? TEXT.bookedLocal : TEXT.booked)(notice.contact, time)], [ack(TEXT.ok)], {
      hero: { kind: 'check', time, contact: notice.contact, local: notice.local },
    })
  }
  if (notice.kind === 'late_calendar_failed') return page([TEXT.lateFailed(notice.contact)], [ack(TEXT.ok)])
  if (notice.kind === 'focus_calendar_failed') return page([TEXT.focusCalendarFailed], [ack(TEXT.ok)])
  if (notice.kind === 'urgent')
    return notice.refunded
      ? page([TEXT.urgentRefunded(notice.contact, notice.stars)], [ack(TEXT.ok)])
      : page(
          [TEXT.urgentPaid(notice.contact, notice.stars)],
          [ack(TEXT.keep), { label: TEXT.refund, action: { type: 'refund', passId: notice.passId } }],
          { hero: { kind: 'big', text: `★${notice.stars}`, caption: notice.contact } },
        )
  const task = notice.task
  const tiles = [
    notice.minutes ? { big: String(notice.minutes), small: TEXT.tileMinutes } : null,
    notice.replies > 0 ? { big: String(notice.replies), small: TEXT.tileReplies } : null,
    notice.bookings.length ? { big: String(notice.bookings.length), small: TEXT.tileBooked } : null,
    notice.stars > 0 ? { big: `★${notice.stars}`, small: TEXT.tileStars } : null,
  ].filter((tile) => tile !== null)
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
    { hero: tiles.length ? { kind: 'tiles', items: tiles } : undefined },
  )
}

const easyText = (text: string) =>
  text
    .split('\n')
    .flatMap((line) => wrap(line, EASY_LINE_CHARS, true))
    .join('\n')

// Lines a text takes on the lens when `chars` fit on one line. The driver uses it for narrower containers.
export const lineCount = (text: string, chars = LINE_CHARS) =>
  text.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / chars)), 0)

// Text lines that still fit above the day strip.
const STRIP_LINES = 4

function previewScreen(state: ReadyState, nav: Extract<Nav, { screen: 'preview' }>, now: number): Page {
  const preview = nav.preview
  if (preview.messageId !== null) {
    const message = state.inbox.find((m) => m.id === preview.messageId)
    if (!message) return page([TEXT.gone], [back])
    if (message.edited !== null && message.edited >= preview.created) return page([TEXT.editedMsg], [back])
  }
  const strip = preview.slots.length ? dayStrip(state, now, preview.offers) : undefined
  // The strip takes room from the text, and the preview must show all of what will be sent; with longer
  // text the preview keeps its full height and goes without the strip.
  const text = [
    nav.updated ? TEXT.updated : null,
    TEXT.to(preview.contact),
    state.easyRead ? easyText(preview.text) : preview.text,
    preview.slots.map((slot) => `[${slot}]`).join(' '),
    preview.urgent ? TEXT.urgentOffer(preview.urgent) : null,
  ]
  const items: Item[] = [{ label: TEXT.send, action: { type: 'send', previewId: preview.id } }, back]
  const withStrip = strip && lineCount(text.filter((line) => line !== null).join('\n')) <= STRIP_LINES
  // With the strip, its footer says what the "bookable" line says.
  if (withStrip) return page(text, items, { strip, footer: TEXT.checked })
  const bookable = preview.slots.length ? TEXT.bookable : null
  return page([...text.slice(0, 4), bookable, text[4]], items)
}

function batchScreen(state: ReadyState, nav: Extract<Nav, { screen: 'batch' }>): Page {
  // A contact whose message was answered, deleted or edited meanwhile drops out; the backend checks it again.
  const waiting = nav.previews.filter((p) => {
    const message = state.inbox.find((m) => m.id === p.messageId)
    return message !== undefined && (message.edited === null || message.edited < p.created)
  })
  const first = waiting[0]
  if (!first) return page([TEXT.gone], [back])
  // The screen shows one text, so only previews with exactly that text and those times are sent.
  const live = waiting.filter((p) => p.text === first.text && p.slots.join() === first.slots.join())
  const urgent = live.find((p) => p.urgent !== null)?.urgent
  return page(
    [
      nav.updated ? TEXT.updated : null,
      TEXT.toAll(
        live
          .slice(0, NAMES_MAX)
          .map((p) => p.contact)
          .join(', '),
        live.length - NAMES_MAX,
      ),
      state.easyRead ? easyText(first.text) : first.text,
      first.slots.map((slot) => `[${slot}]`).join(' '),
      TEXT.bookable,
      urgent ? TEXT.urgentOffer(urgent) : null,
    ],
    [{ label: TEXT.sendAll(live.length), action: { type: 'sendAll', previewIds: live.map((p) => p.id) } }, back],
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
    case 'batch':
      return page(
        [
          outcome.sent === outcome.total ? TEXT.sentAll(outcome.total) : TEXT.sentSome(outcome.sent, outcome.total),
          outcome.unknown ? TEXT.unknown : null,
        ],
        [{ label: TEXT.ok, action: { type: 'back' } }],
      )
  }
}

// The notices that pass the focus hold. Urgent first, because someone paid for it. Then a booking: with the
// auto-reply on, contacts book times after the session while it runs, and the wearer needs to know.
const throughFocus = (view: ReadyState) =>
  view.notices.find((n) => n.kind === 'urgent') ?? view.notices.find((n) => n.kind === 'booked')

// A focus session or a manual busy block: the blocks the wearer can end.
const inBlock = (state: ReadyState) =>
  state.focus !== null || (state.calendar.status === 'busy' && state.calendar.manual)

// Drops navigation that the new view has made stale. Without this a pin would come back to life with the
// next message, and show it in the middle of a focus session.
export function settle(view: View, nav: Nav): Nav {
  if (view.status !== 'ready') return nav
  const waiting = view.notices.length + view.inbox.length
  const stale =
    (nav.screen === 'home' && nav.pin !== undefined && (waiting === 0 || waiting > (nav.count ?? 0))) ||
    (nav.screen === 'focus' && view.focus !== null) ||
    (nav.screen === 'note' && !view.focus?.note) ||
    (nav.screen === 'followups' && !view.followUps.length) ||
    (nav.screen === 'queue' && !view.inbox.length) ||
    (nav.screen === 'end' && !inBlock(view))
  if (stale) return { screen: 'home' }
  if (nav.screen === 'home' && nav.open !== undefined && !view.inbox.some((m) => m.id === nav.open)) {
    const { open: _open, read: _read, ...rest } = nav
    return rest
  }
  if (nav.screen === 'home' && nav.read && (nav.open ?? view.inbox[0]?.id) !== nav.read.id) {
    const { read: _read, ...rest } = nav
    return rest
  }
  return nav
}

// The state word, the number waiting and the clock. The app name shows only where there is no state to name:
// on every other screen it would take a quarter of the line to say what the wearer already knows.
function statusLine(view: View, nav: Nav, now: number, reading: Reading | null, count: boolean): string {
  if (view.status !== 'ready') return TEXT.app
  const cal = view.calendar
  const word =
    (nav.screen === 'reader' && reading) || (nav.screen === 'note' && view.focus?.note)
      ? TEXT.state.reading
      : view.focus !== null
        ? TEXT.state.focus
        : cal.status === 'busy'
          ? TEXT.state.busy
          : cal.status === 'free'
            ? TEXT.state.free
            : null
  const waiting = view.notices.length + view.inbox.length
  return [word ?? TEXT.app, count && waiting ? TEXT.waitingShort(waiting) : null, hm(now, view.timeZone)]
    .filter((part) => part !== null)
    .join(' · ')
}

// Every screen gets the same frame: a status bar, a hint for the ring, and Exit in the long-press menu.
export function render(view: View, nav: Nav, now: number, reading: Reading | null = null): Page {
  const shown = screen(view, nav, now, reading)
  const exit: Item = { label: TEXT.exit, action: { type: 'exit' } }
  const items = shown.items.length ? shown.items : [exit]
  // While pairing, Exit is only here: in the list a stray tap closed the app before the code was entered.
  const hasExit = items.some((item) => item.action.type === 'exit')
  const menu = [...(shown.menu ?? []), ...(hasExit ? [] : [exit])].map((item) => ({
    ...item,
    label: clip(item.label, MENU_MAX),
  }))
  const { menu: _menu, waitingInBody, ...rest } = shown
  return {
    ...rest,
    items,
    status: statusLine(view, nav, now, reading, !waitingInBody),
    footer: shown.footer ?? (menu.length ? TEXT.hintMenu : TEXT.hint),
    ...(menu.length ? { menu } : {}),
  }
}

function screen(view: View, nav: Nav, now: number, reading: Reading | null): Shown {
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
    // No Exit in the list while pairing: it was the only item and closed the app before the code was entered.
    // The list keeps one inert item, because it is the container that captures ring events; Exit is in the menu.
    const last = view.status === 'pairing' ? go(TEXT.waitingPair, { screen: 'home' }) : exit
    const hero: Art | undefined =
      view.status === 'pairing' ? { kind: 'big', text: view.code, caption: TEXT.pairingCode } : undefined
    return page([text], [...readItem, last], { hero })
  }
  // A task note is read like pasted text: ordinary messages wait, a notice or a paid Urgent gets through.
  const noteOpen = nav.screen === 'note' && !!view.focus?.note
  if ((nav.screen === 'reader' && reading) || noteOpen) {
    const notice = view.focus === null ? view.notices[0] : throughFocus(view)
    if (notice) return noticeScreen(view, notice)
    const urgent = view.inbox.find((m) => m.urgent)
    if (urgent) return messageScreen(view, urgent, nav)
    if (nav.screen === 'note') return noteScreen(view, nav.page)
    if (reading) return readerScreen(reading, view.inbox.length)
  }
  if (nav.screen === 'preview') return previewScreen(view, nav, now)
  if (nav.screen === 'batch') return batchScreen(view, nav)
  if (nav.screen === 'result') return resultScreen(nav)
  if (nav.screen === 'focus' && view.focus === null) return focusScreen(view, nav, now)
  if (nav.screen === 'followups' && view.followUps.length) return followUpScreen(view)
  // Back comes first, so a second tap by mistake keeps the block.
  if (nav.screen === 'end' && inBlock(view))
    return page(
      [view.focus !== null ? TEXT.endFocusAsk : TEXT.endBusyAsk],
      [back, { label: view.focus !== null ? TEXT.endFocus : TEXT.endBusy, action: { type: 'free' } }],
    )
  if (nav.screen === 'queue' && view.inbox.length) return queueScreen(view, now)
  const waiting = view.notices.length + view.inbox.length
  const pin = nav.screen === 'home' && waiting > 0 && waiting <= (nav.count ?? 0) ? nav.pin : undefined
  // Focus holds notices and messages back. They arrive as one batch when it ends: an interruption costs
  // far more than the time it takes to read it. The wearer can still open the queue, or leave it.
  if (pin ? pin === 'inbox' : view.focus === null) {
    const notice = view.notices[0]
    if (notice) return noticeScreen(view, notice)
    const picked =
      nav.screen === 'home' && nav.open !== undefined ? view.inbox.find((m) => m.id === nav.open) : undefined
    const message = picked ?? view.inbox[0]
    if (message) return messageScreen(view, message, nav)
  } else if (!pin) {
    // Someone paid to get through, or a contact booked a call: only these pass the focus hold.
    const notice = throughFocus(view)
    if (notice) return noticeScreen(view, notice)
    const message = view.inbox.find((m) => m.urgent)
    if (message) return messageScreen(view, message, nav)
  }
  return homeScreen(view, now, readItem)
}
