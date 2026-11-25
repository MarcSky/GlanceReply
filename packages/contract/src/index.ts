export type Settings = {
  timeZone: string
  dayStart: string
  dayEnd: string
  callMinutes: number
  bufferMinutes: number
  tzSuffix: boolean
  calendars: string[]
  // Weekdays on which call times are offered. 0 is Sunday.
  workDays: number[]
  // A daily break in which no call time is offered. Both are empty when there is no break.
  breakStart: string
  breakEnd: string
  // Also put focus sessions into Google Calendar, as a busy event with a generic title.
  focusEvent: boolean
  // Stars a contact pays to get through during a busy block. 0 is off.
  urgentPrice: UrgentPrice
  easyRead: boolean
}

export type UrgentPrice = 0 | 5 | 10 | 25

export type SettingsPatch = Partial<Settings>

export type CalendarState =
  | { status: 'busy'; until: number; next: number | null; manual: boolean }
  | { status: 'free'; next: number | null }
  | { status: 'not_connected' }
  | { status: 'unavailable' }

export type BusyMinutes = 30 | 45 | 60

export type FocusMinutes = 25 | 50 | 90

export type BusyRequest =
  | { minutes: BusyMinutes; focus?: false }
  | { minutes: FocusMinutes; focus: true; taskId?: number | null }

// A task is a line of text. Completing it deletes it.
export type Task = { id: number; title: string }

// A task as the Mini App plans it. `day` is a date (YYYY-MM-DD) in the wearer's time zone, or null for any day.
// `note` is the wearer's own text, read on the glasses during a focus session on this task.
export type PlannedTask = Task & { day: string | null; note: string }

// `note` is the note of the task in focus, or null when there is nothing to read.
export type Focus = { until: number; task: string | null; note: string | null }

// A contact the wearer promised to answer later.
export type FollowUp = { id: number; contact: string }

export type TelegramStatus = 'connected' | 'not_connected' | 'no_reply_right'

export type OptionId = 'offer' | 'after' | 'busy' | 'now' | 'not_today' | 'later_reply'

export type ReplyOption = { id: OptionId; label: string }

export type InboxMessage = {
  id: number
  contact: string
  text: string
  received: number
  edited: number | null
  answerable: boolean
  options: ReplyOption[]
  // Created by GlanceReply so the wearer can try the reply flow. Its reply is sent nowhere.
  practice: boolean
  // The contact paid to get through during this busy block.
  urgent: boolean
}

export type Booking = { id: string; contact: string; start: number; end: number }

export type Notice =
  | { id: string; kind: 'booked'; contact: string; start: number; local: boolean }
  | { id: string; kind: 'late_calendar_failed'; contact: string }
  | {
      id: string
      kind: 'meeting_over'
      bookings: { contact: string; start: number }[]
      promised: string[]
      focus: boolean
      // The task of the focus session that just ended, if it still exists.
      task: Task | null
      // Replies sent from the glasses during the block, and Stars received for urgent passes.
      replies: number
      stars: number
    }
  | { id: string; kind: 'urgent'; passId: string; contact: string; stars: number; refunded: boolean }
  | { id: string; kind: 'focus_calendar_failed' }

export type ReadyState = {
  status: 'ready'
  now: number
  timeZone: string
  calendar: CalendarState
  // The running focus session. While it is set, the glasses hold messages and notices back.
  focus: Focus | null
  telegram: TelegramStatus
  easyRead: boolean
  inbox: InboxMessage[]
  bookings: Booking[]
  notices: Notice[]
  // Only the tasks that are due: planned for today or earlier, or for any day.
  tasks: Task[]
  followUps: FollowUp[]
}

export type State = { status: 'pairing'; expires: number } | ReadyState

export type PairStart = { token: string; code: string; expires: number }

export type PairConfirm = { code: string }

export type PreviewRequest = { messageId: number; option: OptionId } | { bookingId: string }

export type Preview = {
  id: string
  messageId: number | null
  bookingId: string | null
  contact: string
  text: string
  slots: string[]
  created: number
  // Stars asked by the Urgent button this reply will carry, or null for no button.
  urgent: number | null
}

export type SendRequest = { key: string }

export type BlockReason =
  | 'not_connected'
  | 'no_reply_right'
  | 'window_expired'
  | 'message_gone'
  | 'message_changed'
  | 'calendar_changed'

export type SendResult =
  | { result: 'sent' }
  | { result: 'failed' }
  | { result: 'unknown' }
  | { result: 'changed'; preview: Preview }
  | { result: 'blocked'; reason: BlockReason }

export type CalendarEntry = { id: string; name: string; selected: boolean }

// The rest of today for the Mini App: anonymous busy blocks and the free windows inside working hours.
export type TimelineEntry = { start: number; end: number; kind: 'busy' | 'free' }

export type Today = {
  now: number
  calendar: CalendarState
  focus: Focus | null
  timeline: TimelineEntry[]
  bookings: Booking[]
  followUps: FollowUp[]
  waiting: number
}

export type SetupStep = 'pair' | 'telegram' | 'done'

export type Me = {
  setup: SetupStep
  telegram: TelegramStatus
  calendar: 'connected' | 'not_connected'
  calendars: CalendarEntry[]
  settings: Settings
  tasks: PlannedTask[]
  today: Today
}

export type GoogleConnect = { url: string }

export type ErrorCode =
  | 'bad_request'
  | 'unauthorized'
  | 'pairing_expired'
  | 'bad_code'
  | 'locked'
  | 'not_found'
  | 'message_gone'
  | 'option_unavailable'
  | 'no_slot'
  | 'invalid_settings'
  | 'too_many'
  | 'refund_failed'
  | 'internal'

export type ErrorBody = { error: ErrorCode; detail?: string }
