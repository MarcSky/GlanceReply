import type { FocusDay } from '@glancereply/contract'
import { EASY_LINE_CHARS, LINE_CHARS, wrap } from './screens.ts'

// What the two phone pages share: the Mini App in Telegram and the page of the glasses app inside the Even
// Realities app. The styles are in kit.css, which each page imports next to this module.

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: (Node | string | null)[]
): HTMLElementTagNameMap[K] {
  const e = Object.assign(document.createElement(tag), props)
  e.append(...children.filter((c): c is Node | string => c !== null))
  return e
}

// The backend's limit for a task title, so a field never accepts what the server will refuse.
export const TASK_TITLE_MAX = 60

// A short message in the #toast element both pages have. It clears itself, unless a newer one replaced it.
export function say(text: string) {
  const toast = document.getElementById('toast')
  if (!toast) return
  toast.textContent = text
  setTimeout(() => {
    if (toast.textContent === text) toast.textContent = ''
  }, 4000)
}

const DAY_FORMAT = /^\d{4}-\d{2}-\d{2}$/
const count = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0

// The week as the chart can draw it, or null. It comes over the network, and one malformed day (a date the
// formatter refuses, a count that is not a number) would otherwise throw while the page is drawn.
export function focusWeek(value: unknown): FocusDay[] | null {
  if (!Array.isArray(value) || value.length !== 7) return null
  const valid = value.every(
    (d: FocusDay | null) =>
      typeof d?.day === 'string' &&
      DAY_FORMAT.test(d.day) &&
      !Number.isNaN(Date.parse(d.day)) &&
      count(d.minutes) &&
      count(d.sessions) &&
      count(d.held) &&
      // Stars may go below zero on a day when more was refunded than paid.
      Number.isFinite(d.stars),
  )
  return valid ? value : null
}

// Minutes as people say them: "45 min", "2 h", "1 h 15 min".
export function duration(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`
}

// The chart grows in once per opening of the page, not on every reload after an action.
let animated = false

// Counts the hero number up from zero, so the eye lands on it first.
function countUp(target: HTMLElement, minutes: number) {
  const start = performance.now()
  const frame = (t: number) => {
    const p = Math.min((t - start) / 700, 1)
    target.textContent = duration(Math.round(minutes * (1 - (1 - p) ** 3)))
    if (p < 1) requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}

// A week of focus. No streak on purpose: a broken streak makes people stop, and this page should never
// make a missed day feel like a failure. Each day shows what was done, not what was missed.
export function weekSection(week: FocusDay[], title = 'Focus') {
  const sum = (key: 'minutes' | 'sessions' | 'held' | 'stars') => week.reduce((n, d) => n + d[key], 0)
  const today = week.at(-1)
  if (!today || (!sum('sessions') && !sum('stars')))
    return el('section', {}, el('h2', {}, title), el('p', { className: 'hint' }, 'No focus this week'))
  const animate = !animated && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  animated = true
  const max = Math.max(...week.map((d) => d.minutes), 1)
  // The day strings are dates, so they are read as UTC midnight and printed in UTC.
  const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' })
  const sessions = (n: number) => `${n} session${n === 1 ? '' : 's'}`
  const bars = week.map((d, i) => {
    const isToday = i === week.length - 1
    const name = isToday ? 'Today' : weekday.format(Date.parse(d.day))
    const track = el(
      'span',
      { className: 'track' },
      el('span', { className: 'tip', ariaHidden: 'true' }, d.minutes ? duration(d.minutes) : '—'),
      el('span', { className: 'fill' }),
    )
    // Set on the track, so the value label can sit right on top of the bar. A zero day keeps a thin stub.
    track.style.setProperty('--h', d.minutes ? `${Math.max((d.minutes / max) * 100, 6)}%` : '4px')
    track.style.setProperty('--i', String(i))
    const value = d.minutes ? duration(d.minutes) : 'none'
    return el(
      'div',
      {
        className: `bar${isToday ? ' today' : ''}${d.minutes ? '' : ' zero'}`,
        tabIndex: 0,
        role: 'listitem',
        ariaLabel: `${name}: ${value}${d.sessions ? `, ${sessions(d.sessions)}` : ''}`,
      },
      track,
      el('span', { className: 'day', ariaHidden: 'true' }, name),
    )
  })
  const hero = el('p', { className: 'hero' }, duration(today.minutes))
  if (animate) countUp(hero, today.minutes)
  const tile = (value: string, label: string) =>
    el('div', { className: 'tile' }, el('p', { className: 'tile-value' }, value), el('p', {}, label))
  return el(
    'section',
    { className: animate ? 'focus animate' : 'focus' },
    el('h2', {}, title),
    hero,
    el(
      'p',
      { className: 'hint' },
      today.sessions ? `focused today · ${sessions(today.sessions)}` : 'no focus yet today',
    ),
    el(
      'div',
      { className: 'chart' },
      el('div', { className: 'chart-head' }, el('span', {}, 'Last 7 days'), el('strong', {}, duration(sum('minutes')))),
      el('div', { className: 'bars', role: 'list', ariaLabel: 'Focus time by day' }, ...bars),
    ),
    el(
      'div',
      { className: 'tiles' },
      tile(String(sum('held')), 'Messages held'),
      tile(`${sum('stars')} ⭐`, 'Stars kept'),
    ),
  )
}

const SAMPLE = 'Hi! Can we move our call to Friday? On Thursday afternoon I am at the dentist.'

// Easy read is broken into lines by the glasses' own code, so the card shows the breaks the lens will show.
// The normal look uses the same word wrap at the width of the lens, which is how the lens fills its lines.
const lines = (text: string, easy: boolean) => wrap(text, easy ? EASY_LINE_CHARS : LINE_CHARS, easy).join('\n')

// How text is set on the glasses: two cards that each show the lens, and tapping one picks it.
export function textSection(easyRead: boolean, pick: (easy: boolean) => void) {
  const look = (easy: boolean, name: string) =>
    el(
      'label',
      { className: 'look' },
      el('input', { type: 'radio', name: 'easy-read', checked: easyRead === easy, onchange: () => pick(easy) }),
      el('span', { className: 'look-name' }, name),
      el('span', { className: 'screen', ariaHidden: 'true' }, lines(SAMPLE, easy)),
    )
  return el(
    'section',
    {},
    el('h2', {}, 'Text on the glasses'),
    el(
      'div',
      { className: 'looks', role: 'radiogroup', ariaLabel: 'Text on the glasses' },
      look(false, 'Normal'),
      look(true, 'Easy read'),
    ),
    el(
      'p',
      { className: 'hint' },
      'Easy read sets text in lines of about four words, which are easier to read with dyslexia (Schneps et al., 2013). It does not make reading faster.',
    ),
  )
}
