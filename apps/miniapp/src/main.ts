import type { ErrorBody, GoogleConnect, Me, SettingsPatch, UrgentPrice } from '@glancereply/contract'
import { type Bucket, bucketOf, dateLabel, planDays } from './days.ts'

type WebApp = {
  initData: string
  ready(): void
  expand(): void
  openLink(url: string): void
  showConfirm(message: string, callback: (ok: boolean) => void): void
}

const tg = (window as { Telegram?: { WebApp: WebApp } }).Telegram?.WebApp
const API = String(import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '')
const app = document.getElementById('app') as HTMLElement
const heading = document.getElementById('title') as HTMLElement
const tabs = document.getElementById('tabs') as HTMLElement
const toast = document.getElementById('toast') as HTMLElement

const ERRORS: Record<string, string> = {
  bad_code: 'Wrong or expired code.',
  locked: 'Too many attempts. Try again in 15 minutes.',
  invalid_settings:
    'Check the values: the day and the break must start before they end, call 10–180 min, gap 0–60 min, at least one day with calls.',
  too_many: 'Too many tasks. Finish one first.',
  unauthorized: 'Open this page from the GlanceReply bot in Telegram.',
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(API + path, {
    method,
    headers: { authorization: `tma ${tg?.initData ?? ''}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const json = (await r.json().catch(() => ({}))) as T & Partial<ErrorBody>
  if (!r.ok) throw new Error(ERRORS[json.error ?? ''] ?? 'Something went wrong. Try again.')
  return json
}

function say(text: string) {
  toast.textContent = text
  setTimeout(() => {
    if (toast.textContent === text) toast.textContent = ''
  }, 4000)
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: (Node | string | null)[]
): HTMLElementTagNameMap[K] {
  const e = Object.assign(document.createElement(tag), props)
  e.append(...children.filter((c): c is Node | string => c !== null))
  return e
}

const confirm = (message: string) =>
  new Promise<boolean>((ok) => (tg ? tg.showConfirm(message, ok) : ok(window.confirm(message))))

const field = (text: string, input: HTMLElement) => el('label', {}, text, input)

async function act(fn: () => Promise<unknown>, done: string) {
  try {
    await fn()
    say(done)
    await load()
  } catch (e) {
    say(e instanceof Error ? e.message : String(e))
  }
}

function todaySection(me: Me) {
  const today = me.today
  const zone = { hourCycle: 'h23', timeZone: me.settings.timeZone } as const
  const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', ...zone })
  const dayClock = new Intl.DateTimeFormat('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', ...zone })
  const hm = (t: number) => clock.format(t)
  const cal = today.calendar
  const status = today.focus
    ? `Focus till ${hm(today.focus.until)}${today.focus.task ? `: ${today.focus.task}` : ''}`
    : cal.status === 'busy'
      ? `Busy till ${hm(cal.until)}`
      : cal.status === 'free'
        ? 'Free now'
        : cal.status === 'unavailable'
          ? 'The calendar cannot be read right now, so free time is unknown.'
          : 'No calendar connected. Only calls booked in GlanceReply are known.'
  const line = (text: string) => el('p', { className: 'line' }, text)
  const day = planDays(me.today.now, me.settings.timeZone)[0]?.value ?? ''
  const due = me.tasks.filter((task) => task.day !== null && bucketOf(task.day, day) === 'today').length
  return el(
    'section',
    {},
    el('h2', {}, 'Today'),
    el('p', { className: today.focus || cal.status === 'busy' || cal.status === 'free' ? 'pill' : 'hint' }, status),
    ...today.timeline.map((e) => line(`${hm(e.start)}–${hm(e.end)}  ${e.kind === 'busy' ? 'Busy' : 'Free'}`)),
    ...today.bookings.map((b) => line(`${dayClock.format(b.start)}  Call: ${b.contact}`)),
    today.followUps.length ? line(`Reply to: ${today.followUps.map((f) => f.contact).join(', ')}`) : null,
    today.waiting ? line(`Messages waiting on the glasses: ${today.waiting}`) : null,
    due ? line(`Tasks for today: ${due}`) : null,
  )
}

type Choice = { value: string; label: string; checked: boolean }

// A row of pills over real radio buttons or checkboxes, so the keyboard and screen readers work as usual.
function chips(type: 'radio' | 'checkbox', name: string, label: string, choices: Choice[], className = 'chips') {
  return el(
    'div',
    { className, role: 'group', ariaLabel: label },
    ...choices.map((c) =>
      el(
        'label',
        { className: 'chip' },
        el('input', { type, name, value: c.value, checked: c.checked }),
        el('span', {}, c.label),
      ),
    ),
  )
}

const checkedIn = (group: HTMLElement) =>
  [...group.querySelectorAll<HTMLInputElement>('input:checked')].map((input) => input.value)

// The page is drawn again when the wearer comes back from another app, for example after copying a note there.
// The half-written task is kept here so that it survives. `day` is an index into planDays, which stays right
// after midnight; ANY_DAY is past the end.
const ANY_DAY = 7
const draft = { title: '', day: 0, note: '' }

let bucket: Bucket = 'today'

function tasksPage(me: Me) {
  const days = planDays(me.today.now, me.settings.timeZone)
  const today = days[0]?.value ?? ''
  const title = el('input', {
    maxLength: 60,
    placeholder: 'What needs doing?',
    autocomplete: 'off',
    value: draft.title,
    ariaLabel: 'Task',
  })
  title.oninput = () => {
    draft.title = title.value
  }
  const note = el('textarea', {
    maxLength: 2000,
    rows: 4,
    value: draft.note,
    placeholder: 'Steps, an outline, what to say.',
    ariaLabel: 'Note',
  })
  note.oninput = () => {
    draft.note = note.value
  }
  const day = chips(
    'radio',
    'task-day',
    'Day',
    [...days, { label: 'Any day' }].map((d, i) => ({ value: String(i), label: d.label, checked: i === draft.day })),
  )
  day.onchange = () => {
    draft.day = Number(checkedIn(day)[0] ?? ANY_DAY)
  }
  const dayName = (value: string) => days.find((d) => d.value === value)?.label ?? dateLabel.format(Date.parse(value))
  const add = () => {
    if (!title.value.trim()) return title.focus()
    void act(async () => {
      const planned = days[draft.day]?.value ?? null
      await call('POST', '/tasks', { title: title.value, day: planned, note: note.value })
      bucket = bucketOf(planned, today)
      draft.title = ''
      draft.note = ''
    }, 'Task added.')
  }
  title.onkeydown = (event) => {
    if (event.key === 'Enter') add()
  }
  let group = ''
  const rows = me.tasks
    .filter((task) => bucketOf(task.day, today) === bucket)
    .flatMap((task) => {
      // Only upcoming tasks are spread over several days.
      const name = bucket === 'upcoming' && task.day ? dayName(task.day) : group
      const head = name === group ? [] : [el('h3', {}, name)]
      group = name
      return [
        ...head,
        el(
          'div',
          { className: 'row task' },
          task.note
            ? el('details', {}, el('summary', {}, task.title), el('p', { className: 'hint note' }, task.note))
            : el('span', {}, task.title),
          el('button', {
            className: 'secondary',
            textContent: 'Done',
            ariaLabel: `Done: ${task.title}`,
            onclick: () => void act(() => call('DELETE', `/tasks/${task.id}`), 'Done.'),
          }),
        ),
      ]
    })
  const count = (b: Bucket) => me.tasks.filter((task) => bucketOf(task.day, today) === b).length
  const filter = chips(
    'radio',
    'task-list',
    'Tasks to show',
    (
      [
        ['today', 'Today'],
        ['upcoming', 'Upcoming'],
        ['any', 'Any day'],
      ] as const
    ).map(([value, label]) => ({ value, label: `${label} ${count(value)}`, checked: value === bucket })),
    'chips seg',
  )
  filter.onchange = () => {
    bucket = (checkedIn(filter)[0] ?? 'today') as Bucket
    show(me)
    // Drawing the page again drops the keyboard focus; put it back on the choice just made.
    app.querySelector<HTMLInputElement>('input[name=task-list]:checked')?.focus()
  }
  return [
    filter,
    el(
      'section',
      {},
      ...rows,
      rows.length
        ? null
        : el('p', { className: 'hint' }, bucket === 'today' ? 'Nothing planned for today.' : 'Nothing here.'),
    ),
    el(
      'section',
      {},
      el('h2', {}, 'New task'),
      el(
        'p',
        { className: 'hint' },
        'Pick the day. From that day on, the glasses offer the task when you start Focus. A task you did not finish stays on the Today list.',
      ),
      el('div', { className: 'row task' }, title, el('button', { textContent: 'Add', onclick: add })),
      day,
      el(
        'details',
        { open: draft.note !== '' },
        el('summary', {}, 'Add a note to read on the glasses'),
        el('p', { className: 'hint' }, 'During Focus on this task, pick "Read note" on the glasses.'),
        note,
      ),
    ),
  ]
}

function telegramSection(me: Me) {
  const status =
    me.telegram === 'connected'
      ? 'Connected. GlanceReply can read and answer the chats you allowed.'
      : me.telegram === 'no_reply_right'
        ? 'Connected without permission to reply. In Telegram Business → Chatbots, allow the bot to reply to messages.'
        : 'Not connected. In Telegram: Settings → Telegram Business → Chatbots, add this bot and choose the chats it may access.'
  return el(
    'section',
    {},
    el('h2', {}, 'Telegram'),
    el('p', { className: 'hint' }, status),
    me.telegram === 'not_connected'
      ? null
      : el('button', {
          className: 'danger',
          textContent: 'Stop reading my chats',
          onclick: () =>
            void act(
              () => call('DELETE', '/integrations/telegram'),
              'Stopped. Also remove the bot in Telegram Business → Chatbots.',
            ),
        }),
  )
}

const PRACTICE_SENT = 'A practice message is on your glasses. Reply to it with two taps.'

function pairSection(first: boolean) {
  const input = el('input', { inputMode: 'numeric', maxLength: 6, placeholder: '6-digit code', autocomplete: 'off' })
  // A wrong attempt counts toward the lockout, so the same code is never sent twice in a row.
  let submitted = ''
  const pair = () => {
    const code = input.value.trim()
    if (code === submitted) return
    submitted = code
    void act(
      () => call('POST', '/pair/confirm', { code, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
      first ? `Glasses paired. ${PRACTICE_SENT}` : 'Glasses paired.',
    )
  }
  input.oninput = () => {
    if (/^\d{6}$/.test(input.value.trim())) pair()
  }
  if (first) queueMicrotask(() => input.focus())
  return el(
    'section',
    {},
    el('h2', {}, 'Glasses'),
    el('p', { className: 'hint' }, 'Open GlanceReply on your G2 and enter the code it shows.'),
    el('div', { className: 'row' }, input, el('button', { textContent: 'Pair', onclick: pair })),
    first
      ? null
      : el('button', {
          className: 'secondary',
          textContent: 'Send a practice message to the glasses',
          onclick: () => void act(() => call('POST', '/practice'), PRACTICE_SENT),
        }),
  )
}

function telegramStep(me: Me) {
  return el(
    'section',
    {},
    el('h2', {}, 'Telegram'),
    el(
      'p',
      { className: 'hint' },
      me.telegram === 'no_reply_right'
        ? 'Almost there. In Telegram Business → Chatbots, turn on "Reply to messages" for this bot.'
        : 'In Telegram open Settings → Telegram Business → Chatbots, add this bot and pick the chats it may answer. Then come back here.',
    ),
    el('button', {
      textContent: 'Check',
      onclick: () =>
        void load().then((next) => {
          if (next?.setup !== 'done') say('Not connected yet.')
        }),
    }),
  )
}

const STEPS = { pair: 1, telegram: 2 } as const

function setupPage(me: Me & { setup: 'pair' | 'telegram' }) {
  return [
    el('p', { className: 'hint' }, `Step ${STEPS[me.setup]} of 2`),
    me.setup === 'pair' ? pairSection(true) : telegramStep(me),
  ]
}

const DISMISSED = 'calendar-suggestion-dismissed'
const storage = {
  get: (key: string) => {
    try {
      return localStorage.getItem(key)
    } catch {
      return null
    }
  },
  set: (key: string, value: string) => {
    try {
      localStorage.setItem(key, value)
    } catch {
      return
    }
  },
}

const LINK_HINT =
  'Works once, for 10 minutes. Do not share it: whoever opens it connects their calendar to your account.'

// Safari (Telegram on iOS and macOS) lets a tap write to the clipboard only synchronously. Handing ClipboardItem
// a promise keeps the tap's permission while the link loads. Other browsers fall back to writeText.
async function copyLink(link: Promise<string>) {
  if (typeof ClipboardItem !== 'undefined') {
    const blob = link.then((url) => new Blob([url], { type: 'text/plain' }))
    if (
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]).then(
        () => true,
        () => false,
      )
    )
      return true
  }
  const url = await link
  return navigator.clipboard.writeText(url).then(
    () => true,
    () => false,
  )
}

function copyLinkButton() {
  const box = el('div')
  const button = el('button', {
    className: 'secondary',
    textContent: 'Copy connect link',
    onclick: () => {
      const link = call<GoogleConnect>('POST', '/google/connect').then(({ url }) => url)
      void copyLink(link)
        .then(async (copied) => {
          if (copied) return say(`Link copied. ${LINK_HINT}`)
          const input = el('input', { value: await link, readOnly: true, onfocus: () => input.select() })
          box.replaceChildren(button, input, el('p', { className: 'hint' }, `Copy this link. ${LINK_HINT}`))
        })
        .catch((e: Error) => say(e.message))
    },
  })
  box.append(button)
  return box
}

function calendarSection(me: Me, suggest = false) {
  if (me.calendar === 'not_connected')
    return el(
      'section',
      {},
      el('h2', {}, suggest ? 'Next: your calendar' : 'Google Calendar'),
      el(
        'p',
        { className: 'hint' },
        suggest
          ? 'Connect Google Calendar and your replies carry times that are really free. Until then, set Busy on the glasses when a meeting starts.'
          : 'Not connected. Without it, replies carry times only while you set Busy on the glasses, and calls are saved in GlanceReply only.',
      ),
      el('button', {
        textContent: 'Connect Google Calendar',
        onclick: () =>
          void call<GoogleConnect>('POST', '/google/connect')
            .then(({ url }) => (tg ? tg.openLink(url) : window.open(url, '_blank')))
            .catch((e: Error) => say(e.message)),
      }),
      copyLinkButton(),
      suggest
        ? el('button', {
            className: 'secondary',
            textContent: 'Not now',
            onclick: () => {
              storage.set(DISMISSED, '1')
              void load()
            },
          })
        : null,
    )
  return el(
    'section',
    {},
    el('h2', {}, 'Google Calendar'),
    el(
      'p',
      { className: 'hint' },
      'Connected. GlanceReply reads only busy and free times, and adds calls people book. Tick the calendars that make you busy.',
    ),
    ...me.calendars.map((c) =>
      field(c.name, el('input', { type: 'checkbox', checked: c.selected, name: 'calendar', value: c.id })),
    ),
    field(
      'Show focus sessions in the calendar as "Focus time"',
      el('input', { type: 'checkbox', checked: me.settings.focusEvent, name: 'focus-event' }),
    ),
    el('button', {
      className: 'danger',
      textContent: 'Disconnect calendar',
      onclick: () => void act(() => call('DELETE', '/integrations/calendar'), 'Calendar disconnected.'),
    }),
  )
}

const WEEK = [
  [1, 'Mon'],
  [2, 'Tue'],
  [3, 'Wed'],
  [4, 'Thu'],
  [5, 'Fri'],
  [6, 'Sat'],
  [0, 'Sun'],
] as const

const save = (patch: SettingsPatch) => void act(() => call('PATCH', '/settings', patch), 'Saved.')

function callTimesSection(me: Me) {
  const s = me.settings
  const time = (value: string, label: string) => el('input', { type: 'time', value, ariaLabel: label })
  const minutes = (value: number, min: number, max: number) =>
    el('input', { type: 'number', min: String(min), max: String(max), step: '5', value: String(value) })
  const days = chips(
    'checkbox',
    'work-day',
    'Days with calls',
    WEEK.map(([day, label]) => ({ value: String(day), label, checked: s.workDays.includes(day) })),
    'chips week',
  )
  const dayStart = time(s.dayStart, 'Day starts')
  const dayEnd = time(s.dayEnd, 'Day ends')
  const breakStart = time(s.breakStart, 'Break starts')
  const breakEnd = time(s.breakEnd, 'Break ends')
  const callMinutes = minutes(s.callMinutes, 10, 180)
  const bufferMinutes = minutes(s.bufferMinutes, 0, 60)
  const timeZone = el('input', { value: s.timeZone, autocomplete: 'off' })
  const tzSuffix = el('input', { type: 'checkbox', checked: s.tzSuffix })
  const span = (label: string, from: HTMLElement, to: HTMLElement) =>
    el('div', { className: 'field' }, el('span', {}, label), el('span', { className: 'pair' }, from, '–', to))
  return el(
    'section',
    {},
    el('h2', {}, 'Call times'),
    el('p', { className: 'hint' }, 'A reply offers a call only on these days and inside these hours.'),
    days,
    span('Hours', dayStart, dayEnd),
    span('Break', breakStart, breakEnd),
    el('p', { className: 'hint' }, 'No call is offered during the break. Leave both empty for none.'),
    field('Call length, min', callMinutes),
    field('Gap between meetings, min', bufferMinutes),
    field('Time zone', timeZone),
    field('Add the time zone to times, as in "15:30 (GMT+4)"', tzSuffix),
    el('button', {
      textContent: 'Save',
      onclick: () => {
        const patch: SettingsPatch = {
          timeZone: timeZone.value.trim(),
          dayStart: dayStart.value,
          dayEnd: dayEnd.value,
          callMinutes: Number(callMinutes.value),
          bufferMinutes: Number(bufferMinutes.value),
          tzSuffix: tzSuffix.checked,
          workDays: checkedIn(days).map(Number),
          breakStart: breakStart.value,
          breakEnd: breakEnd.value,
        }
        // Present only while Google Calendar is connected (see calendarSection).
        const calendars = [...app.querySelectorAll<HTMLInputElement>('input[name=calendar]')]
        if (calendars.length) patch.calendars = calendars.filter((box) => box.checked).map((box) => box.value)
        const focusEvent = app.querySelector<HTMLInputElement>('input[name=focus-event]')
        if (focusEvent) patch.focusEvent = focusEvent.checked
        save(patch)
      },
    }),
  )
}

function readingPage(me: Me) {
  const easyRead = el('input', { type: 'checkbox', checked: me.settings.easyRead })
  easyRead.onchange = () => save({ easyRead: easyRead.checked })
  const item = (name: string, text: string) => el('p', { className: 'line' }, el('b', {}, name), ` ${text}`)
  return [
    el(
      'section',
      {},
      el('h2', {}, 'Easy read'),
      field('Short lines on the glasses', easyRead),
      el(
        'p',
        { className: 'hint' },
        'Text comes in lines of about four words, which are easier to read with dyslexia (Schneps et al., 2013). It does not make reading faster.',
      ),
    ),
    el(
      'section',
      {},
      el('h2', {}, 'What you can read'),
      item('Messages.', 'A long one comes page by page. Pick More to go on.'),
      item('Task notes.', 'Add a note to a task. During Focus on it, pick Read note.'),
      item(
        'Any text.',
        'In the Even Realities app, open GlanceReply and paste the text there. It stays on your phone.',
      ),
    ),
  ]
}

function urgentSection(me: Me) {
  const price = chips(
    'radio',
    'urgent-price',
    'Urgent price',
    ([0, 5, 10, 25] as const).map((stars) => ({
      value: String(stars),
      label: stars ? `${stars} ⭐` : 'Off',
      checked: me.settings.urgentPrice === stars,
    })),
  )
  price.onchange = () => save({ urgentPrice: Number(checkedIn(price)[0]) as UrgentPrice })
  return el(
    'section',
    {},
    el('h2', {}, 'Urgent'),
    el(
      'p',
      { className: 'hint' },
      'While you are busy, your replies carry an Urgent button. A contact who pays gets through at once, even during Focus. You can give the Stars back from the glasses.',
    ),
    price,
  )
}

function accountSection() {
  return el(
    'section',
    {},
    el('h2', {}, 'Account'),
    el('button', {
      className: 'danger',
      textContent: 'Delete my GlanceReply data',
      onclick: () =>
        void confirm(
          'Delete all GlanceReply data and unpair your glasses? Calls already added to your calendar stay there.',
        ).then((yes) => {
          if (yes) void act(() => call('DELETE', '/account'), 'All GlanceReply data deleted.')
        }),
    }),
  )
}

// Icons are static markup set with innerHTML; no user data goes into them.
const TABS = {
  today: ['Today', '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'],
  tasks: ['Tasks', '<path d="m8 12 3 3 6-7"/><rect x="3" y="3" width="18" height="18" rx="4"/>'],
  calendar: ['Calendar', '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>'],
  reading: ['Reading', '<path d="M4 6h11M4 12h16M4 18h8"/>'],
  more: ['More', '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>'],
} as const

type Route = keyof typeof TABS

let route: Route = 'today'
let last: Me | null = null

function open(next: Route) {
  route = next
  if (last) show(last)
  window.scrollTo(0, 0)
}

function todayPage(me: Me) {
  if (me.setup !== 'done') return setupPage({ ...me, setup: me.setup })
  const suggest = me.calendar === 'not_connected' && storage.get(DISMISSED) !== '1'
  return [suggest ? calendarSection(me, true) : null, todaySection(me)]
}

const PAGES: Record<Route, (me: Me) => (HTMLElement | null)[]> = {
  today: todayPage,
  tasks: tasksPage,
  calendar: (me) => [calendarSection(me), callTimesSection(me)],
  reading: readingPage,
  more: (me) => [urgentSection(me), pairSection(false), telegramSection(me), accountSection()],
}

function show(me: Me) {
  last = me
  // The setup steps have no tabs, and deleting the account leads back to them.
  const setup = me.setup !== 'done'
  if (setup) route = 'today'
  heading.textContent = route === 'today' ? 'GlanceReply' : TABS[route][0]
  tabs.replaceChildren(
    ...(setup ? [] : (Object.keys(TABS) as Route[])).map((to) => {
      const [label, icon] = TABS[to]
      const tab = el('button', { type: 'button', onclick: () => open(to) })
      tab.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>`
      tab.append(label)
      if (to === route) tab.setAttribute('aria-current', 'page')
      return tab
    }),
  )
  app.replaceChildren(...PAGES[route](me).filter((node): node is HTMLElement => node !== null))
}

async function load(): Promise<Me | null> {
  try {
    const me = await call<Me>('GET', '/me')
    show(me)
    return me
  } catch (e) {
    app.replaceChildren(el('p', { className: 'hint' }, e instanceof Error ? e.message : String(e)))
    return null
  }
}

tg?.ready()
tg?.expand()
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void load()
})
void load()
