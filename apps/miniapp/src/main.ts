import type { ErrorBody, GoogleConnect, Me, Settings, SettingsPatch, UrgentPrice } from '@glancereply/contract'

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
const toast = document.getElementById('toast') as HTMLElement

const ERRORS: Record<string, string> = {
  bad_code: 'Wrong or expired code.',
  locked: 'Too many attempts. Try again in 15 minutes.',
  invalid_settings:
    'Check the values: the day and the break must start before they end, call 10–180 min, buffer 0–60 min, at least one working day.',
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
  return el(
    'section',
    {},
    el('h2', {}, 'Today'),
    el('p', { className: 'hint' }, status),
    ...today.timeline.map((e) => line(`${hm(e.start)}–${hm(e.end)}  ${e.kind === 'busy' ? 'Busy' : 'Free'}`)),
    ...today.bookings.map((b) => line(`${dayClock.format(b.start)}  Call: ${b.contact}`)),
    today.followUps.length ? line(`Reply to: ${today.followUps.map((f) => f.contact).join(', ')}`) : null,
    today.waiting ? line(`Messages waiting on the glasses: ${today.waiting}`) : null,
  )
}

function tasksSection(me: Me) {
  const input = el('input', { maxLength: 60, placeholder: 'What needs doing?', autocomplete: 'off' })
  const add = () => {
    const title = input.value.trim()
    if (title) void act(() => call('POST', '/tasks', { title }), 'Task added.')
  }
  input.onkeydown = (event) => {
    if (event.key === 'Enter') add()
  }
  return el(
    'section',
    {},
    el('h2', {}, 'Tasks'),
    el('p', { className: 'hint' }, 'Pick a task on the glasses when you start Focus. Done removes the task.'),
    ...me.tasks.map((task) =>
      el(
        'div',
        { className: 'row task' },
        el('span', {}, task.title),
        el('button', {
          className: 'secondary',
          textContent: 'Done',
          onclick: () => void act(() => call('DELETE', `/tasks/${task.id}`), 'Done.'),
        }),
      ),
    ),
    el('div', { className: 'row task' }, input, el('button', { textContent: 'Add', onclick: add })),
  )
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
      el('h2', {}, suggest ? 'Next: your calendar' : 'Calendar'),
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
    el('h2', {}, 'Calendar'),
    el(
      'p',
      { className: 'hint' },
      'Connected. GlanceReply reads only busy and free times, and adds calls people book.',
    ),
    ...me.calendars.map((c) =>
      field(c.name, el('input', { type: 'checkbox', checked: c.selected, name: 'calendar', value: c.id })),
    ),
    el('button', {
      className: 'danger',
      textContent: 'Disconnect calendar',
      onclick: () => void act(() => call('DELETE', '/integrations/calendar'), 'Calendar disconnected.'),
    }),
  )
}

function settingsSection(s: Settings) {
  const timeZone = el('input', { value: s.timeZone, autocomplete: 'off' })
  const dayStart = el('input', { type: 'time', value: s.dayStart })
  const dayEnd = el('input', { type: 'time', value: s.dayEnd })
  const callMinutes = el('input', { type: 'number', min: '10', max: '180', step: '5', value: String(s.callMinutes) })
  const bufferMinutes = el('input', { type: 'number', min: '0', max: '60', step: '5', value: String(s.bufferMinutes) })
  const tzSuffix = el('input', { type: 'checkbox', checked: s.tzSuffix })
  // Monday first; the values are weekday numbers with 0 for Sunday.
  const days = [1, 2, 3, 4, 5, 6, 0].map((day) =>
    el('input', { type: 'checkbox', checked: s.workDays.includes(day), value: String(day) }),
  )
  const breakStart = el('input', { type: 'time', value: s.breakStart })
  const breakEnd = el('input', { type: 'time', value: s.breakEnd })
  const focusEvent = el('input', { type: 'checkbox', checked: s.focusEvent })
  const easyRead = el('input', { type: 'checkbox', checked: s.easyRead })
  const urgentPrice = el(
    'select',
    {},
    ...([0, 5, 10, 25] as const).map((stars) =>
      el('option', { value: String(stars), selected: s.urgentPrice === stars }, stars ? `${stars} ⭐` : 'Off'),
    ),
  )
  const save = () => {
    const patch: SettingsPatch = {
      timeZone: timeZone.value.trim(),
      dayStart: dayStart.value,
      dayEnd: dayEnd.value,
      callMinutes: Number(callMinutes.value),
      bufferMinutes: Number(bufferMinutes.value),
      tzSuffix: tzSuffix.checked,
      workDays: days.filter((d) => d.checked).map((d) => Number(d.value)),
      breakStart: breakStart.value,
      breakEnd: breakEnd.value,
      focusEvent: focusEvent.checked,
      urgentPrice: Number(urgentPrice.value) as UrgentPrice,
      easyRead: easyRead.checked,
    }
    const boxes = [...app.querySelectorAll<HTMLInputElement>('input[name=calendar]')]
    if (boxes.length) patch.calendars = boxes.filter((b) => b.checked).map((b) => b.value)
    void act(() => call('PATCH', '/settings', patch), 'Saved.')
  }
  return el(
    'section',
    {},
    el('h2', {}, 'Replies'),
    field('Time zone', timeZone),
    field('Day starts', dayStart),
    field('Day ends', dayEnd),
    field('Call length, min', callMinutes),
    field('Buffer between meetings, min', bufferMinutes),
    field('Add time zone to times', tzSuffix),
    el('p', { className: 'hint' }, 'Days on which call times are offered:'),
    ...days.map((d, i) => field(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][i] ?? '', d)),
    el('p', { className: 'hint' }, 'Daily break without calls. Leave both empty for none.'),
    field('Break starts', breakStart),
    field('Break ends', breakEnd),
    field('Add focus sessions to Google Calendar as "Focus time"', focusEvent),
    el(
      'p',
      { className: 'hint' },
      'Urgent: while you are busy, your replies carry a button. A contact who pays gets through at once, even in focus. You can refund from the glasses.',
    ),
    field('Urgent price', urgentPrice),
    el(
      'p',
      { className: 'hint' },
      'Easy read: message text on the glasses comes in short lines of a few words, which are easier to read with dyslexia (Schneps et al., 2013). It does not make reading faster.',
    ),
    field('Easy read on the glasses', easyRead),
    el('button', { textContent: 'Save', onclick: save }),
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

async function load(): Promise<Me | null> {
  try {
    const me = await call<Me>('GET', '/me')
    if (me.setup !== 'done') {
      app.replaceChildren(...setupPage({ ...me, setup: me.setup }))
      return me
    }
    const suggest = me.calendar === 'not_connected' && storage.get(DISMISSED) !== '1'
    const sections = [
      suggest ? calendarSection(me, true) : null,
      todaySection(me),
      tasksSection(me),
      telegramSection(me),
      pairSection(false),
      suggest ? null : calendarSection(me),
      settingsSection(me.settings),
      accountSection(),
    ]
    app.replaceChildren(...sections.filter((section): section is HTMLElement => section !== null))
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
