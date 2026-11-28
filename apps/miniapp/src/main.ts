import type { ErrorBody, GoogleConnect, Me, SettingsPatch, UrgentPrice } from '@glancereply/contract'
// The parts this page shares with the phone page of the glasses app: the focus week, the Easy read cards
// and the styles. They live with the glasses app, which owns how text is broken into lines on the lens.
import '../../glasses/src/kit.css'
import { el, focusWeek, say, TASK_TITLE_MAX, textSection, weekSection } from '../../glasses/src/kit.ts'
import { type Bucket, bucketOf, dateLabel, greeting, planDays } from './days.ts'
import { changed } from './sync.ts'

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

const ERRORS: Record<string, string> = {
  bad_code: 'Wrong or expired code.',
  locked: 'Too many attempts. Try again in 15 minutes.',
  invalid_settings: 'Check the hours, call length (10–180) and gap (0–60).',
  too_many: 'Too many tasks.',
  unauthorized: 'Open from the bot in Telegram.',
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(API + path, {
    method,
    headers: { authorization: `tma ${tg?.initData ?? ''}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    // Without a limit, one hung request would stop the polling below for good.
    signal: AbortSignal.timeout(15_000),
  })
  const json = (await r.json().catch(() => ({}))) as T & Partial<ErrorBody>
  if (!r.ok) throw new Error(ERRORS[json.error ?? ''] ?? 'Something went wrong. Try again.')
  return json
}

const confirm = (message: string) =>
  new Promise<boolean>((ok) => (tg ? tg.showConfirm(message, ok) : ok(window.confirm(message))))

const field = (text: string, input: HTMLElement) => el('label', {}, text, input)

async function act(fn: () => Promise<unknown>, done: string) {
  try {
    await fn()
    if (done) say(done)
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
      : null
  const line = (text: string) => el('p', { className: 'line' }, text)
  const day = planDays(me.today.now, me.settings.timeZone)[0]?.value ?? ''
  const due = me.tasks.filter((task) => task.day !== null && bucketOf(task.day, day) === 'today').length
  const lines = [
    ...today.bookings.map((b) => line(`${dayClock.format(b.start)}  Call: ${b.contact}`)),
    today.followUps.length ? line(`Reply to: ${today.followUps.map((f) => f.contact).join(', ')}`) : null,
    due ? line(`Tasks for today: ${due}`) : null,
  ].filter((l) => l !== null)
  if (!status && !lines.length) return null
  return el('section', {}, el('h2', {}, 'Today'), status ? el('p', { className: 'pill' }, status) : null, ...lines)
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
    maxLength: TASK_TITLE_MAX,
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
    }, 'Task added')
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
            className: 'secondary icon',
            textContent: '✓',
            title: 'Done',
            ariaLabel: `Done: ${task.title}`,
            onclick: () => void act(() => call('DELETE', `/tasks/${task.id}`), 'Done ✓'),
          }),
          // Same request as Done (nothing is kept about either), but a delete cannot be undone, so it asks first.
          el('button', {
            className: 'danger icon',
            textContent: '🗑',
            title: 'Delete',
            ariaLabel: `Delete: ${task.title}`,
            onclick: () =>
              void confirm(`Delete "${task.title}"?`).then((yes) => {
                if (yes) void act(() => call('DELETE', `/tasks/${task.id}`), 'Task deleted')
              }),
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
    el('section', {}, ...rows, rows.length ? null : el('p', { className: 'hint' }, 'No tasks')),
    el(
      'section',
      {},
      el('h2', {}, 'New task'),
      el(
        'div',
        { className: 'row task' },
        title,
        el('button', { className: 'icon', textContent: '+', title: 'Add task', ariaLabel: 'Add task', onclick: add }),
      ),
      day,
      el('details', { open: draft.note !== '' }, el('summary', {}, '+ Note'), note),
    ),
  ]
}

// Where the bot is added and allowed to reply. It lives in Telegram's own settings, which no link can open.
const CHATBOTS = 'Settings → Telegram Business → Chatbots'

function telegramSection(me: Me) {
  const [status, fix] =
    me.telegram === 'connected'
      ? ['✓ Connected', null]
      : me.telegram === 'no_reply_right'
        ? ['Cannot reply', `${CHATBOTS} → Reply to messages`]
        : ['Not connected', `${CHATBOTS} → add this bot`]
  return el(
    'section',
    {},
    el('h2', {}, 'Telegram'),
    el('p', { className: 'pill' }, status),
    fix ? el('p', { className: 'line' }, fix) : null,
    me.telegram === 'not_connected'
      ? null
      : el('button', {
          className: 'danger',
          // Says what it stops, in the words of the worry it answers.
          textContent: 'Stop reading my chats',
          onclick: () =>
            void act(() => call('DELETE', '/integrations/telegram'), `Stopped. Remove the bot in ${CHATBOTS}`),
        }),
  )
}

const PRACTICE_SENT = 'Practice message sent'

function pairSection(first: boolean) {
  const input = el('input', {
    inputMode: 'numeric',
    maxLength: 6,
    placeholder: 'Code from the glasses',
    autocomplete: 'off',
  })
  // A wrong attempt counts toward the lockout, so the same code is never sent twice in a row.
  let submitted = ''
  const pair = () => {
    const code = input.value.trim()
    if (code === submitted) return
    submitted = code
    void act(
      () => call('POST', '/pair/confirm', { code, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
      first ? `Glasses paired. ${PRACTICE_SENT}` : 'Glasses paired',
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
    el(
      'div',
      { className: 'row' },
      input,
      el('button', { className: 'icon', textContent: '→', title: 'Pair', ariaLabel: 'Pair', onclick: pair }),
    ),
    first
      ? null
      : el('button', {
          className: 'secondary',
          textContent: '📨 Practice message',
          onclick: () => void act(() => call('POST', '/practice'), PRACTICE_SENT),
        }),
  )
}

function telegramStep(me: Me) {
  return el(
    'section',
    {},
    el('h2', {}, 'Telegram'),
    me.telegram === 'no_reply_right'
      ? el('p', { className: 'line' }, `${CHATBOTS} → Reply to messages`)
      : el('ol', {}, el('li', {}, CHATBOTS), el('li', {}, 'Add this bot'), el('li', {}, 'Pick chats, allow replies')),
    el('button', {
      textContent: '↻ Check',
      onclick: () =>
        void load().then((next) => {
          if (next?.setup !== 'done') say('Not connected yet')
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

// Whoever opens the link connects their calendar to this account, so the warning stays.
const LINK_HINT = 'One use, 10 min. Do not share.'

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
    textContent: '📋 Copy link',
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
      el('h2', {}, 'Google Calendar'),
      // The one line kept at the moment of consent: what is read, and what is written.
      el('p', { className: 'hint' }, 'Reads only busy and free times. Adds only the calls people book.'),
      el('button', {
        textContent: 'Connect',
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
  const boxes: HTMLInputElement[] = []
  const rows = me.calendars.map((c) => {
    const box = el('input', { type: 'checkbox', checked: c.selected, value: c.id })
    box.onchange = () => save({ calendars: boxes.filter((b) => b.checked).map((b) => b.value) }, '')
    boxes.push(box)
    return field(c.name, box)
  })
  const focusEvent = el('input', { type: 'checkbox', checked: me.settings.focusEvent })
  focusEvent.onchange = () => save({ focusEvent: focusEvent.checked }, '')
  return el(
    'section',
    {},
    el('h2', {}, 'Google Calendar'),
    el('p', { className: 'pill' }, '✓ Connected'),
    el('h3', {}, 'Count as busy'),
    ...rows,
    field('Add focus sessions to the calendar', focusEvent),
    el('button', {
      className: 'danger',
      textContent: 'Disconnect',
      onclick: () => void act(() => call('DELETE', '/integrations/calendar'), 'Calendar disconnected'),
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

// A switch that saves on tap shows its new state itself, so it passes no message.
const save = (patch: SettingsPatch, done = 'Saved') => void act(() => call('PATCH', '/settings', patch), done)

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
    days,
    span('Hours', dayStart, dayEnd),
    span('Break, no calls', breakStart, breakEnd),
    field('Call length, min', callMinutes),
    field('Gap between meetings, min', bufferMinutes),
    field('Time zone', timeZone),
    field('Show zone: 15:30 (GMT+4)', tzSuffix),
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
        save(patch)
      },
    }),
  )
}

function readingPage(me: Me) {
  const section = textSection(me.settings.easyRead, (easyRead) => save({ easyRead }, ''))
  section.append(
    el(
      'p',
      { className: 'hint' },
      'To read any text, paste it in GlanceReply inside the Even Realities app. It stays on your phone.',
    ),
  )
  return [section]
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
  price.onchange = () => save({ urgentPrice: Number(checkedIn(price)[0]) as UrgentPrice }, '')
  return el('section', {}, el('h2', {}, 'Urgent'), el('h3', {}, 'Price to reach you while busy'), price)
}

function focusSection(me: Me) {
  const auto = el('input', { type: 'checkbox', checked: me.settings.focusAutoReply })
  auto.onchange = () => save({ focusAutoReply: auto.checked }, '')
  return el(
    'section',
    {},
    el('h2', {}, 'Focus'),
    field('Reply for me during focus', auto),
    el(
      'p',
      { className: 'hint' },
      'The first message from each contact gets “Busy till 15:25. Free for a call at:” with free times after your session, and the Urgent button if it has a price.',
    ),
  )
}

function accountSection() {
  return el(
    'section',
    {},
    el('h2', {}, 'Account'),
    el('button', {
      className: 'danger',
      textContent: '🗑 Delete all data',
      onclick: () =>
        void confirm('Delete all data and unpair the glasses?').then((yes) => {
          if (yes) void act(() => call('DELETE', '/account'), 'All data deleted')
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
  return [suggest ? calendarSection(me, true) : null, weekSection(focusWeek(me.today.week) ?? []), todaySection(me)]
}

const PAGES: Record<Route, (me: Me) => (HTMLElement | null)[]> = {
  today: todayPage,
  tasks: tasksPage,
  calendar: (me) => [calendarSection(me), callTimesSection(me)],
  reading: readingPage,
  more: (me) => [focusSection(me), urgentSection(me), pairSection(false), telegramSection(me), accountSection()],
}

// Counts redraws, so a poll answered after a newer load does not draw older data over it.
let draws = 0

function show(me: Me) {
  last = me
  draws++
  // The setup steps have no tabs, and deleting the account leads back to them.
  const setup = me.setup !== 'done'
  if (setup) route = 'today'
  heading.textContent = setup
    ? 'GlanceReply'
    : route === 'today'
      ? greeting(me.today.now, me.settings.timeZone)
      : TABS[route][0]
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

// The glasses and their phone page change the same data (focus, tasks, Easy read), so poll while open.
// Never while the wearer is typing in a field: a redraw would replace it.
let polling = false
setInterval(async () => {
  const typing = document.activeElement?.matches('input:not([type=checkbox], [type=radio]), textarea, select')
  if (polling || typing || document.visibilityState !== 'visible') return
  polling = true
  const before = draws
  const me = await call<Me>('GET', '/me').catch(() => null)
  polling = false
  if (me && draws === before && changed(last, me)) show(me)
}, 5000)
