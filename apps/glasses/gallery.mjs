// Screenshots of every glasses screen, for the README, the store and the demo video, and a visual check of the
// pictures after a UI change. It builds the app against a fake backend that serves a demo afternoon, opens it
// in the Even Hub simulator, and saves the lens through the simulator's automation API. Scenes marked `phone`
// also save the page the wearer sees on the phone, inside the Even Realities app.
//
//   pnpm --filter @glancereply/glasses gallery        (needs evenhub-simulator on PATH)
//
// The demo state lives here, not in the backend. Names and messages are made up.
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join } from 'node:path'

// A new port each run: the simulator keeps the WebView's localStorage per origin, and with it the last screen.
const API_PORT = 8790 + Math.floor(Math.random() * 1000)
const SIM_PORT = 9898
const ROOT = new URL('.', import.meta.url).pathname
const DIST = join(ROOT, 'gallery-dist')
const OUT = join(ROOT, '../../design/lens')
const TZ = 'Europe/Berlin'
const MIN = 60_000

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const now = Date.now()
const hm = (t) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: TZ }).format(t)
// Slots and meetings on round local times, so the pictures look like a real afternoon.
const round = (t) => Math.ceil(t / (10 * MIN)) * 10 * MIN

const day = [
  { start: round(now - 50 * MIN), end: round(now - 20 * MIN) },
  { start: round(now + 150 * MIN), end: round(now + 210 * MIN) },
  { start: round(now + 300 * MIN), end: round(now + 330 * MIN) },
]
const booking = { id: 'b1', contact: 'Anna', start: round(now + 90 * MIN), end: round(now + 120 * MIN) }
// Times offered to a contact and not taken yet: outlines on the strip, each as long as a call.
const offers = [40, 240].map((ahead) => ({ start: round(now + ahead * MIN), end: round(now + (ahead + 30) * MIN) }))
// The last seven days of focus, today last, for the chart on the phone page.
const week = [50, 0, 75, 25, 0, 90, 50].map((minutes, i) => ({
  day: new Date(now - (6 - i) * 24 * 60 * MIN).toISOString().slice(0, 10),
  minutes,
  sessions: Math.ceil(minutes / 50),
  held: Math.round(minutes / 12),
  stars: i === 5 ? 25 : 0,
}))
const message = (id, contact, text, extra = {}) => ({
  id,
  contact,
  text,
  received: now - (id + 2) * MIN,
  edited: null,
  answerable: true,
  options: [
    { id: 'offer', label: `Offer ${hm(round(now + 40 * MIN))} +2` },
    { id: 'now', label: 'Can talk now' },
    { id: 'not_today', label: 'Not today' },
  ],
  practice: false,
  urgent: false,
  ...extra,
})
const ready = (extra) => ({
  status: 'ready',
  now,
  timeZone: TZ,
  calendar: { status: 'free', next: day[1].start, day: [...day, booking] },
  focus: null,
  telegram: 'connected',
  easyRead: false,
  inbox: [],
  bookings: [booking],
  notices: [],
  tasks: [{ id: 1, title: 'Investor deck: slides 4-7' }],
  followUps: [],
  week,
  ...extra,
})
const focus = {
  start: now - 27 * MIN,
  until: now + 23 * MIN,
  task: 'Investor deck: slides 4-7',
  note: 'Open with the numbers. Then the ask.',
}
const LONG =
  'Hi! I read your notes on the launch. Could we move the review to Thursday, and ask Lena to join? She knows the budget part best, and I would like her view before we decide.'
const held = [message(1, 'Max', 'Did you see the draft?'), message(2, 'Lena', 'Lunch on Friday?')]

