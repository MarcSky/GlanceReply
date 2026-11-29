import type {
  BlockReason,
  CalendarEntry,
  ErrorCode,
  Focus,
  FocusDay,
  FollowUp,
  Me,
  Notice,
  OptionId,
  PairStart,
  PlannedTask,
  Preview,
  ReadyState,
  SendResult,
  Settings,
  SetupStep,
  Span,
  State,
  Task,
  TelegramStatus,
} from '@glancereply/contract'
import { hash, newCode, newId, newToken, seal, unseal, verifyInitData } from './crypto.ts'
import type { Db } from './db.ts'
import type { Calendar, CalendarInfo } from './google.ts'
import { dayPhrase, isCallRequest, lateText, options, type ReplyCtx, replyText, slotLabel, TEXT } from './replies.ts'
import { blockAt, computeSlots, type Interval, lateSlot, merge, nextBusy, slotValid, subtract } from './slots.ts'
import type {
  Button,
  CallbackQuery,
  Connection,
  Deletion,
  Payment,
  PreCheckout,
  Telegram,
  TgMessage,
  Update,
} from './telegram.ts'
import { isTimeZone, localDate, MIN, startOfDay } from './time.ts'

export class HttpError extends Error {
  status: number
  code: ErrorCode
  constructor(status: number, code: ErrorCode) {
    super(code)
    this.status = status
    this.code = code
  }
}

export type Log = (event: string, data?: Record<string, string | number | boolean | null>) => void

export type Deps = {
  db: Db
  telegram: Telegram
  calendar: Calendar
  now: () => number
  key: Buffer
  botToken: string
  appUrl: string
  // The picture sent with the /start greeting; without it the greeting is text only.
  welcomePhoto?: string
  log: Log
  cacheMs?: number
}

export const DEFAULT_SETTINGS: Settings = {
  timeZone: 'UTC',
  dayStart: '09:00',
  dayEnd: '19:00',
  callMinutes: 30,
  bufferMinutes: 10,
  tzSuffix: true,
  calendars: [],
  workDays: [0, 1, 2, 3, 4, 5, 6],
  breakStart: '',
  breakEnd: '',
  focusEvent: false,
  focusAutoReply: false,
  urgentPrice: 0,
  easyRead: false,
}

const DAY = 86_400_000
const HOUR = 60 * MIN
// More outlines than this cannot be told apart on the day strip.
const OFFERS_MAX = 12
const PAIR_TTL = 10 * MIN
const LOCK_TTL = 15 * MIN
const MAX_FAILS = 5
const RECHECK_AFTER = 2 * MIN
const BUSY_MINUTES: unknown[] = [30, 45, 60]
const FOCUS_MINUTES: unknown[] = [25, 50, 90]
const LOCAL_EVENT = 'local'
// A booking the wearer already ran late on. Used with the bookings table aliased as `b`.
const MOVED = "EXISTS(SELECT 1 FROM replies r WHERE r.booking_id = b.id AND r.option = 'late' AND r.state = 'sent')"
// Waiting contacts offered times with one tap. Bounds the work of one request.
const BATCH_MAX = 20
const SYNC_AHEAD = 30 * DAY
const PREVIEW_ID = /^[\w-]{1,40}$/
const TASKS_MAX = 50
// A task title is shown as one list item on the glasses.
const TITLE_MAX = 60
// A task note is sent to the glasses with every state while its focus session runs, so it stays short.
const NOTE_MAX = 2000
const CALENDAR_DAY = /^\d{4}-\d{2}-\d{2}$/
// True for a real date only: 2026-02-31 parses in some engines, but does not survive the round trip.
const isCalendarDay = (v: unknown): v is string => {
  if (typeof v !== 'string' || !CALENDAR_DAY.test(v)) return false
  const t = Date.parse(v)
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v
}
// SQLite sorts NULL first, so `day IS NULL` puts the tasks for any day after the dated ones.
const TASK_ORDER = 'ORDER BY day IS NULL, day, id'
const FOLLOWUP_TTL = 7 * DAY
const FOLLOWUPS_MAX = 20
const OPTION_IDS: OptionId[] = ['offer', 'after', 'busy', 'now', 'not_today', 'later_reply']
const SETTING_KEYS = Object.keys(DEFAULT_SETTINGS)
const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/
const URGENT_PRICES: unknown[] = [0, 5, 10, 25]
// A pass paid after its busy block ended still buys a short window of attention.
const URGENT_GRACE = 30 * MIN
// Practice messages have no business connection, so they can never reach Telegram.
const PRACTICE = ''

type UserRow = {
  id: number
  settings: string
  google: string | null
  block_start: number | null
  block_end: number | null
  fails: number
  locked_until: number
  practiced: number
  onboarded: number
  urgent_hint: number
}
type DeviceRow = { token: string; user_id: number | null; code: string | null; expires: number }
type ConnectionRow = { id: string; user_id: number; can_reply: number; active: number }
type MessageRow = {
  id: number
  user_id: number
  connection_id: string
  chat_id: number
  tg_id: number
  contact_id: number
  contact: string
  text: string | null
  received: number
  edited: number | null
  status: string
}
type ReplyRow = {
  id: string
  user_id: number
  option: OptionId | 'late'
  message_id: number | null
  booking_id: string | null
  connection_id: string
  chat_id: number
  contact_id: number
  contact: string
  text: string
  slots: string
  created: number
  state: string
  send_key: string | null
  tg_id: number | null
  sent: number | null
  urgent: number | null
}
type UrgentRow = {
  id: string
  user_id: number
  connection_id: string
  chat_id: number
  contact_id: number
  contact: string
  reply_id: string
  price: number
  state: 'offered' | 'paid' | 'refunded'
  block_end: number
  valid_until: number | null
  charge: string | null
  url: string
  paid: number | null
}
type ManualRow = { start_at: number; end_at: number; focus: number; task_id: number | null; event_id: string | null }
type BookingRow = {
  id: string
  user_id: number
  reply_id: string
  event_id: string | null
  contact: string
  start_at: number
  end_at: number
}

type BusyResult = { kind: 'ok'; busy: Interval[] } | { kind: 'not_connected' } | { kind: 'unavailable' }
type CalendarContext = ReplyCtx & { settings: Settings; busy: Interval[] | null; block: Interval | null }
// Telegram `initData` from the Mini App, or the device token of the glasses app.
type Auth = { token: string | null; initData: string }
type Recipient = { connection_id: string; chat_id: number; contact_id: number; contact: string }
type NoticeBody = Notice extends infer N ? (N extends Notice ? Omit<N, 'id'> : never) : never

export const describeError = (e: unknown) =>
  e instanceof Error ? `${e.name}: ${e.message.slice(0, 120)}` : 'unknown error'

function parseJson<T>(text: string, fallback: T): T {
  try {
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}

const isPractice = (row: { connection_id: string }) => row.connection_id === PRACTICE

const parseSlots = (text: string) => {
  const slots = parseJson<unknown>(text, [])
  return Array.isArray(slots) ? slots.filter((t): t is number => Number.isSafeInteger(t)) : []
}

export function validateSettings(patch: unknown, current: Settings): Settings | null {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return null
  const known = Object.fromEntries(Object.entries(patch).filter(([key]) => SETTING_KEYS.includes(key)))
  const next = { ...current, ...known } as Settings
  const valid =
    typeof next.timeZone === 'string' &&
    isTimeZone(next.timeZone) &&
    typeof next.dayStart === 'string' &&
    typeof next.dayEnd === 'string' &&
    TIME_OF_DAY.test(next.dayStart) &&
    TIME_OF_DAY.test(next.dayEnd) &&
    next.dayStart < next.dayEnd &&
    Number.isInteger(next.callMinutes) &&
    next.callMinutes >= 10 &&
    next.callMinutes <= 180 &&
    Number.isInteger(next.bufferMinutes) &&
    next.bufferMinutes >= 0 &&
    next.bufferMinutes <= 60 &&
    typeof next.tzSuffix === 'boolean' &&
    Array.isArray(next.calendars) &&
    next.calendars.length <= 50 &&
    next.calendars.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 300) &&
    Array.isArray(next.workDays) &&
    next.workDays.length > 0 &&
    new Set(next.workDays).size === next.workDays.length &&
    next.workDays.every((day) => Number.isInteger(day) && day >= 0 && day <= 6) &&
    typeof next.breakStart === 'string' &&
    typeof next.breakEnd === 'string' &&
    (next.breakStart === ''
      ? next.breakEnd === ''
      : TIME_OF_DAY.test(next.breakStart) && TIME_OF_DAY.test(next.breakEnd) && next.breakStart < next.breakEnd) &&
    typeof next.focusEvent === 'boolean' &&
    typeof next.focusAutoReply === 'boolean' &&
    URGENT_PRICES.includes(next.urgentPrice) &&
    typeof next.easyRead === 'boolean'
  return valid ? next : null
}

export type Service = ReturnType<typeof createService>

export function createService(deps: Deps) {
  const { db, telegram, calendar, log } = deps
  const cacheMs = deps.cacheMs ?? 60_000
  const busyCache = new Map<number, { at: number; result: BusyResult }>()
  // The Mini App asks for /me every few seconds while open. Keyed by the sealed token, so a reconnect misses.
  const listCache = new Map<number, { at: number; google: string; list: CalendarInfo[] }>()
  let lastPurge = Number.NEGATIVE_INFINITY

  // The bot itself only answers /start, in its own private chat, with a picture and a button that opens the Mini App.
  async function greet(message: TgMessage) {
    if (message.chat.type !== 'private' || !/^\/start(@\w+)?(\s|$)/.test(message.text ?? '')) return
    const ok = await telegram.welcome(
      message.chat.id,
      deps.welcomePhoto ?? null,
      TEXT.welcome,
      TEXT.openApp,
      deps.appUrl,
    )
    if (!ok) log('start_failed')
  }

  const httpError = (status: number, code: ErrorCode) => new HttpError(status, code)
  const blocked = (reason: BlockReason): SendResult => ({ result: 'blocked', reason })

  function ensureUser(id: number): UserRow {
    db.run('INSERT OR IGNORE INTO users (id, settings) VALUES (?, ?)', id, JSON.stringify(DEFAULT_SETTINGS))
    return db.get<UserRow>('SELECT * FROM users WHERE id = ?', id) as UserRow
  }

  const userById = (id: number) => db.get<UserRow>('SELECT * FROM users WHERE id = ?', id)

  const settingsOf = (user: UserRow): Settings =>
    validateSettings(parseJson(user.settings, {}), DEFAULT_SETTINGS) ?? DEFAULT_SETTINGS

  function googleTokenOf(user: UserRow): string | null {
    if (!user.google) return null
    try {
      return unseal(deps.key, user.google)
    } catch (e) {
      log('google_token_unreadable', { user: user.id, error: describeError(e) })
      return null
    }
  }

  const saveSettings = (userId: number, settings: Settings) =>
    db.run('UPDATE users SET settings = ? WHERE id = ?', JSON.stringify(settings), userId)

  const latestConnection = (userId: number) =>
    db.get<ConnectionRow>('SELECT * FROM connections WHERE user_id = ? ORDER BY active DESC LIMIT 1', userId)

  const telegramStatus = (connection: ConnectionRow | undefined): TelegramStatus =>
    !connection?.active ? 'not_connected' : connection.can_reply ? 'connected' : 'no_reply_right'

  const bookingById = (id: string | null) =>
    id ? db.get<BookingRow>('SELECT * FROM bookings WHERE id = ?', id) : undefined

  const addNotice = (userId: number, payload: NoticeBody) =>
    db.run(
      'INSERT INTO notices (id, user_id, payload, created) VALUES (?, ?, ?, ?)',
      newId(),
      userId,
      JSON.stringify(payload),
      deps.now(),
    )

  const focusOf = (userId: number, now: number): Focus | null => {
    const row = db.get<{ start_at: number; end_at: number; title: string | null; note: string | null }>(
      'SELECT b.start_at, b.end_at, t.title, t.note FROM manual_busy b LEFT JOIN tasks t ON t.id = b.task_id AND t.user_id = b.user_id WHERE b.user_id = ? AND b.focus = 1 AND b.end_at > ?',
      userId,
      now,
    )
    return row ? { until: row.end_at, task: row.title, note: row.note || null, start: row.start_at } : null
  }

  const plannedTasks = (userId: number) =>
    db.all<PlannedTask>(`SELECT id, title, day, note FROM tasks WHERE user_id = ? ${TASK_ORDER}`, userId)

  // Adds to the wearer's day, in their time zone, so the Mini App can show a week of focus. Counts only: the
  // messages themselves are deleted after two days, and nothing here says who wrote.
  const addToDay = (user: UserRow, at: number, add: Partial<Omit<FocusDay, 'day'>>) =>
    db.run(
      'INSERT INTO focus_days (user_id, day, minutes, sessions, held, stars) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, day) DO UPDATE SET minutes = minutes + excluded.minutes, sessions = sessions + excluded.sessions, held = held + excluded.held, stars = stars + excluded.stars',
      user.id,
      localDate(at, settingsOf(user).timeZone),
      add.minutes ?? 0,
      add.sessions ?? 0,
      add.held ?? 0,
      add.stars ?? 0,
    )

  // A finished focus session is added to its day once, whatever ended it: its own time, the wearer, a new block,
  // or a calendar meeting that runs on after it. `counted` marks the row, which stays for the block summary.
  function countFocus(user: UserRow, now: number) {
    const row = db.get<Pick<ManualRow, 'start_at' | 'end_at'>>(
      'SELECT start_at, end_at FROM manual_busy WHERE user_id = ? AND focus = 1 AND counted = 0 AND end_at <= ?',
      user.id,
      now,
    )
    if (!row) return
    const minutes = Math.round((row.end_at - row.start_at) / MIN)
    // One transaction: the mark and the minutes are saved together or not at all, so a crash between them
    // neither loses a session nor counts it twice.
    db.tx(() => {
      db.run('UPDATE manual_busy SET counted = 1 WHERE user_id = ?', user.id)
      // A session started and ended within the same minute was a slip of the finger, not focus.
      if (minutes < 1) return
      const held =
        db.get<{ n: number }>(
          `SELECT COUNT(*) AS n FROM messages WHERE user_id = ? AND connection_id != '${PRACTICE}' AND received BETWEEN ? AND ?`,
          user.id,
          row.start_at,
          row.end_at,
        )?.n ?? 0
      addToDay(user, row.start_at, { minutes, sessions: 1, held })
    })
  }

  function weekOf(user: UserRow, now: number): FocusDay[] {
    const tz = settingsOf(user).timeZone
    const days = Array.from({ length: 7 }, (_, i) => localDate(startOfDay(now, tz, i - 6), tz))
    const rows = db.all<FocusDay>(
      'SELECT day, minutes, sessions, held, stars FROM focus_days WHERE user_id = ? AND day >= ?',
      user.id,
      days[0] as string,
    )
    return days.map((day) => rows.find((r) => r.day === day) ?? { day, minutes: 0, sessions: 0, held: 0, stars: 0 })
  }

  // What the glasses offer for focus. A task left unfinished on its day stays due, so nothing has to be moved.
  const dueTasks = (userId: number, today: string) =>
    db.all<Task>(
      `SELECT id, title FROM tasks WHERE user_id = ? AND (day IS NULL OR day <= ?) ${TASK_ORDER}`,
      userId,
      today,
    )

  // Capped so that one wearer with many chats cannot make every state response grow without limit.
  const followUpsOf = (userId: number) =>
    db.all<FollowUp>(
      'SELECT id, contact FROM followups WHERE user_id = ? ORDER BY created, id LIMIT ?',
      userId,
      FOLLOWUPS_MAX,
    )

  const bookingsOf = (userId: number, now: number) =>
    db
      .all<BookingRow & { moved: number }>(
        `SELECT b.*, ${MOVED} AS moved FROM bookings b
         WHERE b.user_id = ? AND b.end_at > ? AND b.event_id IS NOT NULL ORDER BY b.start_at`,
        userId,
        now,
      )
      .map((b) => ({ id: b.id, contact: b.contact, start: b.start_at, end: b.end_at, moved: b.moved === 1 }))

  // Chats that already have a call booked ahead: the wearer is not asked to plan a time with them again.
  const bookedChats = (userId: number, now: number) =>
    new Set(
      db
        .all<{ chat_id: number }>(
          'SELECT r.chat_id FROM bookings b JOIN replies r ON r.id = b.reply_id WHERE b.user_id = ? AND b.end_at > ? AND b.event_id IS NOT NULL',
          userId,
          now,
        )
        .map((row) => row.chat_id),
    )

  const discardPreviews = (where: string, ...params: (string | number)[]) =>
    db.run(`UPDATE replies SET state = 'discarded' WHERE state = 'previewed' AND ${where}`, ...params)

  function addPractice(userId: number) {
    db.run(
      `INSERT INTO messages (user_id, connection_id, chat_id, tg_id, contact_id, contact, text, received, status)
       VALUES (?, '${PRACTICE}', ?, 0, 0, ?, ?, ?, 'pending')
       ON CONFLICT(connection_id, chat_id, tg_id) DO UPDATE SET
         text = excluded.text, received = excluded.received, edited = NULL, status = 'pending'`,
      userId,
      userId,
      TEXT.practiceContact,
      TEXT.practiceText,
      deps.now(),
    )
  }

  // Chats with an Urgent pass still on offer or still valid. One query for any number of chats.
  const openPassChats = (userId: number, now: number) =>
    new Set(
      db
        .all<{ chat_id: number }>(
          "SELECT chat_id FROM urgent WHERE user_id = ? AND ((state = 'offered' AND block_end > ?) OR (state != 'offered' AND valid_until > ?))",
          userId,
          now,
          now,
        )
        .map((row) => row.chat_id),
    )

  const urgentChatIds = (userId: number, now: number) =>
    new Set(
      db
        .all<{ chat_id: number }>(
          "SELECT chat_id FROM urgent WHERE user_id = ? AND state != 'offered' AND valid_until > ?",
          userId,
          now,
        )
        .map((row) => row.chat_id),
    )

  // The Stars a reply asks for its Urgent button, or null: only during a busy block, one open pass per chat.
  const urgentPriceFor = (user: UserRow, ctx: CalendarContext, chatId: number, open?: Set<number>) => {
    const price = settingsOf(user).urgentPrice
    if (price <= 0 || ctx.calendar.status !== 'busy') return null
    return (open ?? openPassChats(user.id, ctx.now)).has(chatId) ? null : price
  }

  const findPass = (id: string) => db.get<UrgentRow>('SELECT * FROM urgent WHERE id = ?', id)

  // The button stays on the message through slot edits until the contact pays.
  const urgentButtonFor = (replyId: string): Button[] => {
    const pass = db.get<Pick<UrgentRow, 'price' | 'url'>>(
      "SELECT price, url FROM urgent WHERE reply_id = ? AND state = 'offered'",
      replyId,
    )
    return pass ? [{ text: TEXT.urgentButton(pass.price), url: pass.url }] : []
  }

  async function createUrgentPass(user: UserRow, reply: ReplyRow, price: number, now: number): Promise<Button[]> {
    const ctx = await calendarContext(user, false)
    const id = newId()
    const url = await telegram
      .invoiceLink(reply.connection_id, {
        title: TEXT.invoiceTitle,
        description: TEXT.invoiceDescription,
        payload: id,
        stars: price,
      })
      .catch(() => null)
    if (!url) {
      log('urgent_link_failed', { user: user.id })
      return []
    }
    db.run(
      "INSERT INTO urgent (id, user_id, connection_id, chat_id, contact_id, contact, reply_id, price, state, block_end, url, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'offered', ?, ?, ?)",
      id,
      user.id,
      reply.connection_id,
      reply.chat_id,
      reply.contact_id,
      reply.contact,
      reply.id,
      price,
      ctx.block?.end ?? now,
      url,
      now,
    )
    return [{ text: TEXT.urgentButton(price), url }]
  }

  async function readBusyTimes(user: UserRow, fresh: boolean): Promise<BusyResult> {
    const token = googleTokenOf(user)
    if (!token) return { kind: 'not_connected' }
    const now = deps.now()
    const hit = busyCache.get(user.id)
    if (!fresh && hit && now - hit.at < cacheMs) return hit.result
    const settings = settingsOf(user)
    let result: BusyResult
    try {
      const ids = settings.calendars.length ? settings.calendars : ['primary']
      const until = startOfDay(now, settings.timeZone, 3)
      result = { kind: 'ok', busy: await calendar.busy(token, ids, now - DAY / 2, until) }
      await syncBookings(user, token, result.busy, now, until)
    } catch (e) {
      log('calendar_error', { user: user.id, error: describeError(e) })
      result = { kind: 'unavailable' }
    }
    busyCache.set(user.id, { at: now, result })
    return result
  }

  // The wearer may delete or move a booked call in Google Calendar by hand. Free/busy cannot name events, so
  // only when it stops covering a booking are the events listed, once for all bookings: an event that is gone
  // takes its booking with it, a moved one takes the booking along.
  async function syncBookings(user: UserRow, token: string, busy: Interval[], now: number, until: number) {
    const merged = merge(busy, 0)
    const stale = db
      .all<BookingRow>(
        'SELECT * FROM bookings WHERE user_id = ? AND start_at > ? AND start_at < ? AND event_id IS NOT NULL AND event_id != ?',
        user.id,
        now,
        until,
        LOCAL_EVENT,
      )
      .filter((b) => !merged.some((i) => i.start <= b.start_at && i.end >= b.end_at))
    if (!stale.length) return
    let times: Map<string, Interval>
    try {
      // shortcut: an event moved more than SYNC_AHEAD past the window reads as deleted; widen it if calls are booked further out.
      times = await calendar.eventTimes(token, now, until + SYNC_AHEAD)
    } catch (e) {
      log('calendar_error', { user: user.id, error: describeError(e) })
      return
    }
    db.tx(() => {
      for (const b of stale) {
        const event = times.get(b.event_id as string)
        if (!event) db.run('DELETE FROM bookings WHERE id = ?', b.id)
        else db.run('UPDATE bookings SET start_at = ?, end_at = ? WHERE id = ?', event.start, event.end, b.id)
      }
    })
    log('bookings_synced', {
      user: user.id,
      checked: stale.length,
      gone: stale.filter((b) => !times.has(b.event_id as string)).length,
    })
  }

  // A failed read is not cached, so the next request tries Google again.
  async function calendarList(user: UserRow, token: string): Promise<CalendarInfo[]> {
    const now = deps.now()
    const hit = listCache.get(user.id)
    if (hit && hit.google === user.google && now - hit.at < cacheMs) return hit.list
    const list = await calendar.calendars(token)
    if (user.google) listCache.set(user.id, { at: now, google: user.google, list })
    return list
  }

  async function calendarContext(user: UserRow, fresh: boolean): Promise<CalendarContext> {
    const settings = settingsOf(user)
    const now = deps.now()
    const read = await readBusyTimes(user, fresh)
    const base = { timeZone: settings.timeZone, tzSuffix: settings.tzSuffix, now, settings }
    if (read.kind === 'unavailable')
      return { ...base, calendar: { status: 'unavailable' }, slots: [], busy: null, block: null }
    const manual = db.get<Interval>(
      'SELECT start_at AS start, end_at AS "end" FROM manual_busy WHERE user_id = ? AND end_at > ?',
      user.id,
      now,
    )
    const booked = db.all<Interval>(
      `SELECT start_at AS start, end_at AS "end" FROM bookings WHERE user_id = ? AND end_at > ? AND event_id ${
        read.kind === 'ok' ? `= '${LOCAL_EVENT}'` : 'IS NOT NULL'
      }`,
      user.id,
      now,
    )
    const busy = [...(read.kind === 'ok' ? read.busy : []), ...booked, ...(manual ? [manual] : [])]
    if (read.kind === 'not_connected' && !manual)
      return { ...base, calendar: { status: 'not_connected' }, slots: [], busy, block: null }
    const blocks = merge(busy, settings.bufferMinutes * MIN)
    const block = blockAt(blocks, now)
    const next = nextBusy(blocks, now)
    // Without the buffer, so the strip shows the calendar as it is. Spans only: titles never leave Google.
    const day = merge(busy, 0)
      .filter((span) => span.end > now - HOUR && span.start < now + 8 * HOUR)
      .map(({ start, end }) => ({ start, end }))
    return {
      ...base,
      calendar: block
        ? { status: 'busy', until: block.end, next, manual: !!manual, since: block.start, day }
        : { status: 'free', next, day },
      slots: computeSlots(blocks, now, settings),
      busy,
      block,
    }
  }

  function findDevice(token: string | null): DeviceRow {
    const device = token ? db.get<DeviceRow>('SELECT * FROM devices WHERE token = ?', hash(token)) : undefined
    if (!device) throw httpError(401, 'unauthorized')
    return device
  }

  function userForDevice(token: string | null): UserRow {
    const device = findDevice(token)
    const user = device.user_id === null ? undefined : userById(device.user_id)
    if (!user) throw httpError(401, 'unauthorized')
    return user
  }

  const userFor = (auth: Auth) => (auth.initData ? userForMiniApp(auth.initData) : userForDevice(auth.token))

  function userForMiniApp(initData: string): UserRow {
    const id = verifyInitData(initData, deps.botToken, deps.now())
    if (id === null) throw httpError(401, 'unauthorized')
    return ensureUser(id)
  }

  function purgeExpired(now: number) {
    if (now - lastPurge < MIN) return
    lastPurge = now
    db.run('DELETE FROM messages WHERE received < ?', now - 2 * DAY)
    db.run('DELETE FROM devices WHERE user_id IS NULL AND expires < ?', now - PAIR_TTL)
    db.run('DELETE FROM oauth WHERE expires < ?', now)
    db.run('DELETE FROM bookings WHERE end_at < ?', now - DAY)
    db.run('DELETE FROM replies WHERE created < ? AND id NOT IN (SELECT reply_id FROM bookings)', now - 2 * DAY)
    db.run('DELETE FROM followups WHERE created < ?', now - FOLLOWUP_TTL)
    db.run('DELETE FROM urgent WHERE created < ?', now - 2 * DAY)
    // Two weeks cover the seven days shown, in any time zone.
    db.run('DELETE FROM focus_days WHERE day < ?', localDate(now - 14 * DAY, 'UTC'))
    for (const [userId, entry] of busyCache) if (now - entry.at > 10 * MIN) busyCache.delete(userId)
    for (const [userId, entry] of listCache) if (now - entry.at > 10 * MIN) listCache.delete(userId)
  }

  function trackBusyBlock(user: UserRow, ctx: CalendarContext) {
    countFocus(user, ctx.now)
    if (ctx.block) {
      if (user.block_end !== ctx.block.end || user.block_start === null)
        db.run(
          'UPDATE users SET block_start = COALESCE(block_start, ?), block_end = ? WHERE id = ?',
          ctx.block.start,
          ctx.block.end,
          user.id,
        )
      return
    }
    if (ctx.calendar.status === 'unavailable' || user.block_end === null || user.block_end > ctx.now) return
    const blockEnd = user.block_end
    db.tx(() => {
      const bookings = db.all<Pick<BookingRow, 'contact' | 'start_at'>>(
        'SELECT contact, start_at FROM bookings WHERE user_id = ? AND start_at > ? AND event_id IS NOT NULL ORDER BY start_at',
        user.id,
        ctx.now,
      )
      const blockStart = user.block_start ?? blockEnd
      const promised = db.all<{ contact: string }>(
        `SELECT DISTINCT contact FROM replies WHERE user_id = ? AND connection_id != '${PRACTICE}' AND option = 'after' AND state = 'sent' AND sent BETWEEN ? AND ?`,
        user.id,
        blockStart,
        blockEnd,
      )
      const replies =
        db.get<{ n: number }>(
          `SELECT COUNT(*) AS n FROM replies WHERE user_id = ? AND connection_id != '${PRACTICE}' AND option != 'late' AND state IN ('sent', 'booked', 'expired') AND sent BETWEEN ? AND ?`,
          user.id,
          blockStart,
          blockEnd,
        )?.n ?? 0
      const stars =
        db.get<{ n: number }>(
          "SELECT COALESCE(SUM(price), 0) AS n FROM urgent WHERE user_id = ? AND state = 'paid' AND paid BETWEEN ? AND ?",
          user.id,
          blockStart,
          blockEnd,
        )?.n ?? 0
      // The block was a focus session when that session is what ended it, not a calendar meeting after it.
      const focus = db.get<Pick<ManualRow, 'task_id' | 'start_at'>>(
        'SELECT task_id, start_at FROM manual_busy WHERE user_id = ? AND focus = 1 AND end_at = ?',
        user.id,
        blockEnd,
      )
      const task = db.get<Task>(
        'SELECT id, title FROM tasks WHERE id = ? AND user_id = ?',
        focus?.task_id ?? null,
        user.id,
      )
      const minutes = focus ? Math.round((blockEnd - focus.start_at) / MIN) : 0
      addNotice(user.id, {
        kind: 'meeting_over',
        bookings: bookings.map((b) => ({ contact: b.contact, start: b.start_at })),
        promised: promised.map((row) => row.contact),
        focus: !!focus,
        task: task ? { id: task.id, title: task.title } : null,
        replies,
        stars,
        ...(focus ? { minutes } : {}),
      })
      // "Later" during the block meant "after it": those messages come back now, with their text.
      db.run("UPDATE messages SET status = 'pending' WHERE user_id = ? AND status = 'deferred'", user.id)
      db.run('UPDATE users SET block_start = NULL, block_end = NULL WHERE id = ?', user.id)
    })
    // Urgent is introduced once, after the first meeting, when the wearer has seen what GlanceReply does.
    if (user.urgent_hint) return
    db.run('UPDATE users SET urgent_hint = 1 WHERE id = ?', user.id)
    if (settingsOf(user).urgentPrice === 0)
      void telegram
        .appButton(user.id, TEXT.urgentHint, TEXT.openApp, deps.appUrl)
        .catch(() => false)
        .then((ok) => {
          if (!ok) log('urgent_hint_failed', { user: user.id })
        })
  }

  function insertReply(
    user: UserRow,
    option: OptionId | 'late',
    to: Recipient,
    text: string,
    slots: number[],
    messageId: number | null,
    bookingId: string | null,
    urgent: number | null = null,
  ): ReplyRow {
    const reply: ReplyRow = {
      id: newId(),
      user_id: user.id,
      option,
      message_id: messageId,
      booking_id: bookingId,
      connection_id: to.connection_id,
      chat_id: to.chat_id,
      contact_id: to.contact_id,
      contact: to.contact,
      text,
      slots: JSON.stringify(slots),
      created: deps.now(),
      state: 'previewed',
      send_key: null,
      tg_id: null,
      sent: null,
      urgent,
    }
    db.run(
      'INSERT INTO replies (id, user_id, option, message_id, booking_id, connection_id, chat_id, contact_id, contact, text, slots, created, state, urgent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      reply.id,
      reply.user_id,
      reply.option,
      reply.message_id,
      reply.booking_id,
      reply.connection_id,
      reply.chat_id,
      reply.contact_id,
      reply.contact,
      reply.text,
      reply.slots,
      reply.created,
      reply.state,
      reply.urgent,
    )
    return reply
  }

  const callSpan = (start: number, settings: Settings): Span => ({ start, end: start + settings.callMinutes * MIN })

  // What the day strip outlines on the home screen: times from sent offers that a contact can still take.
  // A time that has passed or is no longer free is left out, so an outline never promises what a tap would refuse.
  function openOffers(user: UserRow, ctx: CalendarContext): Span[] {
    const busy = ctx.busy
    if (!busy) return []
    const rows = db.all<Pick<ReplyRow, 'slots'>>(
      `SELECT slots FROM replies WHERE user_id = ? AND state = 'sent' AND option = 'offer' AND connection_id != '${PRACTICE}'`,
      user.id,
    )
    const starts = new Set(rows.flatMap((row) => parseSlots(row.slots)))
    return [...starts]
      .filter((t) => t < ctx.now + 8 * HOUR && slotValid(busy, t, ctx.now, ctx.settings))
      .sort((a, b) => a - b)
      .slice(0, OFFERS_MAX)
      .map((t) => callSpan(t, ctx.settings))
  }

  function toPreview(reply: ReplyRow, ctx: CalendarContext): Preview {
    const slots = reply.option === 'offer' ? parseSlots(reply.slots) : []
    return {
      id: reply.id,
      messageId: reply.message_id,
      bookingId: reply.booking_id,
      contact: reply.contact,
      text: reply.text,
      slots: slots.map((t) => slotLabel(t, ctx.now, ctx.timeZone)),
      offers: slots.map((t) => callSpan(t, ctx.settings)),
      created: reply.created,
      urgent: reply.urgent,
    }
  }

  const slotButtons = (replyId: string, slots: number[], now: number, timeZone: string): Button[] =>
    slots.map((t, index) => ({ text: slotLabel(t, now, timeZone), data: `s:${replyId}:${index}` }))

  async function createLatePreview(user: UserRow, bookingId: string): Promise<Preview> {
    const booking = db.get<BookingRow & { moved: number }>(
      `SELECT b.*, ${MOVED} AS moved FROM bookings b WHERE b.id = ? AND b.user_id = ? AND b.event_id IS NOT NULL`,
      bookingId,
      user.id,
    )
    const origin = booking && db.get<ReplyRow>('SELECT * FROM replies WHERE id = ?', booking.reply_id)
    if (!booking || !origin || booking.end_at <= deps.now()) throw httpError(404, 'not_found')
    // One move per call. A second one would leave the contact guessing which time holds.
    if (booking.moved) throw httpError(409, 'moved')
    const ctx = await calendarContext(user, true)
    const own = { start: booking.start_at, end: booking.end_at }
    const target = ctx.busy && lateSlot(ctx.busy, own, ctx.now, ctx.settings)
    if (!target) throw httpError(409, 'no_slot')
    const reply = insertReply(user, 'late', origin, lateText(ctx, booking.start_at, target), [target], null, booking.id)
    return toPreview(reply, ctx)
  }

  // Offers times to a contact the wearer promised to answer. A follow-up holds no message, so the chat is reached
  // through its last message, which also has to be in Telegram's 24 h reply window. Sending settles the follow-up.
  async function createFollowUpPreview(user: UserRow, id: unknown): Promise<Preview> {
    if (!Number.isSafeInteger(id)) throw httpError(400, 'bad_request')
    const followUp = db.get<{ chat_id: number }>(
      'SELECT chat_id FROM followups WHERE id = ? AND user_id = ?',
      id as number,
      user.id,
    )
    if (!followUp) throw httpError(404, 'not_found')
    const now = deps.now()
    const last = db.get<MessageRow>(
      `SELECT * FROM messages WHERE user_id = ? AND chat_id = ? AND connection_id != '${PRACTICE}' AND received > ?
       ORDER BY received DESC, id DESC LIMIT 1`,
      user.id,
      followUp.chat_id,
      now - DAY,
    )
    if (!last) throw httpError(409, 'window_expired')
    const ctx = await calendarContext(user, true)
    const text = replyText(ctx, 'offer')
    // A contact with a call booked ahead gets no offer, as on a message.
    if (!text || !ctx.slots.length || bookedChats(user.id, ctx.now).has(last.chat_id))
      throw httpError(409, 'option_unavailable')
    return toPreview(insertReply(user, 'offer', last, text, ctx.slots, null, null), ctx)
  }

  // `fresh` is false only in a batch send, which has just read the calendar once for all its replies.
  async function recheckBeforeSend(user: UserRow, reply: ReplyRow, fresh: boolean): Promise<SendResult | null> {
    const ctx = await calendarContext(user, fresh)
    const slots = parseSlots(reply.slots)
    const replaceWith = (text: string, nextSlots: number[]): SendResult => {
      db.run("UPDATE replies SET state = 'discarded' WHERE id = ?", reply.id)
      const next = insertReply(
        user,
        reply.option,
        reply,
        text,
        nextSlots,
        reply.message_id,
        reply.booking_id,
        reply.urgent,
      )
      return { result: 'changed', preview: toPreview(next, ctx) }
    }
    if (reply.option === 'late') {
      const booking = bookingById(reply.booking_id)
      if (!booking) return blocked('message_gone')
      if (!ctx.busy) return blocked('calendar_changed')
      const own = { start: booking.start_at, end: booking.end_at }
      const target = slots[0]
      if (target !== undefined && slotValid(subtract(ctx.busy, own), target, ctx.now, ctx.settings)) return null
      const fresh = lateSlot(ctx.busy, own, ctx.now, ctx.settings)
      return fresh ? replaceWith(lateText(ctx, booking.start_at, fresh), [fresh]) : blocked('calendar_changed')
    }
    const busy = ctx.busy
    const slotsStillFree =
      reply.option !== 'offer' || (busy !== null && slots.every((t) => slotValid(busy, t, ctx.now, ctx.settings)))
    const sameText = replyText({ ...ctx, slots: reply.option === 'offer' ? slots : ctx.slots }, reply.option)
    if (slotsStillFree && sameText === reply.text) return null
    const freshText = replyText(ctx, reply.option)
    if (!freshText) return blocked('calendar_changed')
    return replaceWith(freshText, reply.option === 'offer' ? ctx.slots : [])
  }

  async function sendReply(user: UserRow, replyId: string, key: string, fresh: boolean): Promise<SendResult> {
    const reply = db.get<ReplyRow>('SELECT * FROM replies WHERE id = ? AND user_id = ?', replyId, user.id)
    if (!reply) throw httpError(404, 'not_found')
    if (reply.state === 'sent' || reply.state === 'booked' || reply.state === 'expired') return { result: 'sent' }
    if (reply.state === 'sending' || reply.state === 'unknown') return { result: 'unknown' }
    if (reply.state === 'failed' && reply.send_key === key) return { result: 'failed' }
    const now = deps.now()
    if (reply.message_id !== null) {
      const message = db.get<MessageRow>('SELECT * FROM messages WHERE id = ?', reply.message_id)
      if (message?.status !== 'pending') return blocked('message_gone')
      if (message.edited !== null && message.edited >= reply.created) return blocked('message_changed')
      if (message.received + DAY <= now) return blocked('window_expired')
    }
    if (reply.state === 'discarded') return blocked('message_changed')
    if (isPractice(reply)) {
      db.tx(() => {
        db.run("UPDATE replies SET state = 'sent', sent = ? WHERE id = ?", now, reply.id)
        db.run("UPDATE messages SET status = 'answered', text = NULL WHERE id = ?", reply.message_id)
      })
      return { result: 'sent' }
    }
    const connection = db.get<ConnectionRow>('SELECT * FROM connections WHERE id = ?', reply.connection_id)
    if (!connection?.active) return blocked('not_connected')
    if (!connection.can_reply) return blocked('no_reply_right')
    const previousState = reply.state
    const claim = db.run(
      "UPDATE replies SET state = 'sending', send_key = ? WHERE id = ? AND state IN ('previewed', 'failed')",
      key,
      reply.id,
    )
    if (claim.changes !== 1) return { result: 'unknown' }
    const dependsOnCalendar = reply.option === 'offer' || reply.option === 'after' || reply.option === 'late'
    if (dependsOnCalendar || now - reply.created > RECHECK_AFTER) {
      const changed = await recheckBeforeSend(user, reply, fresh).catch(() => blocked('calendar_changed'))
      if (changed) {
        if (changed.result !== 'changed')
          db.run("UPDATE replies SET state = ? WHERE id = ? AND state = 'sending'", previousState, reply.id)
        return changed
      }
    }
    return deliver(user, reply, now)
  }

  // Ends the running manual block. A focus event in the calendar is cut short as well; if that fails,
  // the wearer is told, because the calendar then keeps showing them busy.
  async function endManualBlock(user: UserRow, now: number) {
    const row = db.get<ManualRow>('SELECT * FROM manual_busy WHERE user_id = ? AND end_at > ?', user.id, now)
    // The row is ended, not deleted: the summary still has to tell a focus session from a meeting.
    if (row) {
      db.run('UPDATE manual_busy SET end_at = ? WHERE user_id = ?', now, user.id)
      // An offered Urgent pass keeps its chat from getting another until the block ends. A block ended early
      // must end its passes too, or the next block offers that chat no Urgent button.
      db.run(
        "UPDATE urgent SET block_end = ? WHERE user_id = ? AND state = 'offered' AND block_end > ?",
        now,
        user.id,
        now,
      )
    }
    // Also for a session that ran out unseen: a new block is about to replace its row.
    countFocus(user, now)
    if (!row?.event_id) return
    try {
      const token = googleTokenOf(user)
      if (!token) throw new Error('no calendar to update')
      // Google refuses an event that ends at the moment it starts.
      await calendar.move(token, row.event_id, row.start_at, Math.max(now, row.start_at + MIN))
    } catch (e) {
      log('focus_event_failed', { user: user.id, error: describeError(e) })
      addNotice(user.id, { kind: 'focus_calendar_failed' })
    }
    busyCache.delete(user.id)
  }

  // Sends a reply already claimed as 'sending', with its time buttons and Urgent button.
  async function deliver(user: UserRow, reply: ReplyRow, now: number): Promise<SendResult> {
    const settings = settingsOf(user)
    const slots = parseSlots(reply.slots)
    const buttons = [
      ...(reply.option === 'offer' ? slotButtons(reply.id, slots, now, settings.timeZone) : []),
      ...(reply.urgent ? await createUrgentPass(user, reply, reply.urgent, now) : []),
    ]
    let outcome: Awaited<ReturnType<Telegram['send']>>
    try {
      outcome = await telegram.send(reply.connection_id, reply.chat_id, reply.text, buttons)
    } catch (e) {
      db.run("UPDATE replies SET state = 'unknown' WHERE id = ?", reply.id)
      log('send_unknown', { user: user.id, error: describeError(e) })
      return { result: 'unknown' }
    }
    if (!outcome.ok) {
      db.run("UPDATE replies SET state = 'failed' WHERE id = ?", reply.id)
      db.run("DELETE FROM urgent WHERE reply_id = ? AND state = 'offered'", reply.id)
      log('send_failed', { user: user.id })
      return { result: 'failed' }
    }
    const sentId = outcome.id
    db.tx(() => {
      db.run("UPDATE replies SET state = 'sent', tg_id = ?, sent = ? WHERE id = ?", sentId, now, reply.id)
      if (reply.message_id !== null)
        db.run("UPDATE messages SET status = 'answered', text = NULL WHERE id = ?", reply.message_id)
      // A reply that promises a later answer leaves a follow-up, one per chat. A real answer settles it.
      if (reply.option === 'after' || reply.option === 'later_reply')
        db.run(
          'INSERT INTO followups (user_id, chat_id, contact, created) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, chat_id) DO UPDATE SET contact = excluded.contact, created = excluded.created',
          user.id,
          reply.chat_id,
          reply.contact,
          now,
        )
      else if (reply.option !== 'busy' && reply.option !== 'late')
        db.run('DELETE FROM followups WHERE user_id = ? AND chat_id = ?', user.id, reply.chat_id)
    })
    const target = slots[0]
    if (reply.option === 'late' && target !== undefined) await moveBooking(user, reply, target)
    log('sent', { user: user.id, option: reply.option })
    return { result: 'sent' }
  }

  // The wearer turned this on in the Mini App: during focus a contact hears at once when the wearer is free,
  // with times to book after the session that are free in the calendar, and the Urgent button when it has a price.
  // One reply per chat per session. It is not linked to the message, so the message still waits for the wearer.
  async function autoReplyInFocus(connection: ConnectionRow, to: Recipient) {
    const user = userById(connection.user_id)
    // Checked before the calendar read, so a message outside focus costs no Google request.
    if (!user || !connection.can_reply || !settingsOf(user).focusAutoReply || !focusOf(user.id, deps.now())) return
    const ctx = await calendarContext(user, true)
    // Checked again after the read and claimed with no await in between, so two messages that arrive together
    // get one reply, and a session ended meanwhile gets none. A failed send does not count: the next message retries.
    const focus = focusOf(user.id, ctx.now)
    const answered =
      !focus ||
      !!db.get(
        "SELECT 1 FROM replies WHERE user_id = ? AND chat_id = ? AND state NOT IN ('previewed', 'discarded', 'failed') AND created >= ?",
        user.id,
        to.chat_id,
        focus.start ?? 0,
      ) ||
      bookedChats(user.id, ctx.now).has(to.chat_id)
    if (answered) return
    // An unreadable calendar gives no time, as everywhere else.
    const option: OptionId = ctx.slots.length ? 'offer' : ctx.calendar.status === 'busy' ? 'after' : 'busy'
    const text = replyText(ctx, option)
    if (!text) return
    const urgent = urgentPriceFor(user, ctx, to.chat_id)
    const reply = insertReply(user, option, to, text, option === 'offer' ? ctx.slots : [], null, null, urgent)
    db.run("UPDATE replies SET state = 'sending' WHERE id = ?", reply.id)
    log('auto_reply', { user: user.id, option })
    await deliver(user, reply, ctx.now)
  }

  async function moveBooking(user: UserRow, reply: ReplyRow, start: number) {
    const booking = bookingById(reply.booking_id)
    try {
      if (!booking?.event_id) throw new Error('no booking to move')
      const end = start + (booking.end_at - booking.start_at)
      if (booking.event_id !== LOCAL_EVENT) {
        const token = googleTokenOf(user)
        if (!token) throw new Error('no calendar event to move')
        await calendar.move(token, booking.event_id, start, end)
      }
      db.run('UPDATE bookings SET start_at = ?, end_at = ? WHERE id = ?', start, end, booking.id)
    } catch (e) {
      log('move_failed', { user: user.id, error: describeError(e) })
      addNotice(user.id, { kind: 'late_calendar_failed', contact: reply.contact })
    }
    busyCache.delete(user.id)
  }

  function applyConnection(connection: Connection) {
    ensureUser(connection.user.id)
    const canReply = (connection.rights ? connection.rights.can_reply : connection.can_reply) ? 1 : 0
    db.tx(() => {
      db.run(
        'INSERT INTO connections (id, user_id, can_reply, active) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET user_id = excluded.user_id, can_reply = excluded.can_reply, active = excluded.active',
        connection.id,
        connection.user.id,
        canReply,
        connection.is_enabled ? 1 : 0,
      )
      if (!connection.is_enabled) {
        db.run('DELETE FROM messages WHERE connection_id = ?', connection.id)
        db.run('DELETE FROM followups WHERE user_id = ?', connection.user.id)
        db.run('DELETE FROM urgent WHERE connection_id = ?', connection.id)
        discardPreviews('connection_id = ?', connection.id)
      }
    })
    log('connection', { user: connection.user.id, active: connection.is_enabled, can_reply: !!canReply })
  }

  async function receiveMessage(message: TgMessage) {
    const connection = db.get<ConnectionRow>(
      'SELECT * FROM connections WHERE id = ? AND active = 1',
      message.business_connection_id ?? '',
    )
    const from = message.from
    if (!connection || message.chat.type !== 'private' || !from || from.is_bot) return
    if (from.id === connection.user_id) {
      // The wearer wrote in this chat from the phone: the waiting messages and the promise to reply are settled.
      db.run(
        "UPDATE messages SET status = 'answered', text = NULL WHERE connection_id = ? AND chat_id = ? AND status IN ('pending', 'deferred')",
        connection.id,
        message.chat.id,
      )
      db.run('DELETE FROM followups WHERE user_id = ? AND chat_id = ?', connection.user_id, message.chat.id)
      return
    }
    const name = [from.first_name, from.last_name].filter(Boolean).join(' ') || 'Unknown'
    const added = db.run(
      "INSERT OR IGNORE INTO messages (user_id, connection_id, chat_id, tg_id, contact_id, contact, text, received, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')",
      connection.user_id,
      connection.id,
      message.chat.id,
      message.message_id,
      from.id,
      name,
      message.text ?? message.caption ?? '[media]',
      deps.now(),
    )
    log('message_in', { user: connection.user_id })
    // A repeated update for the same message is ignored, so it never answers twice.
    if (added.changes === 1)
      await autoReplyInFocus(connection, {
        connection_id: connection.id,
        chat_id: message.chat.id,
        contact_id: from.id,
        contact: name,
      })
  }

  function applyEdit(message: TgMessage) {
    const row = db.get<Pick<MessageRow, 'id'>>(
      "SELECT id FROM messages WHERE connection_id = ? AND chat_id = ? AND tg_id = ? AND status IN ('pending', 'deferred')",
      message.business_connection_id ?? '',
      message.chat.id,
      message.message_id,
    )
    if (!row) return
    db.tx(() => {
      db.run(
        'UPDATE messages SET text = ?, edited = ? WHERE id = ?',
        message.text ?? message.caption ?? '[media]',
        deps.now(),
        row.id,
      )
      discardPreviews('message_id = ?', row.id)
    })
  }

  function applyDeletion(deletion: Deletion) {
    const ids = JSON.stringify(deletion.message_ids)
    const match =
      "connection_id = ? AND chat_id = ? AND status IN ('pending', 'deferred') AND tg_id IN (SELECT value FROM json_each(?))"
    db.tx(() => {
      discardPreviews(
        `message_id IN (SELECT id FROM messages WHERE ${match})`,
        deletion.business_connection_id,
        deletion.chat.id,
        ids,
      )
      db.run(
        `UPDATE messages SET status = 'deleted', text = NULL WHERE ${match}`,
        deletion.business_connection_id,
        deletion.chat.id,
        ids,
      )
    })
  }

  // Why a slot tap is not taken, or null. Telegram shows the tapper only an empty toast, so the log keeps the reason.
  function slotPressRefusal(
    query: CallbackQuery,
    reply: ReplyRow | undefined,
    user: UserRow | undefined,
    index: number,
  ) {
    const pressed = query.message
    if (!reply || !user) return 'no_reply'
    if (reply.option !== 'offer' || reply.tg_id === null) return 'not_sent_offer'
    if (!pressed || pressed.chat.id !== reply.chat_id || pressed.message_id !== reply.tg_id) return 'other_message'
    if (query.from.id === reply.user_id) return 'wearer'
    if (query.from.id !== reply.contact_id) return 'other_user'
    if (!Number.isInteger(index)) return 'bad_index'
    return null
  }

  async function handleSlotPress(query: CallbackQuery) {
    const [, replyId = '', indexText = ''] = (query.data ?? '').split(':')
    const index = Number(indexText)
    const reply = db.get<ReplyRow>('SELECT * FROM replies WHERE id = ?', replyId)
    const user = reply && userById(reply.user_id)
    const refused = slotPressRefusal(query, reply, user, index)
    log('slot_press', { user: reply?.user_id ?? null, refused })
    // Business chats show the buttons to the wearer as well, so their tap gets a reason instead of silence.
    if (refused === 'wearer') return telegram.answer(query.id, TEXT.ackWearer)
    if (refused || !reply || !user || reply.tg_id === null) return telegram.answer(query.id, '')
    const messageId = reply.tg_id
    const settings = settingsOf(user)
    if (reply.state === 'booked' || db.get('SELECT 1 FROM bookings WHERE reply_id = ?', reply.id))
      return telegram.answer(query.id, TEXT.ackAlready)
    if (reply.state !== 'sent') return telegram.answer(query.id, TEXT.expired)
    const slots = parseSlots(reply.slots)
    const start = slots[index]
    const now = deps.now()
    if (start === undefined) return telegram.answer(query.id, '')
    if (slots.every((t) => t <= now)) {
      db.run("UPDATE replies SET state = 'expired' WHERE id = ?", reply.id)
      await telegram.edit(
        reply.connection_id,
        reply.chat_id,
        messageId,
        `${reply.text}\n${TEXT.expired}`,
        urgentButtonFor(reply.id),
      )
      return telegram.answer(query.id, TEXT.expired)
    }
    const bookingId = newId()
    const end = start + settings.callMinutes * MIN
    const token = googleTokenOf(user)
    try {
      db.run(
        'INSERT INTO bookings (id, user_id, reply_id, contact, start_at, end_at) VALUES (?, ?, ?, ?, ?, ?)',
        bookingId,
        user.id,
        reply.id,
        reply.contact,
        start,
        end,
      )
    } catch {
      return telegram.answer(query.id, TEXT.ackAlready)
    }
    try {
      const ctx = await calendarContext(user, true)
      // Two contacts can tap the same time while the calendar is being read, and the calendar does not show
      // an event that is still being created. Bookings inserted before this one count as busy, so the first
      // tap wins and the later one gets fresh times. Rows only: one query, whatever the number of offers.
      const earlier = db.all<Interval>(
        'SELECT start_at AS start, end_at AS "end" FROM bookings WHERE user_id = ? AND end_at > ? AND rowid < (SELECT rowid FROM bookings WHERE id = ?)',
        user.id,
        now,
        bookingId,
      )
      const busy = ctx.busy && [...ctx.busy, ...earlier]
      if (!busy || !slotValid(busy, start, now, settings)) {
        db.run('DELETE FROM bookings WHERE id = ?', bookingId)
        const fresh = busy ? computeSlots(merge(busy, settings.bufferMinutes * MIN), now, settings) : []
        db.run(
          'UPDATE replies SET slots = ?, state = ? WHERE id = ?',
          JSON.stringify(fresh),
          fresh.length ? 'sent' : 'expired',
          reply.id,
        )
        await telegram.edit(reply.connection_id, reply.chat_id, messageId, fresh.length ? TEXT.taken : TEXT.takenNone, [
          ...slotButtons(reply.id, fresh, now, settings.timeZone),
          ...urgentButtonFor(reply.id),
        ])
        return telegram.answer(query.id, TEXT.takenNone)
      }
      const eventId = token ? await calendar.create(token, TEXT.event(reply.contact), start, end) : LOCAL_EVENT
      db.run('UPDATE bookings SET event_id = ? WHERE id = ?', eventId, bookingId)
    } catch (e) {
      db.run('DELETE FROM bookings WHERE id = ?', bookingId)
      log('booking_failed', { user: user.id, error: describeError(e) })
      return telegram.answer(query.id, TEXT.ackError)
    }
    db.run("UPDATE replies SET state = 'booked' WHERE id = ?", reply.id)
    busyCache.delete(user.id)
    addNotice(user.id, { kind: 'booked', contact: reply.contact, start, local: !token })
    const confirmation = `${reply.text}\n${TEXT.booked(dayPhrase(start, now, settings.timeZone))}`
    await telegram.edit(reply.connection_id, reply.chat_id, messageId, confirmation, urgentButtonFor(reply.id))
    await telegram.answer(query.id, TEXT.ackBooked)
    log('booked', { user: user.id })
  }

  // Telegram asks before charging. Only an open pass, for the contact it was offered to, at its price, is sold.
  async function checkout(query: PreCheckout) {
    const pass = findPass(query.invoice_payload)
    const user = pass && userById(pass.user_id)
    const connection = pass && db.get<ConnectionRow>('SELECT * FROM connections WHERE id = ?', pass.connection_id)
    const ok =
      !!pass &&
      !!user &&
      pass.state === 'offered' &&
      settingsOf(user).urgentPrice > 0 &&
      !!connection?.active &&
      query.from.id === pass.contact_id &&
      query.currency === 'XTR' &&
      query.total_amount === pass.price
    await telegram.checkout(query.id, ok, ok ? undefined : TEXT.checkoutClosed)
  }

  async function applyPayment(payment: Payment) {
    const pass = findPass(payment.invoice_payload)
    const user = pass && userById(pass.user_id)
    if (!pass || !user || payment.currency !== 'XTR') return
    const now = deps.now()
    const paid = db.tx(() => {
      const claim = db.run(
        "UPDATE urgent SET state = 'paid', paid = ?, valid_until = ?, charge = ? WHERE id = ? AND state = 'offered'",
        now,
        pass.block_end > now ? pass.block_end : now + URGENT_GRACE,
        payment.charge,
        pass.id,
      )
      if (claim.changes !== 1) return false
      addToDay(user, now, { stars: pass.price })
      addNotice(user.id, {
        kind: 'urgent',
        passId: pass.id,
        contact: pass.contact,
        stars: pass.price,
        refunded: false,
      })
      return true
    })
    if (!paid) return
    log('urgent_paid', { user: user.id, stars: pass.price })
    const reply = db.get<ReplyRow>('SELECT * FROM replies WHERE id = ?', pass.reply_id)
    if (!reply || reply.tg_id === null) return
    const slots =
      reply.option === 'offer' && reply.state === 'sent'
        ? slotButtons(reply.id, parseSlots(reply.slots), now, settingsOf(user).timeZone)
        : []
    await telegram.markup(reply.connection_id, reply.chat_id, reply.tg_id, slots)
  }

  return {
    pairStart(): PairStart {
      const now = deps.now()
      const token = newToken()
      let code = newCode()
      while (db.get('SELECT 1 FROM devices WHERE code = ? AND user_id IS NULL AND expires > ?', hash(code), now))
        code = newCode()
      db.run(
        'INSERT INTO devices (token, user_id, code, expires) VALUES (?, NULL, ?, ?)',
        hash(token),
        hash(code),
        now + PAIR_TTL,
      )
      return { token, code, expires: now + PAIR_TTL }
    },

    pairConfirm(initData: string, code: unknown, timeZone?: unknown) {
      const user = userForMiniApp(initData)
      const now = deps.now()
      if (user.locked_until > now) throw httpError(429, 'locked')
      const device =
        typeof code === 'string' && /^\d{6}$/.test(code)
          ? db.get<DeviceRow>(
              'SELECT * FROM devices WHERE code = ? AND user_id IS NULL AND expires > ?',
              hash(code),
              now,
            )
          : undefined
      if (!device) {
        const fails = user.fails + 1
        const locked = fails >= MAX_FAILS
        if (locked) db.run('UPDATE users SET fails = 0, locked_until = ? WHERE id = ?', now + LOCK_TTL, user.id)
        else db.run('UPDATE users SET fails = ? WHERE id = ?', fails, user.id)
        throw httpError(locked ? 429 : 400, locked ? 'locked' : 'bad_code')
      }
      db.tx(() => {
        db.run('UPDATE devices SET user_id = ?, code = NULL WHERE token = ?', user.id, device.token)
        db.run('UPDATE users SET fails = 0 WHERE id = ?', user.id)
        const settings = settingsOf(user)
        if (settings.timeZone === DEFAULT_SETTINGS.timeZone && typeof timeZone === 'string' && isTimeZone(timeZone))
          saveSettings(user.id, { ...settings, timeZone })
        if (!user.practiced) {
          addPractice(user.id)
          db.run('UPDATE users SET practiced = 1 WHERE id = ?', user.id)
        }
      })
      log('paired', { user: user.id })
    },

    async state(token: string | null): Promise<State> {
      const device = findDevice(token)
      const now = deps.now()
      if (device.user_id === null) {
        if (device.expires <= now) throw httpError(401, 'pairing_expired')
        return { status: 'pairing', expires: device.expires }
      }
      const user = userById(device.user_id)
      if (!user) throw httpError(401, 'unauthorized')
      purgeExpired(now)
      const ctx = await calendarContext(user, false)
      trackBusyBlock(user, ctx)
      const urgent = urgentChatIds(user.id, now)
      const booked = bookedChats(user.id, now)
      const inbox = db
        .all<MessageRow>(
          `SELECT * FROM messages WHERE user_id = ? AND status = 'pending' ORDER BY connection_id = '${PRACTICE}', received, id`,
          user.id,
        )
        .map((message) => ({
          id: message.id,
          contact: message.contact,
          text: message.text ?? '',
          received: message.received,
          edited: message.edited,
          answerable: message.received + DAY > now,
          options: options(ctx, isCallRequest(message.text ?? '')).filter(
            (o) => !booked.has(message.chat_id) || o.id === 'after' || o.id === 'later_reply',
          ),
          practice: isPractice(message),
          urgent: !isPractice(message) && urgent.has(message.chat_id),
        }))
        .sort((a, b) => Number(b.urgent) - Number(a.urgent))
      const notices = db
        .all<{ id: string; payload: string }>(
          'SELECT id, payload FROM notices WHERE user_id = ? ORDER BY created',
          user.id,
        )
        .flatMap((row) => {
          const payload = parseJson<NoticeBody | null>(row.payload, null)
          return payload ? [{ ...payload, id: row.id } as Notice] : []
        })
      const ready: ReadyState = {
        status: 'ready',
        now,
        timeZone: ctx.timeZone,
        calendar: ctx.calendar,
        // Read apart from the calendar, so that focus keeps holding messages while the calendar is unavailable.
        focus: focusOf(user.id, now),
        telegram: telegramStatus(latestConnection(user.id)),
        easyRead: settingsOf(user).easyRead,
        inbox,
        bookings: bookingsOf(user.id, now),
        notices,
        tasks: dueTasks(user.id, localDate(now, ctx.timeZone)),
        followUps: followUpsOf(user.id),
        offers: openOffers(user, ctx),
        week: weekOf(user, now),
      }
      return ready
    },

    async preview(token: string | null, body: unknown): Promise<Preview> {
      const user = userForDevice(token)
      const request = (body ?? {}) as Record<string, unknown>
      if (typeof request.bookingId === 'string') return createLatePreview(user, request.bookingId)
      if (request.followUpId !== undefined) return createFollowUpPreview(user, request.followUpId)
      const option = request.option as OptionId
      if (!Number.isSafeInteger(request.messageId) || !OPTION_IDS.includes(option)) throw httpError(400, 'bad_request')
      const message = db.get<MessageRow>(
        "SELECT * FROM messages WHERE id = ? AND user_id = ? AND status = 'pending'",
        request.messageId as number,
        user.id,
      )
      if (!message) throw httpError(404, 'message_gone')
      const ctx = await calendarContext(user, true)
      const text = replyText(ctx, option)
      if (!text || (option === 'offer' && !ctx.slots.length)) throw httpError(409, 'option_unavailable')
      const urgent = isPractice(message) ? null : urgentPriceFor(user, ctx, message.chat_id)
      const slots = option === 'offer' ? ctx.slots : []
      const reply = insertReply(user, option, message, text, slots, message.id, null, urgent)
      return toPreview(reply, ctx)
    },

    async send(token: string | null, replyId: string, key: unknown): Promise<SendResult> {
      const user = userForDevice(token)
      if (typeof key !== 'string' || !key || key.length > 100) throw httpError(400, 'bad_request')
      return sendReply(user, replyId, key, true)
    },

    // The same offer to several waiting contacts: one calendar read for all of them. A message that is gone,
    // too old, a practice one or from a chat with a call already booked gets no preview.
    async previewBatch(token: string | null, body: unknown): Promise<Preview[]> {
      const user = userForDevice(token)
      const ids = (body as Record<string, unknown> | null)?.messageIds
      if (!Array.isArray(ids) || !ids.length || ids.length > BATCH_MAX || !ids.every(Number.isSafeInteger))
        throw httpError(400, 'bad_request')
      const ctx = await calendarContext(user, true)
      const text = replyText(ctx, 'offer')
      if (!text || !ctx.slots.length) throw httpError(409, 'option_unavailable')
      const booked = bookedChats(user.id, ctx.now)
      const open = openPassChats(user.id, ctx.now)
      const messages = db
        .all<MessageRow>(
          `SELECT * FROM messages WHERE user_id = ? AND status = 'pending' AND connection_id != '${PRACTICE}'
           AND received > ? AND id IN (SELECT value FROM json_each(?)) ORDER BY received, id`,
          user.id,
          ctx.now - DAY,
          JSON.stringify(ids),
        )
        .filter((m) => !booked.has(m.chat_id))
      if (!messages.length) throw httpError(404, 'message_gone')
      const replies = db.tx(() =>
        messages.map((m) =>
          insertReply(user, 'offer', m, text, ctx.slots, m.id, null, urgentPriceFor(user, ctx, m.chat_id, open)),
        ),
      )
      return replies.map((reply) => toPreview(reply, ctx))
    },

    // Sends a batch in order. Telegram takes one message at a time, so the sends cannot be merged; the calendar
    // is read once up front, and every recheck uses that read.
    async sendBatch(token: string | null, body: unknown): Promise<SendResult[]> {
      const user = userForDevice(token)
      const request = (body ?? {}) as Record<string, unknown>
      const { ids, key } = request
      if (
        !Array.isArray(ids) ||
        !ids.length ||
        ids.length > BATCH_MAX ||
        !ids.every((id) => typeof id === 'string' && PREVIEW_ID.test(id)) ||
        new Set(ids).size !== ids.length ||
        typeof key !== 'string' ||
        !key ||
        key.length > 100
      )
        throw httpError(400, 'bad_request')
      await readBusyTimes(user, true)
      const results: SendResult[] = []
      for (const id of ids as string[]) {
        // A preview of another wearer, or one that no longer exists, is reported like a gone message.
        const result = await sendReply(user, id, key, false).catch((e: unknown) => {
          if (e instanceof HttpError && e.status === 404) return blocked('message_gone')
          throw e
        })
        results.push(result)
      }
      return results
    },

    // During a busy block "Later" means "after it": the message comes back when the block ends.
    // Outside a block there is nothing to wait for, so the message is dropped from the queue.
    async skip(token: string | null, messageId: number) {
      const user = userForDevice(token)
      const ctx = await calendarContext(user, false)
      // Record the block now: its end is what brings the message back.
      trackBusyBlock(user, ctx)
      const practice = db.get(`SELECT 1 FROM messages WHERE id = ? AND connection_id = '${PRACTICE}'`, messageId)
      const result = db.run(
        ctx.block && !practice
          ? "UPDATE messages SET status = 'deferred' WHERE id = ? AND user_id = ? AND status = 'pending'"
          : "UPDATE messages SET status = 'skipped', text = NULL WHERE id = ? AND user_id = ? AND status = 'pending'",
        messageId,
        user.id,
      )
      if (result.changes !== 1) throw httpError(404, 'message_gone')
      discardPreviews('message_id = ?', messageId)
    },

    // A focus session is a manual busy block during which the glasses also hold messages back.
    async setBusy(token: string | null, minutes: unknown, focus: unknown = false, taskId: unknown = null) {
      const user = userForDevice(token)
      if (
        typeof focus !== 'boolean' ||
        !(focus ? FOCUS_MINUTES : BUSY_MINUTES).includes(minutes) ||
        (taskId !== null && !(focus && Number.isSafeInteger(taskId)))
      )
        throw httpError(400, 'bad_request')
      if (taskId !== null && !db.get('SELECT 1 FROM tasks WHERE id = ? AND user_id = ?', taskId as number, user.id))
        throw httpError(404, 'not_found')
      const now = deps.now()
      const end = now + (minutes as number) * MIN
      // shortcut: two starts at the same moment from two devices can leave one focus event orphaned in the
      // calendar; the glasses send one action at a time, so serialize per user if several devices are supported.
      await endManualBlock(user, now)
      let eventId: string | null = null
      const google = focus && settingsOf(user).focusEvent ? googleTokenOf(user) : null
      if (google)
        try {
          eventId = await calendar.create(google, TEXT.focusEvent, now, end)
          busyCache.delete(user.id)
        } catch (e) {
          // Focus still starts: it protects the time in GlanceReply even when the calendar does not show it.
          log('focus_event_failed', { user: user.id, error: describeError(e) })
          addNotice(user.id, { kind: 'focus_calendar_failed' })
        }
      db.run(
        'INSERT INTO manual_busy (user_id, start_at, end_at, focus, task_id, event_id) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET start_at = excluded.start_at, end_at = excluded.end_at, focus = excluded.focus, task_id = excluded.task_id, event_id = excluded.event_id, counted = 0',
        user.id,
        now,
        end,
        focus ? 1 : 0,
        taskId as number | null,
        eventId,
      )
    },

    async clearBusy(token: string | null) {
      const user = userForDevice(token)
      const now = deps.now()
      await endManualBlock(user, now)
      db.run('UPDATE users SET block_end = ? WHERE id = ? AND block_end > ?', now, user.id, now)
    },

    addTask(auth: Auth, title: unknown, day: unknown, note: unknown): PlannedTask {
      const user = userFor(auth)
      const clean = typeof title === 'string' ? title.replace(/\s+/g, ' ').trim() : ''
      const text = typeof note === 'string' ? note.trim() : null
      const validDay = day === null || isCalendarDay(day)
      if (!clean || clean.length > TITLE_MAX || text === null || text.length > NOTE_MAX || !validDay)
        throw httpError(400, 'bad_request')
      if ((db.get<{ n: number }>('SELECT COUNT(*) AS n FROM tasks WHERE user_id = ?', user.id)?.n ?? 0) >= TASKS_MAX)
        throw httpError(409, 'too_many')
      const added = db.run(
        'INSERT INTO tasks (user_id, title, created, day, note) VALUES (?, ?, ?, ?, ?)',
        user.id,
        clean,
        deps.now(),
        day,
        text,
      )
      return { id: Number(added.lastInsertRowid), title: clean, day, note: text }
    },

    // Completing a task deletes it, from the Mini App or from the glasses. Nothing is kept about finished work.
    completeTask(auth: Auth, id: number) {
      const user = userFor(auth)
      db.run('DELETE FROM tasks WHERE id = ? AND user_id = ?', id, user.id)
    },

    dismissFollowUp(token: string | null, id: number) {
      const user = userForDevice(token)
      db.run('DELETE FROM followups WHERE id = ? AND user_id = ?', id, user.id)
    },

    ack(token: string | null, noticeId: string) {
      const user = userForDevice(token)
      db.run('DELETE FROM notices WHERE id = ? AND user_id = ?', noticeId, user.id)
    },

    async handleUpdate(update: Update) {
      if (update.pre_checkout_query) await checkout(update.pre_checkout_query)
      const payment = update.message?.successful_payment ?? update.business_message?.successful_payment
      if (payment) return applyPayment(payment)
      if (update.message) await greet(update.message)
      if (update.business_connection) applyConnection(update.business_connection)
      if (update.business_message) await receiveMessage(update.business_message)
      if (update.edited_business_message) applyEdit(update.edited_business_message)
      if (update.deleted_business_messages) applyDeletion(update.deleted_business_messages)
      if (update.callback_query?.data?.startsWith('s:')) await handleSlotPress(update.callback_query)
    },

    async me(initData: string): Promise<Me> {
      const user = userForMiniApp(initData)
      const settings = settingsOf(user)
      const token = googleTokenOf(user)
      let calendars: CalendarEntry[] = []
      if (token)
        calendars = await calendarList(user, token)
          .then((list) => list.map((c) => ({ id: c.id, name: c.name, selected: settings.calendars.includes(c.id) })))
          .catch(() => [])
      const ctx = await calendarContext(user, false)
      const telegramState = telegramStatus(latestConnection(user.id))
      const paired = !!db.get('SELECT 1 FROM devices WHERE user_id = ?', user.id)
      // Once done, setup stays done: disconnecting later shows the full page, not the steps again.
      const setup: SetupStep =
        user.onboarded || (paired && telegramState === 'connected') ? 'done' : paired ? 'telegram' : 'pair'
      if (setup === 'done' && !user.onboarded) db.run('UPDATE users SET onboarded = 1 WHERE id = ?', user.id)
      // The Mini App can be opened while the glasses are off, and the week must still include a session that ended.
      countFocus(user, ctx.now)
      return {
        setup,
        telegram: telegramState,
        calendar: token ? 'connected' : 'not_connected',
        calendars,
        settings,
        tasks: plannedTasks(user.id),
        today: {
          now: ctx.now,
          calendar: ctx.calendar,
          focus: focusOf(user.id, ctx.now),
          week: weekOf(user, ctx.now),
          bookings: bookingsOf(user.id, ctx.now),
          followUps: followUpsOf(user.id),
        },
      }
    },

    practice(initData: string) {
      addPractice(userForMiniApp(initData).id)
    },

    // Gives the Stars back. The pass stays active: the wearer returns the money, not the attention.
    async refund(token: string | null, passId: string) {
      const user = userForDevice(token)
      const pass = findPass(passId)
      if (pass?.user_id !== user.id || pass.state === 'offered') throw httpError(404, 'not_found')
      if (pass.state === 'refunded') return
      // Telegram refuses a second refund of the same charge, so a repeated press cannot pay back twice.
      const ok = pass.charge !== null && (await telegram.refund(pass.contact_id, pass.charge).catch(() => false))
      if (!ok) {
        log('urgent_refund_failed', { user: user.id })
        throw httpError(502, 'refund_failed')
      }
      // Taken off the day it was paid, so the week shows only Stars the wearer kept.
      if (db.run("UPDATE urgent SET state = 'refunded' WHERE id = ? AND state = 'paid'", pass.id).changes === 1)
        addToDay(user, pass.paid ?? deps.now(), { stars: -pass.price })
      db.run(
        "UPDATE notices SET payload = json_set(payload, '$.refunded', json('true')) WHERE user_id = ? AND json_extract(payload, '$.passId') = ?",
        user.id,
        pass.id,
      )
      log('urgent_refunded', { user: user.id, stars: pass.price })
    },

    updateSettings(auth: Auth, patch: unknown): Settings {
      const user = userFor(auth)
      // The phone page of the glasses app may switch Easy read, and nothing else. Call hours, calendars and the
      // Urgent price stay with the Mini App, which Telegram signs in: a device token is kept on the phone.
      const keys = patch && typeof patch === 'object' ? Object.keys(patch) : []
      if (!auth.initData && (keys.length !== 1 || keys[0] !== 'easyRead')) throw httpError(403, 'forbidden')
      const next = validateSettings(patch, settingsOf(user))
      if (!next) throw httpError(400, 'invalid_settings')
      saveSettings(user.id, next)
      busyCache.delete(user.id)
      return next
    },

    googleConnect(initData: string) {
      const user = userForMiniApp(initData)
      const state = newToken()
      db.run('INSERT INTO oauth (state, user_id, expires) VALUES (?, ?, ?)', state, user.id, deps.now() + PAIR_TTL)
      return { url: calendar.authUrl(state) }
    },

    async googleCallback(code: string, state: string): Promise<boolean> {
      const row = db.get<{ user_id: number }>(
        'SELECT user_id FROM oauth WHERE state = ? AND expires > ?',
        state,
        deps.now(),
      )
      db.run('DELETE FROM oauth WHERE state = ?', state)
      const user = row && userById(row.user_id)
      if (!user || !code) return false
      try {
        const token = await calendar.exchange(code)
        const list = await calendar.calendars(token).catch(() => [])
        const primary = list.find((c) => c.primary)
        const settings = settingsOf(user)
        const timeZone = primary && isTimeZone(primary.timeZone) ? primary.timeZone : settings.timeZone
        db.tx(() => {
          saveSettings(user.id, { ...settings, timeZone, calendars: [primary?.id ?? 'primary'] })
          db.run('UPDATE users SET google = ? WHERE id = ?', seal(deps.key, token), user.id)
        })
        busyCache.delete(user.id)
        log('calendar_connected', { user: user.id })
        return true
      } catch (e) {
        log('calendar_connect_failed', { user: user.id, error: describeError(e) })
        return false
      }
    },

    async disconnectCalendar(initData: string) {
      const user = userForMiniApp(initData)
      const token = googleTokenOf(user)
      if (token) await calendar.revoke(token).catch(() => undefined)
      db.tx(() => {
        db.run('UPDATE users SET google = NULL WHERE id = ?', user.id)
        saveSettings(user.id, { ...settingsOf(user), calendars: [] })
      })
      busyCache.delete(user.id)
    },

    disconnectTelegram(initData: string) {
      const user = userForMiniApp(initData)
      db.tx(() => {
        db.run('UPDATE connections SET active = 0 WHERE user_id = ?', user.id)
        db.run('DELETE FROM messages WHERE user_id = ?', user.id)
        db.run('DELETE FROM followups WHERE user_id = ?', user.id)
        db.run('DELETE FROM urgent WHERE user_id = ?', user.id)
        discardPreviews('user_id = ?', user.id)
      })
    },

    async deleteAccount(initData: string) {
      const user = userForMiniApp(initData)
      const token = googleTokenOf(user)
      if (token) await calendar.revoke(token).catch(() => undefined)
      db.tx(() => {
        for (const table of [
          'messages',
          'replies',
          'bookings',
          'notices',
          'connections',
          'devices',
          'oauth',
          'manual_busy',
          'tasks',
          'followups',
          'urgent',
          'focus_days',
        ])
          db.run(`DELETE FROM ${table} WHERE user_id = ?`, user.id)
        db.run('DELETE FROM users WHERE id = ?', user.id)
      })
      busyCache.delete(user.id)
      log('account_deleted', { user: user.id })
    },
  }
}