// Each scene: the state the backend returns, ring input to send, and the file name.
const scenes = [
  { name: '01-pairing', phone: 'phone-pairing', state: { status: 'pairing', expires: now + 10 * MIN } },
  {
    name: '02-busy-ring',
    state: ready({
      calendar: { status: 'busy', until: now + 20 * MIN, since: now - 40 * MIN, next: null, manual: false, day },
    }),
  },
  {
    name: '03-focus-ring',
    phone: 'phone-focus',
    state: ready({
      focus,
      calendar: { status: 'busy', until: focus.until, since: focus.start, next: null, manual: true, day },
      inbox: held,
    }),
  },
  {
    name: '04-focus-menu',
    input: ['context_menu'],
    state: ready({
      focus,
      calendar: { status: 'busy', until: focus.until, since: focus.start, next: null, manual: true, day },
      inbox: held,
    }),
  },
  { name: '05-day-strip', phone: 'phone-home', input: ['double_click'], state: ready({ offers }) },
  {
    name: '06-booked',
    state: ready({ notices: [{ id: 'n1', kind: 'booked', contact: 'Anna', start: booking.start, local: false }] }),
  },
  {
    name: '07-urgent',
    state: ready({
      notices: [{ id: 'n2', kind: 'urgent', passId: 'p1', contact: 'Sam', stars: 25, refunded: false }],
    }),
  },
  {
    name: '08-focus-done',
    state: ready({
      notices: [
        {
          id: 'n3',
          kind: 'meeting_over',
          bookings: [{ contact: 'Anna', start: booking.start }],
          promised: ['Max'],
          focus: true,
          task: { id: 1, title: 'Investor deck: slides 4-7' },
          replies: 2,
          stars: 25,
          minutes: 50,
        },
      ],
    }),
  },
  // The same long message twice: as it is, and with Easy read, which only changes where lines break.
  { name: '12-message-long', state: ready({ inbox: [message(5, 'Ben', LONG)] }) },
  { name: '13-easy-read', state: ready({ easyRead: true, inbox: [message(5, 'Ben', LONG)] }) },
  {
    name: '09-queue',
    // The urgent message gets through focus first; Back to focus, then the menu's Open queue (after End focus).
    input: ['context_menu', 'click', 'context_menu', 'down', 'click'],
    state: ready({
      focus,
      calendar: { status: 'busy', until: focus.until, since: focus.start, next: null, manual: true, day },
      inbox: [
        message(4, 'Sam', 'Need you now', { urgent: true }),
        message(3, 'Anna', 'Hi! Can we have a quick call today?'),
        message(1, 'Max', 'Did you see the draft?', { options: [] }),
        message(0, 'Lena', 'Lunch on Friday?', { options: [] }),
      ],
    }),
  },
  // Still in the queue from the scene before: pick the message.
  {
    name: '10-message',
    input: ['click'],
    state: ready({ inbox: [message(3, 'Anna', 'Hi! Can we have a quick call today?')] }),
  },
  {
    name: '11-preview',
    input: ['click'],
    state: ready({ inbox: [message(3, 'Anna', 'Hi! Can we have a quick call today?')] }),
  },
]

let scene = scenes[0]
const preview = () => ({
  id: 'p1',
  messageId: 3,
  bookingId: null,
  contact: 'Anna',
  text: `Free now. Or later at (GMT+1):`,
  slots: [...offers.map((span) => hm(span.start)), 'Tomorrow 09:00'],
  offers,
  created: now,
  urgent: null,
})

const TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
}
const server = createServer((req, res) => {
  const path = (req.url ?? '/').split('?')[0]
  const json = (body) => {
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' })
    res.end(JSON.stringify(body))
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': '*',
    })
    return res.end()
  }
  if (path === '/pair/start') return json({ token: 'demo', code: '482913', expires: now + 10 * MIN })
  if (path === '/state') return json(scene.state)
  if (path === '/previews') return json(preview())
  if (req.method !== 'GET') return json({})
  try {
    const file = join(DIST, path === '/' ? 'index.html' : path)
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
    // The simulator puts the cursor in the text field, which scrolls the page down. For the screenshots of the
    // phone page it is held at the top; this line is added here and is not part of the app.
    const top = '<script>setInterval(() => scrollTo(0, 0), 200)</script>'
    res.end(path === '/' ? String(readFileSync(file)).replace('</body>', `${top}</body>`) : readFileSync(file))
  } catch {
    res.writeHead(404)
    res.end()
  }
})

const sim = (path, init) => fetch(`http://127.0.0.1:${SIM_PORT}${path}`, init)

const build = spawnSync('npx', ['vite', 'build', '--outDir', DIST, '--emptyOutDir'], {
  cwd: ROOT,
  env: { ...process.env, VITE_API_URL: `http://127.0.0.1:${API_PORT}`, VITE_BOT_NAME: '@GlanceReplyBot' },
  stdio: 'inherit',
})
if (build.status !== 0) process.exit(1)
server.listen(API_PORT)
mkdirSync(OUT, { recursive: true })
const simulator = spawn(
  'evenhub-simulator',
  ['--no-glow', '--automation-port', String(SIM_PORT), `http://127.0.0.1:${API_PORT}/`],
  {
    stdio: 'ignore',
    // Its own process group: the command is a wrapper, and killing only the wrapper left the window open.
    detached: true,
  },
)
let failed = false
try {
  for (let i = 0; i < 60; i++) {
    if (
      await sim('/api/ping').then(
        (r) => r.ok,
        () => false,
      )
    )
      break
    await sleep(500)
  }
  await sleep(3000)
  for (const next of scenes) {
    scene = next
    // The app polls every 2 s; wait for one full poll and the pictures to be drawn before any input.
    await sleep(3600)
    for (const action of next.input ?? []) {
      await sim('/api/input', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action }),
      })
      await sleep(1500)
    }
    const shot = await sim('/api/screenshot/glasses')
    writeFileSync(join(OUT, `${next.name}.png`), Buffer.from(await shot.arrayBuffer()))
    console.log('saved', `${next.name}.png`)
    if (next.phone) {
      const page = await sim('/api/screenshot/webview')
      writeFileSync(join(OUT, `${next.phone}.png`), Buffer.from(await page.arrayBuffer()))
      console.log('saved', `${next.phone}.png`)
    }
  }
  const { entries } = await (await sim('/api/console')).json()
  const errors = entries.filter((e) => /^\[(uncaught|unhandledrejection)\]/.test(e.message) || e.level === 'error')
  for (const e of errors) console.error('console:', e.message)
  failed = errors.length > 0
} finally {
  process.kill(-simulator.pid)
  server.close()
}
process.exit(failed ? 1 : 0)
