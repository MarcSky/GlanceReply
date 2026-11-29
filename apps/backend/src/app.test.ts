import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { type TestContext, test } from 'node:test'
import type { CalendarState, Me, Preview, ReadyState, SendResult } from '@glancereply/contract'
import { signInitData } from './crypto.ts'
import { openDb } from './db.ts'
import type { Calendar } from './google.ts'
import { createHttp } from './http.ts'
import { createService, type Log } from './service.ts'
import type { Interval } from './slots.ts'
import type { Button, Invoice, Telegram, Update } from './telegram.ts'

const BOT = 'bot-token-for-tests'
const SECRET = 'hook-secret'
const TZ = 'Asia/Dubai'
const WEARER = 100
const ANNA = 200
const BOB = 300
const MIN = 60_000
const DAY = 86_400_000
const at = (h: number, m = 0, day = 25) => Date.UTC(2026, 10, day, h - 4, m)
// Most tests check the calendar state itself; the day strip fields have their own test.
const plain = (calendar: CalendarState) => {
  const { day: _day, since: _since, ...rest } = calendar as CalendarState & { day?: unknown; since?: unknown }
  return rest
}

type Body = {
  code: string
  token: string
  url: string
  error: string
  status: string
  calendar: string
  calendars: unknown
  settings: { dayEnd: string }
}
type Res<T = Body> = { status: number; json: T }

async function setup(t: TestContext, miniappDir: string | null = null, cacheMs = 0) {
  const clock = { now: at(15) }
  const logs: string[] = []
  const log: Log = (event, data) => logs.push(JSON.stringify({ event, ...data }))

  const tgf = {
    mode: 'ok' as 'ok' | 'fail' | 'throw',
    sent: [] as { chat: number; text: string; buttons: Button[]; id: number }[],
    edits: [] as { message: number; text: string; buttons: Button[] }[],
    answers: [] as string[],
    apps: [] as { chat: number; button: string; url: string }[],
    invoices: [] as Invoice[],
    checkouts: [] as boolean[],
    markups: [] as { message: number; buttons: Button[] }[],
    refunds: [] as { user: number; charge: string }[],
    refundOk: true,
    invoiceThrows: false,
    appThrows: false,
    next: 1000,
  }
  const tg: Telegram = {
    async send(_c, chat, text, buttons) {
      if (tgf.mode === 'throw') throw new Error('network down')
      if (tgf.mode === 'fail') return { ok: false }
      const id = tgf.next++
      tgf.sent.push({ chat, text, buttons, id })
      return { ok: true, id }
    },
    async edit(_c, _chat, message, text, buttons) {
      tgf.edits.push({ message, text, buttons })
      return true
    },
    async answer(_id, text) {
      tgf.answers.push(text)
    },
    async appButton(chat, _text, button, url) {
      if (tgf.appThrows) throw new Error('network down')
      tgf.apps.push({ chat, button, url })
      return true
    },
    async welcome(chat, _photo, _caption, button, url) {
      tgf.apps.push({ chat, button, url })
      return true
    },
    async markup(_c, _chat, message, buttons) {
      tgf.markups.push({ message, buttons })
      return true
    },
    async invoiceLink(_c, invoice) {
      if (tgf.invoiceThrows) throw new Error('network down')
      tgf.invoices.push(invoice)
      return `https://t.me/$inv${tgf.invoices.length}`
    },
    async checkout(_id, ok) {
      tgf.checkouts.push(ok)
    },
    async refund(user, charge) {
      tgf.refunds.push({ user, charge })
      return tgf.refundOk
    },
  }

  const calf = {
    busy: [] as Interval[],
    lists: 0,
    // Free/busy reads and event lists, to check that a batch or a sync costs one request.
    reads: 0,
    eventLists: 0,
    fail: false,
    // Milliseconds a free/busy read takes, to let two requests overlap as they do against Google.
    delay: 0,
    events: new Map<string, Interval>(),
    titles: [] as string[],
    revoked: [] as string[],
  }
  const cal: Calendar = {
    authUrl: (state) => `https://auth.test/?state=${state}`,
    exchange: async (code) => {
      if (code !== 'good') throw new Error('bad code')
      return 'refresh-secret'
    },
    calendars: async () => {
      calf.lists++
      if (calf.fail) throw new Error('calendar down')
      return [{ id: 'me@test', name: 'Me', primary: true, timeZone: TZ }]
    },
    busy: async () => {
      calf.reads++
      if (calf.fail) throw new Error('calendar down')
      // Read at the start of the request; an event created while it is in flight is not in the answer.
      const answer = [...calf.busy, ...calf.events.values()]
      if (calf.delay) await new Promise((resolve) => setTimeout(resolve, calf.delay))
      return answer
    },
    create: async (_r, title, start, end) => {
      calf.titles.push(title)
      const id = `ev${calf.events.size + 1}`
      calf.events.set(id, { start, end })
      return id
    },
    move: async (_r, id, start, end) => {
      if (calf.fail) throw new Error('calendar down')
      calf.events.set(id, { start, end })
    },
    eventTimes: async () => {
      calf.eventLists++
      return new Map(calf.events)
    },
    revoke: async (r) => {
      calf.revoked.push(r)
    },
  }

  const db = openDb(':memory:')
  const svc = createService({
    db,
    telegram: tg,
    calendar: cal,
    now: () => clock.now,
    key: Buffer.alloc(32, 7),
    botToken: BOT,
    appUrl: 'https://glancereply.test/app/',
    log,
    cacheMs,
  })
  const server = createHttp(svc, { webhookSecret: SECRET, miniappDir, corsOrigin: '*', log })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  t.after(() => {
    server.closeAllConnections()
    server.close()
    db.close()
  })
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

  const req = async <T = Body>(
    method: string,
    path: string,
    o: { token?: string; tma?: string; body?: unknown; headers?: Record<string, string> } = {},
  ): Promise<Res<T>> => {
    const auth = o.token ? `Bearer ${o.token}` : o.tma ? `tma ${o.tma}` : undefined
    const r = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(auth ? { authorization: auth } : {}), ...o.headers },
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
    })
    const text = await r.text()
    return { status: r.status, json: /^[[{]/.test(text) ? JSON.parse(text) : text }
  }

  const raw = async (method: string, path: string, body: string | undefined, headers: Record<string, string>) => {
    const r = await fetch(base + path, { method, headers, body })
    return { status: r.status, headers: r.headers, text: await r.text() }
  }

  const tma = (id = WEARER) =>
    signInitData(
      { auth_date: String(Math.floor(clock.now / 1000)), user: JSON.stringify({ id, first_name: 'W' }) },
      BOT,
    )

  const hook = async (body: object) => {
    const r = await req('POST', '/telegram/webhook', {
      body: { update_id: 1, ...body },
      headers: { 'x-telegram-bot-api-secret-token': SECRET },
    })
    assert.equal(r.status, 200)
  }
  const update = (u: Omit<Update, 'update_id'>) => hook(u)

  const connection = (o: { enabled?: boolean; reply?: boolean } = {}) =>
    update({
      business_connection: {
        id: 'c1',
        user: { id: WEARER, first_name: 'W' },
        is_enabled: o.enabled ?? true,
        rights: o.reply === false ? {} : { can_reply: true },
      },
    })

  const pair = async (timeZone?: string, keepPractice = false) => {
    const p = await req('POST', '/pair/start')
    assert.equal(p.status, 200)
    const c = await req('POST', '/pair/confirm', { tma: tma(), body: { code: p.json.code, timeZone } })
    assert.equal(c.status, 200)
    if (!keepPractice) db.run("DELETE FROM messages WHERE connection_id = ''")
    return p.json.token
  }

  const connectCalendar = async () => {
    const r = await req('POST', '/google/connect', { tma: tma() })
    const state = new URL(r.json.url).searchParams.get('state')
    const cb = await req('GET', `/google/callback?code=good&state=${state}`)
    assert.equal(cb.status, 200)
  }

  const incoming = (id: number, text: string, from = ANNA, name = 'Anna') =>
    update({
      business_message: {
        message_id: id,
        business_connection_id: 'c1',
        chat: { id: from, type: 'private' },
        from: { id: from, first_name: name },
        text,
      },
    })

  const ready = async (token: string) => {
    const r = await req<ReadyState>('GET', '/state', { token })
    assert.equal(r.status, 200)
    assert.equal(r.json.status, 'ready')
    return r.json
  }

  const preview = async (token: string, body: unknown) => {
    const r = await req<Preview>('POST', '/previews', { token, body })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    return r.json
  }

  let keys = 0
  const send = async (token: string, id: string, key = `k${keys++}`) =>
    (await req<SendResult>('POST', `/previews/${id}/send`, { token, body: { key } })).json

  const press = (replyId: string, index: number, message: number, from = ANNA) =>
    update({
      callback_query: {
        id: `q${index}`,
        from: { id: from },
        data: `s:${replyId}:${index}`,
        message: {
          message_id: message,
          business_connection_id: 'c1',
          chat: { id: from === BOB ? BOB : ANNA, type: 'private' },
        },
      },
    })

  const full = async () => {
    const token = await pair()
    await connection()
    await connectCalendar()
    calf.busy = [{ start: at(14, 30), end: at(15, 30) }]
    return token
  }

  return {
    clock,
    logs,
    tgf,
    calf,
    db,
    req,
    raw,
    tma,
    hook,
    update,
    connection,
    pair,
    connectCalendar,
    incoming,
    ready,
    preview,
    send,
    press,
    full,
  }
}

test('pairing shows a code until confirmed, then a meeting screen without calendar', async (t) => {
  const h = await setup(t)
  const p = await h.req('POST', '/pair/start')
  assert.match(p.json.code, /^\d{6}$/)
  assert.equal((await h.req('GET', '/state', { token: p.json.token })).json.status, 'pairing')
  assert.equal((await h.req('GET', '/state')).status, 401)
  assert.equal((await h.req('POST', '/pair/confirm', { tma: h.tma(), body: { code: p.json.code } })).status, 200)
  const s = await h.ready(p.json.token)
  assert.deepEqual(plain(s.calendar), { status: 'not_connected' })
  assert.equal(s.telegram, 'not_connected')
  assert.deepEqual(
    s.inbox.map((m) => [m.contact, m.practice]),
    [['Sam', true]],
  )
  assert.equal(s.timeZone, 'UTC')
  const again = await h.req('POST', '/pair/start')
  await h.req('POST', '/pair/confirm', { tma: h.tma(), body: { code: again.json.code, timeZone: 'Mars/Base' } })
  const after = await h.ready(again.json.token)
  assert.equal(after.timeZone, 'UTC')
  assert.equal(after.inbox.length, 1)
})

test('pairing codes expire, work once, lock after five wrong attempts, and need signed init data', async (t) => {
  const h = await setup(t)
  const expired = await h.req('POST', '/pair/start')
  h.clock.now += 11 * MIN
  assert.equal(
    (await h.req('POST', '/pair/confirm', { tma: h.tma(), body: { code: expired.json.code } })).json.error,
    'bad_code',
  )
  assert.equal((await h.req('GET', '/state', { token: expired.json.token })).json.error, 'pairing_expired')

  const p = await h.req('POST', '/pair/start')
  assert.equal((await h.req('POST', '/pair/confirm', { tma: h.tma(), body: { code: p.json.code } })).status, 200)
  assert.equal(
    (await h.req('POST', '/pair/confirm', { tma: h.tma(BOB), body: { code: p.json.code } })).json.error,
    'bad_code',
  )

  const forged = h.tma(ANNA).replace('%22id%22%3A200', '%22id%22%3A201')
  assert.equal((await h.req('POST', '/pair/confirm', { tma: forged, body: { code: '123456' } })).status, 401)
  assert.equal((await h.req('GET', '/me')).status, 401)

  const q = await h.req('POST', '/pair/start')
  const wrong = q.json.code === '000000' ? '000001' : '000000'
  for (let i = 0; i < 4; i++)
    assert.equal((await h.req('POST', '/pair/confirm', { tma: h.tma(ANNA), body: { code: wrong } })).status, 400)
  assert.equal((await h.req('POST', '/pair/confirm', { tma: h.tma(ANNA), body: { code: wrong } })).json.error, 'locked')
  assert.equal((await h.req('POST', '/pair/confirm', { tma: h.tma(ANNA), body: { code: q.json.code } })).status, 429)
})

test('private messages queue in order, own messages are ignored, Later skips', async (t) => {
  const h = await setup(t)
  const token = await h.pair()
  await h.connection()
  await h.incoming(1, 'First')
  await h.incoming(2, 'Second', BOB, 'Bob')
  await h.update({
    business_message: {
      message_id: 3,
      business_connection_id: 'c1',
      chat: { id: 900, type: 'group' },
      from: { id: 900 },
      text: 'Group',
    },
  })
  let s = await h.ready(token)
  assert.equal(s.telegram, 'connected')
  assert.deepEqual(
    s.inbox.map((m) => [m.contact, m.text]),
    [
      ['Anna', 'First'],
      ['Bob', 'Second'],
    ],
  )
  const first = s.inbox[0]?.id as number
  assert.equal((await h.req('POST', `/messages/${first}/skip`, { token })).status, 200)
  assert.equal((await h.req('POST', `/messages/${first}/skip`, { token })).json.error, 'message_gone')
  s = await h.ready(token)
  assert.deepEqual(
    s.inbox.map((m) => m.contact),
    ['Bob'],
  )
  await h.update({
    business_message: {
      message_id: 4,
      business_connection_id: 'c1',
      chat: { id: BOB, type: 'private' },
      from: { id: WEARER },
      text: 'Answered on phone',
    },
  })
  assert.deepEqual((await h.ready(token)).inbox, [])
})

test('a reply without a time is delivered exactly once, unknown outcomes are not retried, failures can be retried', async (t) => {
  const h = await setup(t)
  const token = await h.pair()
  await h.connection()
  await h.incoming(1, 'Hello')
  const s = await h.ready(token)
  const m = s.inbox[0]
  assert.deepEqual(
    m?.options.map((o) => o.id),
    ['busy', 'later_reply'],
  )
  const p = await h.preview(token, { messageId: m?.id, option: 'busy' })
  assert.equal(p.text, "Can't talk right now.")
  assert.equal(h.tgf.sent.length, 0)
  assert.deepEqual(await h.send(token, p.id, 'same'), { result: 'sent' })
  assert.deepEqual(await h.send(token, p.id, 'same'), { result: 'sent' })
  assert.deepEqual(await h.send(token, p.id, 'other'), { result: 'sent' })
  assert.deepEqual(h.tgf.sent, [{ chat: ANNA, text: "Can't talk right now.", buttons: [], id: 1000 }])
  assert.deepEqual((await h.ready(token)).inbox, [])

  await h.incoming(2, 'Again')
  const m2 = (await h.ready(token)).inbox[0]
  const p2 = await h.preview(token, { messageId: m2?.id, option: 'later_reply' })
  h.tgf.mode = 'throw'
  assert.deepEqual(await h.send(token, p2.id), { result: 'unknown' })
  h.tgf.mode = 'ok'
  assert.deepEqual(await h.send(token, p2.id), { result: 'unknown' })
  assert.equal(h.tgf.sent.length, 1)

  await h.incoming(3, 'Third')
  const m3 = (await h.ready(token)).inbox.find((x) => x.text === 'Third')
  const p3 = await h.preview(token, { messageId: m3?.id, option: 'later_reply' })
  h.tgf.mode = 'fail'
  assert.deepEqual(await h.send(token, p3.id, 'f1'), { result: 'failed' })
  assert.deepEqual(await h.send(token, p3.id, 'f1'), { result: 'failed' })
  h.tgf.mode = 'ok'
  assert.deepEqual(await h.send(token, p3.id, 'f2'), { result: 'sent' })
  assert.equal(h.tgf.sent.at(-1)?.text, 'Will reply later.')
})

test('the state carries busy spans for the day strip and the start of the busy block, never titles', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  h.calf.busy.push(
    { start: at(16), end: at(17) },
    { start: at(16, 30), end: at(17, 30) },
    { start: at(23, 30), end: at(23, 45) },
  )
  const s = await h.ready(token)
  // Overlapping events are merged, and anything past eight hours ahead is left out.
  assert.deepEqual(s.calendar, {
    status: 'busy',
    until: at(15, 30),
    next: at(16),
    manual: false,
    since: at(14, 30),
    day: [
      { start: at(14, 30), end: at(15, 30) },
      { start: at(16), end: at(17, 30) },
    ],
  })
  assert.doesNotMatch(JSON.stringify(s), /title|summary/i)
  h.calf.fail = true
  assert.deepEqual((await h.ready(token)).calendar, { status: 'unavailable' })
})

test('calendar states: busy with minutes, free, unavailable', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  assert.deepEqual(plain((await h.ready(token)).calendar), {
    status: 'busy',
    until: at(15, 30),
    next: null,
    manual: false,
  })
  h.calf.busy.push({ start: at(16), end: at(17) })
  h.clock.now = at(15, 31)
  assert.deepEqual(plain((await h.ready(token)).calendar), { status: 'free', next: at(16) })
  h.calf.fail = true
  assert.deepEqual(plain((await h.ready(token)).calendar), { status: 'unavailable' })
  await h.incoming(1, 'Can we call?')
  const s = await h.ready(token)
  assert.deepEqual(
    s.inbox[0]?.options.map((o) => o.id),
    ['busy', 'later_reply'],
  )
  assert.equal(s.timeZone, TZ)
})

test('call requests get verified slots first; a slot taken before sending yields a new preview and sends nothing', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  await h.incoming(1, 'Hi! Can we have a quick call today?')
  await h.incoming(2, 'Did you see the doc?', BOB, 'Bob')
  const s = await h.ready(token)
  assert.deepEqual(
    s.inbox[0]?.options.map((o) => o.label),
    ['Offer 15:40 +2', 'Reply after 15:30', "Can't talk now"],
  )
  assert.deepEqual(
    s.inbox[1]?.options.map((o) => o.id),
    ['after', 'offer', 'busy'],
  )
  const p = await h.preview(token, { messageId: s.inbox[0]?.id, option: 'offer' })
  assert.equal(p.text, 'Busy till 15:30 (GMT+4). Free for a call at:')
  assert.deepEqual(p.slots, ['15:40', '16:20', 'Tomorrow 09:00'])

  h.calf.busy.push({ start: at(15, 40), end: at(16) })
  const r = await h.send(token, p.id)
  assert.equal(r.result, 'changed')
  const next = (r as Extract<SendResult, { result: 'changed' }>).preview
  assert.deepEqual(next.slots, ['16:10', '16:50', 'Tomorrow 09:00'])
  assert.equal(h.tgf.sent.length, 0)
  assert.deepEqual(await h.send(token, p.id), { result: 'blocked', reason: 'message_changed' })

  assert.deepEqual(await h.send(token, next.id), { result: 'sent' })
  const out = h.tgf.sent[0]
  assert.equal(out?.text, next.text)
  assert.deepEqual(
    out?.buttons.map((b) => b.text),
    ['16:10', '16:50', 'Tomorrow 09:00'],
  )
  assert.deepEqual(
    out?.buttons.map((b) => ('data' in b ? b.data : b.url)),
    [`s:${next.id}:0`, `s:${next.id}:1`, `s:${next.id}:2`],
  )

  const after = await h.preview(token, { messageId: s.inbox[1]?.id, option: 'after' })
  assert.equal(after.text, 'Busy till 15:30 (GMT+4). Will reply after.')
})

test('a contact tap books exactly one event, removes the buttons and tells the wearer', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  await h.incoming(1, 'Call today?')
  const m = (await h.ready(token)).inbox[0]
  const p = await h.preview(token, { messageId: m?.id, option: 'offer' })
  await h.send(token, p.id)
  const msg = h.tgf.sent[0]?.id as number

  const refusal = () => JSON.parse(h.logs.findLast((l) => l.includes('"slot_press"')) ?? '{}').refused
  await h.press(p.id, 0, msg, 999)
  assert.equal(h.calf.events.size, 0)
  assert.equal(refusal(), 'other_user')
  await h.press(p.id, 0, msg + 1)
  assert.equal(refusal(), 'other_message')
  await h.press(p.id, 0, msg, WEARER)
  assert.equal(h.calf.events.size, 0)
  assert.equal(refusal(), 'wearer')
  assert.equal(h.tgf.answers.at(-1), 'Only the contact can pick a time.')

  await h.press(p.id, 0, msg)
  assert.deepEqual([...h.calf.events.values()], [{ start: at(15, 40), end: at(16, 10) }])
  const edit = h.tgf.edits.at(-1)
  assert.equal(edit?.message, msg)
  assert.equal(edit?.text, `${p.text}\nBooked: today 15:40.`)
  assert.deepEqual(edit?.buttons, [])
  assert.equal(h.tgf.answers.at(-1), 'Booked')

  await h.press(p.id, 1, msg)
  await h.press(p.id, 0, msg)
  assert.equal(h.calf.events.size, 1)
  assert.equal(h.tgf.answers.at(-1), 'Already booked')

  const s = await h.ready(token)
  assert.deepEqual(
    s.notices.map(({ id: _, ...n }) => n),
    [{ kind: 'booked', contact: 'Anna', start: at(15, 40), local: false }],
  )
  assert.deepEqual(
    s.bookings.map((b) => [b.contact, b.start]),
    [['Anna', at(15, 40)]],
  )
  assert.equal((await h.req('DELETE', `/notices/${s.notices[0]?.id}`, { token })).status, 200)
  assert.deepEqual((await h.ready(token)).notices, [])
})

test('sent offers reach the glasses as open intervals until a contact takes one', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  await h.incoming(1, 'Call today?')
  const m = (await h.ready(token)).inbox[0]
  const p = await h.preview(token, { messageId: m?.id, option: 'offer' })
  const span = (h1: number, m1: number, h2: number, m2: number) => ({ start: at(h1, m1), end: at(h2, m2) })
  // The preview carries the slots as intervals of the call length, so the glasses never parse a label.
  assert.deepEqual(p.offers?.slice(0, 2), [span(15, 40, 16, 10), span(16, 20, 16, 50)])
  assert.equal(p.offers?.length, 3)
  // Nothing is open before the Send tap.
  assert.deepEqual((await h.ready(token)).offers, [])

  await h.send(token, p.id)
  // Tomorrow's slot is outside the hours the strip shows.
  assert.deepEqual((await h.ready(token)).offers, [span(15, 40, 16, 10), span(16, 20, 16, 50)])

  await h.press(p.id, 0, h.tgf.sent[0]?.id as number)
  const s = await h.ready(token)
  assert.deepEqual(s.offers, [])
  assert.deepEqual(
    s.bookings.map((b) => b.start),
    [at(15, 40)],
  )
})

test('two contacts who tap the same time at once book it only once', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  await h.incoming(1, 'Call?')
  await h.incoming(2, 'Call?', BOB, 'Bob')
  const [a, b] = (await h.ready(token)).inbox
  const pa = await h.preview(token, { messageId: a?.id, option: 'offer' })
  await h.send(token, pa.id)
  const ma = h.tgf.sent.at(-1)?.id as number
  const pb = await h.preview(token, { messageId: b?.id, option: 'offer' })
  await h.send(token, pb.id)
  const mb = h.tgf.sent.at(-1)?.id as number
  // An offer does not hold its times: both contacts are offered the same ones until one of them books.
  assert.deepEqual(pa.slots, pb.slots)
  h.calf.delay = 50
  await Promise.all([h.press(pa.id, 0, ma), h.press(pb.id, 0, mb, BOB)])
  assert.deepEqual([...h.calf.events.values()], [{ start: at(15, 40), end: at(16, 10) }])
  const taken = h.tgf.edits.find((e) => e.text === 'That time just got taken. Free at:')
  assert.deepEqual(
    taken?.buttons.map((b) => b.text),
    ['16:20', '17:00', 'Tomorrow 09:00'],
  )
})

test('a taken slot re-offers fresh times; an offer whose times passed expires', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  await h.incoming(1, 'Call?')
  const m = (await h.ready(token)).inbox[0]
  const p = await h.preview(token, { messageId: m?.id, option: 'offer' })
  await h.send(token, p.id)
  const msg = h.tgf.sent[0]?.id as number

  h.calf.busy.push({ start: at(15, 30), end: at(16) })
  await h.press(p.id, 0, msg)
  assert.equal(h.calf.events.size, 0)
  const edit = h.tgf.edits.at(-1)
  assert.equal(edit?.text, 'That time just got taken. Free at:')
  assert.deepEqual(
    edit?.buttons.map((b) => b.text),
    ['16:10', '16:50', 'Tomorrow 09:00'],
  )
  await h.press(p.id, 0, msg)
  assert.deepEqual([...h.calf.events.values()], [{ start: at(16, 10), end: at(16, 40) }])

  await h.incoming(2, 'Call?', BOB, 'Bob')
  const m2 = (await h.ready(token)).inbox[0]
  const p2 = await h.preview(token, { messageId: m2?.id, option: 'offer' })
  await h.send(token, p2.id)
  const msg2 = h.tgf.sent.at(-1)?.id as number
  h.clock.now = at(10, 0, 26)
  await h.press(p2.id, 0, msg2, BOB)
  assert.equal(h.calf.events.size, 1)
  assert.match(h.tgf.edits.at(-1)?.text ?? '', /This offer has expired\.$/)
  assert.equal(h.tgf.answers.at(-1), 'This offer has expired.')
})

test('running late tells the contact and moves the booking; a busy shift proposes the next slot; a failed send moves nothing', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  await h.incoming(1, 'Call?')
  const m = (await h.ready(token)).inbox[0]
  const p = await h.preview(token, { messageId: m?.id, option: 'offer' })
  await h.send(token, p.id)
  await h.press(p.id, 0, h.tgf.sent[0]?.id as number)
  const booking = (await h.ready(token)).bookings[0]

  h.tgf.mode = 'fail'
  const failing = await h.preview(token, { bookingId: booking?.id })
  assert.deepEqual(await h.send(token, failing.id), { result: 'failed' })
  assert.deepEqual(h.calf.events.get('ev1'), { start: at(15, 40), end: at(16, 10) })
  h.tgf.mode = 'ok'

  const late = await h.preview(token, { bookingId: booking?.id })
  assert.equal(late.text, 'Running 10 min late. Moved our call to 15:50 (GMT+4).')
  assert.deepEqual(late.slots, [])
  assert.deepEqual(await h.send(token, late.id), { result: 'sent' })
  assert.equal(h.tgf.sent.at(-1)?.text, late.text)
  assert.equal(h.tgf.sent.at(-1)?.chat, ANNA)
  assert.deepEqual(h.calf.events.get('ev1'), { start: at(15, 50), end: at(16, 20) })
  const after = (await h.ready(token)).bookings[0]
  assert.deepEqual([after?.start, after?.moved], [at(15, 50), true])

  // One move per call: a second "running late" is refused.
  const again = await h.req('POST', '/previews', { token, body: { bookingId: booking?.id } })
  assert.deepEqual([again.status, again.json.error], [409, 'moved'])
})

test('a busy shift proposes the next free slot for running late; an unreadable calendar blocks the send', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  await h.incoming(1, 'Call?')
  const m = (await h.ready(token)).inbox[0]
  const p = await h.preview(token, { messageId: m?.id, option: 'offer' })
  await h.send(token, p.id)
  await h.press(p.id, 0, h.tgf.sent[0]?.id as number)
  const booking = (await h.ready(token)).bookings[0]
  h.calf.busy.push({ start: at(15, 55), end: at(17) })
  const moved = await h.preview(token, { bookingId: booking?.id })
  assert.equal(moved.text, 'Running late. Moved our call to 17:10 (GMT+4).')
  h.calf.fail = true
  assert.deepEqual(await h.send(token, moved.id), { result: 'blocked', reason: 'calendar_changed' })
})

test('a call deleted or moved in Google Calendar by hand leaves or follows the booking; its chat is not asked again', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  await h.incoming(1, 'Call?')
  const m = (await h.ready(token)).inbox[0]
  const p = await h.preview(token, { messageId: m?.id, option: 'offer' })
  await h.send(token, p.id)
  await h.press(p.id, 0, h.tgf.sent[0]?.id as number)
  // A booked contact writes again: no new times and no "can't talk", only a promise to answer.
  await h.incoming(2, 'Call again?')
  assert.deepEqual(
    (await h.ready(token)).inbox.map((x) => x.options.map((o) => o.id)),
    [['after']],
  )

  // While free/busy still covers the call, the events are not listed.
  h.calf.eventLists = 0
  await h.ready(token)
  assert.equal(h.calf.eventLists, 0)

  h.calf.events.set('ev1', { start: at(17), end: at(17, 30) })
  h.clock.now += 2 * MIN
  assert.equal((await h.ready(token)).bookings[0]?.start, at(17))
  assert.equal(h.calf.eventLists, 1)

  h.calf.events.delete('ev1')
  h.clock.now += 2 * MIN
  assert.deepEqual((await h.ready(token)).bookings, [])
})

test('when the busy block ends, the wearer gets one summary of bookings and promises', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  await h.ready(token)
  await h.incoming(1, 'News?')
  await h.incoming(2, 'Call?', BOB, 'Bob')
  const s = await h.ready(token)
  const pa = await h.preview(token, { messageId: s.inbox[0]?.id, option: 'after' })
  await h.send(token, pa.id)
  const pb = await h.preview(token, { messageId: s.inbox[1]?.id, option: 'offer' })
  await h.send(token, pb.id)
  await h.press(pb.id, 0, h.tgf.sent.at(-1)?.id as number, BOB)

  h.clock.now = at(15, 31)
  const over = (await h.ready(token)).notices.filter((n) => n.kind === 'meeting_over')
  assert.deepEqual(
    over.map(({ id: _, ...n }) => n),
    [
      {
        kind: 'meeting_over',
        bookings: [{ contact: 'Bob', start: at(15, 40) }],
        promised: ['Anna'],
        focus: false,
        task: null,
        replies: 2,
        stars: 0,
      },
    ],
  )
  h.clock.now = at(15, 32)
  assert.equal((await h.ready(token)).notices.filter((n) => n.kind === 'meeting_over').length, 1)
})

test('without a calendar, manual busy offers times, books locally, runs late and ends with a summary', async (t) => {
  const h = await setup(t)
  const token = await h.pair(TZ)
  await h.connection()
  assert.equal((await h.ready(token)).timeZone, TZ)
  for (const minutes of [20, '30', undefined])
    assert.equal((await h.req('POST', '/busy', { token, body: { minutes } })).status, 400)
  assert.equal((await h.req('POST', '/busy', { body: { minutes: 30 } })).status, 401)
  assert.equal((await h.req('POST', '/busy', { token, body: { minutes: 30 } })).status, 200)
  assert.deepEqual(plain((await h.ready(token)).calendar), {
    status: 'busy',
    until: at(15, 30),
    next: null,
    manual: true,
  })

  await h.incoming(1, 'News?')
  await h.incoming(2, 'Call?', BOB, 'Bob')
  const s = await h.ready(token)
  const pa = await h.preview(token, { messageId: s.inbox[0]?.id, option: 'after' })
  assert.equal(pa.text, 'Busy till 15:30 (GMT+4). Will reply after.')
  await h.send(token, pa.id)
  const pb = await h.preview(token, { messageId: s.inbox[1]?.id, option: 'offer' })
  assert.equal(pb.text, 'Busy till 15:30 (GMT+4). Free for a call at:')
  assert.deepEqual(pb.slots, ['15:40', '16:20', 'Tomorrow 09:00'])
  assert.deepEqual(await h.send(token, pb.id), { result: 'sent' })
  await h.press(pb.id, 0, h.tgf.sent.at(-1)?.id as number, BOB)
  assert.equal(h.tgf.answers.at(-1), 'Booked')
  assert.equal(h.calf.events.size, 0)

  let state = await h.ready(token)
  assert.deepEqual(plain(state.calendar), { status: 'busy', until: at(15, 30), next: at(15, 40), manual: true })
  assert.deepEqual(
    state.notices.map(({ id: _, ...n }) => n),
    [{ kind: 'booked', contact: 'Bob', start: at(15, 40), local: true }],
  )

  await h.incoming(3, 'Call me?')
  const pc = await h.preview(token, { messageId: (await h.ready(token)).inbox[0]?.id, option: 'offer' })
  assert.deepEqual(pc.slots, ['16:20', '17:00', 'Tomorrow 09:00'])

  const late = await h.preview(token, { bookingId: state.bookings[0]?.id })
  assert.equal(late.text, 'Running 10 min late. Moved our call to 15:50 (GMT+4).')
  assert.deepEqual(await h.send(token, late.id), { result: 'sent' })
  assert.equal((await h.ready(token)).bookings[0]?.start, at(15, 50))

  h.clock.now = at(15, 20)
  assert.equal((await h.req('DELETE', '/busy', { token })).status, 200)
  state = await h.ready(token)
  assert.deepEqual(plain(state.calendar), { status: 'not_connected' })
  assert.deepEqual(
    state.inbox[0]?.options.map((o) => o.id),
    ['busy', 'later_reply'],
  )
  assert.deepEqual(
    state.notices.filter((n) => n.kind !== 'booked').map(({ id: _, ...n }) => n),
    [
      {
        kind: 'meeting_over',
        bookings: [{ contact: 'Bob', start: at(15, 50) }],
        promised: ['Anna'],
        focus: false,
        task: null,
        replies: 2,
        stars: 0,
      },
    ],
  )
  assert.deepEqual(await h.send(token, pc.id), { result: 'blocked', reason: 'calendar_changed' })
})

test('focus is a manual busy block that reports its end and closes with a focus summary', async (t) => {
  const h = await setup(t)
  const token = await h.pair(TZ)
  await h.connection()
  for (const body of [{ minutes: 30, focus: true }, { minutes: 25 }, { minutes: 25, focus: 'yes' }])
    assert.equal((await h.req('POST', '/busy', { token, body })).status, 400)
  assert.equal((await h.req('POST', '/busy', { token, body: { minutes: 25, focus: true } })).status, 200)
  let state = await h.ready(token)
  assert.deepEqual(state.focus, { until: at(15, 25), task: null, note: null, start: at(15) })
  assert.deepEqual(plain(state.calendar), { status: 'busy', until: at(15, 25), next: null, manual: true })
  // The backend keeps delivering messages; holding them back is the glasses' job.
  await h.incoming(1, 'News?')
  assert.equal((await h.ready(token)).inbox.length, 1)

  const summaries = async () =>
    (await h.ready(token)).notices.filter((n) => n.kind === 'meeting_over').map(({ id: _, ...n }) => n)
  const over = {
    kind: 'meeting_over',
    bookings: [],
    promised: [],
    focus: true,
    task: null,
    replies: 0,
    stars: 0,
    minutes: 25,
  }
  h.clock.now = at(15, 26)
  assert.equal((await h.ready(token)).focus, null)
  assert.deepEqual(await summaries(), [over])

  await h.req('POST', '/busy', { token, body: { minutes: 50, focus: true } })
  assert.equal((await h.ready(token)).focus?.until, at(16, 16))
  h.clock.now = at(15, 40)
  await h.req('DELETE', '/busy', { token })
  assert.equal((await h.ready(token)).focus, null)
  // Ended early: the summary counts the minutes actually focused.
  assert.deepEqual(await summaries(), [over, { ...over, minutes: 14 }])

  await h.req('POST', '/busy', { token, body: { minutes: 30 } })
  state = await h.ready(token)
  assert.equal(state.focus, null)
  assert.equal(state.calendar.status, 'busy')
})

test('a database created before focus time gets the focus column', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'glancereply-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'old.db')
  const old = new DatabaseSync(path)
  old.exec('CREATE TABLE manual_busy (user_id INTEGER PRIMARY KEY, start_at INTEGER NOT NULL, end_at INTEGER NOT NULL)')
  old.exec('INSERT INTO manual_busy VALUES (1, 0, 1)')
  old.close()
  for (let i = 0; i < 2; i++) {
    const db = openDb(path)
    const row = db.get<{ focus: number; task_id: null; event_id: null }>('SELECT * FROM manual_busy WHERE user_id = 1')
    assert.deepEqual([row?.focus, row?.task_id, row?.event_id], [0, null, null])
    db.close()
  }
})

test('Later during a busy block brings the message back when it ends; outside a block it drops it', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  await h.incoming(1, 'First')
  await h.incoming(2, 'Second', BOB, 'Bob')
  const [first, second] = (await h.ready(token)).inbox.map((m) => m.id)
  assert.equal((await h.req('POST', `/messages/${first}/skip`, { token })).status, 200)
  assert.equal((await h.req('POST', `/messages/${second}/skip`, { token })).status, 200)
  assert.deepEqual((await h.ready(token)).inbox, [])
  // An edit, and an answer written on the phone, still reach a message that is put off.
  await h.update({
    edited_business_message: {
      message_id: 1,
      business_connection_id: 'c1',
      chat: { id: ANNA, type: 'private' },
      from: { id: ANNA },
      text: 'First, edited',
    },
  })
  await h.update({
    business_message: {
      message_id: 9,
      business_connection_id: 'c1',
      chat: { id: BOB, type: 'private' },
      from: { id: WEARER },
      text: 'On it',
    },
  })
  h.clock.now = at(15, 31)
  assert.deepEqual(
    (await h.ready(token)).inbox.map((m) => [m.contact, m.text]),
    [['Anna', 'First, edited']],
  )
  assert.equal((await h.req('POST', `/messages/${first}/skip`, { token })).status, 200)
  h.clock.now = at(15, 32)
  assert.deepEqual((await h.ready(token)).inbox, [])
  assert.equal(h.db.get<{ text: string | null }>('SELECT text FROM messages WHERE id = ?', first as number)?.text, null)
})

test('a promise to reply leaves one follow-up per contact until it is kept', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  const answer = async (id: number, option: string, from = ANNA, name = 'Anna') => {
    await h.incoming(id, 'Call?', from, name)
    const message = (await h.ready(token)).inbox.at(-1)
    const p = await h.preview(token, { messageId: message?.id, option })
    assert.deepEqual(await h.send(token, p.id), { result: 'sent' })
  }
  const owed = async () => (await h.ready(token)).followUps.map((f) => f.contact)
  await answer(1, 'after')
  await answer(2, 'after')
  await answer(3, 'after', BOB, 'Bob')
  assert.deepEqual(await owed(), ['Anna', 'Bob'])

  const anna = (await h.ready(token)).followUps[0]?.id
  assert.equal((await h.req('DELETE', `/followups/${anna}`)).status, 401)
  assert.equal((await h.req('DELETE', `/followups/${anna}`, { token })).status, 200)
  assert.deepEqual(await owed(), ['Bob'])
  // Writing to the contact from the phone keeps the promise.
  await h.update({
    business_message: {
      message_id: 9,
      business_connection_id: 'c1',
      chat: { id: BOB, type: 'private' },
      from: { id: WEARER },
      text: 'Here I am',
    },
  })
  assert.deepEqual(await owed(), [])
  // So does a real answer from the glasses.
  await answer(4, 'after')
  await answer(5, 'offer')
  assert.deepEqual(await owed(), [])
  await answer(6, 'after')
  h.clock.now += 8 * DAY
  assert.deepEqual(await owed(), [])
})

test('times are offered to a promised contact from the follow-up, which the send settles', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  await h.incoming(1, 'Call?', ANNA, 'Anna')
  const message = (await h.ready(token)).inbox[0]
  const promise = await h.preview(token, { messageId: message?.id, option: 'after' })
  assert.deepEqual(await h.send(token, promise.id), { result: 'sent' })
  const id = (await h.ready(token)).followUps[0]?.id
  assert.equal((await h.req('POST', '/previews', { token, body: { followUpId: 'x' } })).status, 400)
  assert.equal((await h.req('POST', '/previews', { token, body: { followUpId: 999 } })).status, 404)
  const offer = await h.preview(token, { followUpId: id })
  assert.equal(offer.messageId, null)
  assert.equal(offer.contact, 'Anna')
  assert.ok(offer.slots.length > 0)
  assert.deepEqual(await h.send(token, offer.id), { result: 'sent' })
  assert.ok(h.tgf.sent.at(-1)?.buttons.length)
  assert.deepEqual((await h.ready(token)).followUps, [])
  // Past Telegram's 24 h reply window the chat cannot be written to.
  await h.incoming(2, 'Call?', ANNA, 'Anna')
  const next = (await h.ready(token)).inbox[0]
  assert.deepEqual(await h.send(token, (await h.preview(token, { messageId: next?.id, option: 'after' })).id), {
    result: 'sent',
  })
  const late = (await h.ready(token)).followUps[0]?.id
  h.clock.now += DAY
  const expired = await h.req<{ error: string }>('POST', '/previews', { token, body: { followUpId: late } })
  assert.equal(expired.status, 409)
  assert.equal(expired.json.error, 'window_expired')
})

test('tasks are added in the Mini App, picked for focus and completed from either side', async (t) => {
  const h = await setup(t)
  const token = await h.pair(TZ)
  await h.connection()
  type Added = { id: number; title: string; error?: string }
  const add = (title: unknown) => h.req<Added>('POST', '/tasks', { tma: h.tma(), body: { title } })
  for (const bad of ['', '   ', 'x'.repeat(61), 5]) assert.equal((await add(bad)).status, 400)
  // The phone page of the glasses app adds tasks too (see its own test); only a request with no credentials is refused.
  assert.equal((await h.req('POST', '/tasks', { body: { title: 'From nobody' } })).status, 401)
  const report = (await add('  Write   report ')).json
  assert.equal(report.title, 'Write report')
  const slides = (await add('Slides')).json
  const brief = ({ id, title }: Added) => ({ id, title })
  assert.deepEqual((await h.ready(token)).tasks, [brief(report), brief(slides)])
  assert.deepEqual((await h.req<Me>('GET', '/me', { tma: h.tma() })).json.tasks, [report, slides])

  const focus = (body: object) => h.req('POST', '/busy', { token, body: { minutes: 25, focus: true, ...body } })
  assert.equal((await focus({ taskId: 999 })).status, 404)
  assert.equal((await focus({ taskId: 'x' })).status, 400)
  assert.equal((await h.req('POST', '/busy', { token, body: { minutes: 30, taskId: report.id } })).status, 400)
  assert.equal((await focus({ taskId: report.id })).status, 200)
  assert.deepEqual((await h.ready(token)).focus, { until: at(15, 25), task: 'Write report', note: null, start: at(15) })
  h.clock.now = at(15, 26)
  assert.deepEqual(
    (await h.ready(token)).notices.map(({ id: _, ...n }) => n),
    [
      {
        kind: 'meeting_over',
        bookings: [],
        promised: [],
        focus: true,
        task: brief(report),
        replies: 0,
        stars: 0,
        minutes: 25,
      },
    ],
  )

  assert.equal((await h.req('DELETE', `/tasks/${report.id}`)).status, 401)
  assert.equal((await h.req('DELETE', `/tasks/${report.id}`, { token })).status, 200)
  assert.equal((await h.req('DELETE', `/tasks/${slides.id}`, { tma: h.tma() })).status, 200)
  assert.deepEqual((await h.ready(token)).tasks, [])
  for (let i = 0; i < 50; i++) assert.equal((await add(`Task ${i}`)).status, 200)
  const full = await add('One too many')
  assert.deepEqual([full.status, full.json.error], [409, 'too_many'])
  assert.ok(!h.logs.join('\n').includes('Write report'))
})

test('focus can be put into the calendar, is cut short when ended early, and a failed update is shown', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  h.clock.now = at(15, 31)
  await h.req('POST', '/busy', { token, body: { minutes: 25, focus: true } })
  assert.equal(h.calf.events.size, 0)
  await h.req('DELETE', '/busy', { token })

  assert.equal((await h.req('PATCH', '/settings', { tma: h.tma(), body: { focusEvent: true } })).status, 200)
  await h.req('POST', '/busy', { token, body: { minutes: 50, focus: true } })
  assert.deepEqual([...h.calf.events.values()], [{ start: at(15, 31), end: at(16, 21) }])
  assert.deepEqual(h.calf.titles, ['Focus time'])
  h.clock.now = at(15, 45)
  await h.req('DELETE', '/busy', { token })
  assert.deepEqual([...h.calf.events.values()], [{ start: at(15, 31), end: at(15, 45) }])
  let s = await h.ready(token)
  assert.deepEqual(plain(s.calendar), { status: 'free', next: null })
  assert.ok(!s.notices.some((n) => n.kind === 'focus_calendar_failed'))

  await h.req('POST', '/busy', { token, body: { minutes: 25, focus: true } })
  h.clock.now = at(15, 50)
  h.calf.fail = true
  await h.req('DELETE', '/busy', { token })
  h.calf.fail = false
  s = await h.ready(token)
  assert.ok(s.notices.some((n) => n.kind === 'focus_calendar_failed'))
  // The calendar still holds the whole block, so the wearer stays busy, and the notice says why.
  assert.equal(s.focus, null)
  assert.deepEqual(plain(s.calendar), { status: 'busy', until: at(16, 10), next: null, manual: false })
})

test('during focus, an auto-reply offers free times after the session, once per contact, and a booking shows', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  h.clock.now = at(15, 31)
  // Right after focus, but too close to fit a call with its gap: the offer must skip it.
  h.calf.busy = [{ start: at(16, 10), end: at(16, 40) }]
  await h.req('POST', '/busy', { token, body: { minutes: 25, focus: true } })
  await h.incoming(1, 'hi', BOB, 'Bob')
  assert.equal(h.tgf.sent.length, 0, 'off by default')

  const patch = { focusAutoReply: true, urgentPrice: 10 }
  assert.equal((await h.req('PATCH', '/settings', { tma: h.tma(), body: patch })).status, 200)
  await h.incoming(2, 'can we talk?')
  await h.incoming(3, 'today?')
  assert.equal(h.tgf.sent.length, 1, 'one reply per contact per session')
  const auto = h.tgf.sent[0]
  assert.equal(auto?.chat, ANNA)
  assert.equal(auto?.text, 'Busy till 15:56 (GMT+4). Free for a call at:')
  assert.deepEqual(
    auto?.buttons.map((b) => b.text),
    ['16:50', '17:30', 'Tomorrow 09:00', 'Urgent · 10 ⭐'],
  )
  // The messages still wait for the wearer.
  assert.equal((await h.ready(token)).inbox.length, 3)

  await h.incoming(4, 'hello again', BOB, 'Bob')
  assert.equal(h.tgf.sent.length, 2)

  const first = auto?.buttons[0]
  const replyId = (first && 'data' in first ? first.data : '').split(':')[1] as string
  await h.press(replyId, 0, auto?.id as number)
  const s = await h.ready(token)
  assert.ok(s.notices.some((n) => n.kind === 'booked' && n.contact === 'Anna' && n.start === at(16, 50)))
  assert.ok(s.focus)

  await h.req('DELETE', '/busy', { token })
  await h.incoming(5, 'thanks', BOB, 'Bob')
  assert.equal(h.tgf.sent.length, 2, 'nothing outside focus')
})

test('a block ended early closes its Urgent offers, so the next block offers Urgent again', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  h.clock.now = at(15, 31)
  h.calf.busy = []
  await h.req('PATCH', '/settings', { tma: h.tma(), body: { focusAutoReply: true, urgentPrice: 10 } })
  const urgent = () => h.tgf.sent.at(-1)?.buttons.some((b) => b.text === 'Urgent · 10 ⭐')

  await h.req('POST', '/busy', { token, body: { minutes: 50, focus: true } })
  await h.incoming(1, 'hi')
  assert.ok(urgent())
  await h.req('DELETE', '/busy', { token })

  h.clock.now = at(15, 40)
  await h.req('POST', '/busy', { token, body: { minutes: 50, focus: true } })
  await h.incoming(2, 'hi again')
  assert.equal(h.tgf.sent.length, 2)
  assert.ok(urgent())
})

test('the focus auto-reply holds its rules at the edges', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  h.calf.busy = []
  h.clock.now = at(15, 31)
  await h.req('PATCH', '/settings', { tma: h.tma(), body: { focusAutoReply: true } })
  await h.req('POST', '/busy', { token, body: { minutes: 25, focus: true } })

  // Two messages at once, while the calendar is being read: one reply.
  h.calf.delay = 20
  await Promise.all([h.incoming(1, 'a'), h.incoming(2, 'b')])
  h.calf.delay = 0
  assert.equal(h.tgf.sent.length, 1)
  assert.equal(h.tgf.sent[0]?.text, 'Busy till 15:56 (GMT+4). Free for a call at:')
  assert.equal(h.tgf.sent[0]?.buttons.length, 3, 'no Urgent button without a price')

  // A failed send is not a reply: a repeated update does not retry it, the next message does.
  h.tgf.mode = 'fail'
  await h.incoming(3, 'x', BOB, 'Bob')
  h.tgf.mode = 'ok'
  await h.incoming(3, 'x', BOB, 'Bob')
  assert.equal(h.tgf.sent.length, 1)
  await h.incoming(4, 'y', BOB, 'Bob')
  assert.equal(h.tgf.sent.length, 2)

  // An unreadable calendar gives no time and no Urgent button.
  await h.req('PATCH', '/settings', { tma: h.tma(), body: { urgentPrice: 10 } })
  h.calf.fail = true
  await h.incoming(5, 'z', 400, 'Cleo')
  h.calf.fail = false
  assert.deepEqual([h.tgf.sent[2]?.text, h.tgf.sent[2]?.buttons], ["Can't talk right now.", []])

  // No time fits in the next days: the reply promises an answer, and the follow-up says so.
  h.calf.busy = [{ start: at(15), end: at(23, 0, 28) }]
  await h.incoming(6, 'w', 500, 'Dan')
  assert.match(h.tgf.sent[3]?.text ?? '', /^Busy till .+\. Will reply after\.$/)
  assert.ok((await h.ready(token)).followUps.some((f) => f.contact === 'Dan'))

  // Without the right to reply, nothing goes out.
  await h.connection({ reply: false })
  await h.incoming(7, 'v', 600, 'Eve')
  assert.equal(h.tgf.sent.length, 4)
})

test('the focus auto-reply offers times without a calendar, and the booking is kept locally', async (t) => {
  const h = await setup(t)
  const token = await h.pair(TZ)
  await h.connection()
  h.clock.now = at(15, 31)
  await h.req('PATCH', '/settings', { tma: h.tma(), body: { focusAutoReply: true } })
  await h.req('POST', '/busy', { token, body: { minutes: 25, focus: true } })
  await h.incoming(1, 'call?')
  const auto = h.tgf.sent[0]
  assert.equal(auto?.buttons[0]?.text, '16:10')
  const first = auto?.buttons[0]
  await h.press((first && 'data' in first ? first.data : '').split(':')[1] as string, 0, auto?.id as number)
  const s = await h.ready(token)
  assert.ok(s.notices.some((n) => n.kind === 'booked' && n.local))
})

test('the Mini App gets a week of focus: minutes, sessions and the messages it held back', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  const week = async () => (await h.req<Me>('GET', '/me', { tma: h.tma() })).json.today.week
  const empty = await week()
  assert.equal(empty.length, 7)
  assert.ok(empty.every((d) => d.minutes === 0 && d.sessions === 0))
  assert.equal(empty.at(-1)?.day, '2026-11-25')

  h.clock.now = at(15, 31)
  await h.req('POST', '/busy', { token, body: { minutes: 25, focus: true } })
  await h.ready(token)
  await h.incoming(1, 'News?')
  h.clock.now = at(15, 41)
  await h.req('DELETE', '/busy', { token })
  await h.ready(token)
  // Counted once, however often the state is read after the session.
  await h.ready(token)
  assert.deepEqual((await week()).at(-1), { day: '2026-11-25', minutes: 10, sessions: 1, held: 1, stars: 0 })
  assert.ok(!h.logs.join('\n').includes('News?'))
})

test('the phone page of the glasses app adds a task, switches Easy read and reads the week, and no more', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  const added = await h.req<{ id: number }>('POST', '/tasks', { token, body: { title: 'Deck' } })
  assert.equal(added.status, 200)
  assert.deepEqual((await h.ready(token)).tasks, [{ id: added.json.id, title: 'Deck' }])

  assert.equal((await h.req('PATCH', '/settings', { token, body: { easyRead: true } })).status, 200)
  const s = await h.ready(token)
  assert.equal(s.easyRead, true)
  assert.equal(s.week?.length, 7)
  assert.equal(s.week?.at(-1)?.day, '2026-11-25')

  // A device token changes nothing else in the settings, alone or next to Easy read.
  for (const body of [{ callMinutes: 60 }, { easyRead: false, urgentPrice: 25 }, {}, null]) {
    const refused = await h.req<{ error: string }>('PATCH', '/settings', { token, body })
    assert.deepEqual([refused.status, refused.json.error], [403, 'forbidden'])
  }
  const me = (await h.req<Me>('GET', '/me', { tma: h.tma() })).json
  assert.deepEqual([me.settings.easyRead, me.settings.callMinutes, me.settings.urgentPrice], [true, 30, 0])
  assert.equal((await h.req('PATCH', '/settings', { body: { easyRead: false } })).status, 401)
  assert.equal((await h.req('POST', '/tasks', { body: { title: 'No' } })).status, 401)
})

test('focus that ends inside a calendar meeting, or that a new block replaces, still counts in the week', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  const today = async () => (await h.req<Me>('GET', '/me', { tma: h.tma() })).json.today.week.at(-1)
  // The calendar meeting runs till 15:30, so the block does not end with the session.
  await h.req('POST', '/busy', { token, body: { minutes: 25, focus: true } })
  h.clock.now = at(15, 26)
  // Read from the Mini App alone: the glasses need not be on for the session to count.
  assert.deepEqual(await today(), { day: '2026-11-25', minutes: 25, sessions: 1, held: 0, stars: 0 })

  h.clock.now = at(15, 40)
  await h.req('POST', '/busy', { token, body: { minutes: 50, focus: true } })
  h.clock.now = at(15, 50)
  await h.req('POST', '/busy', { token, body: { minutes: 30 } })
  assert.deepEqual(await today(), { day: '2026-11-25', minutes: 35, sessions: 2, held: 0, stars: 0 })

  // A start that is ended within the same minute is not a session.
  await h.req('POST', '/busy', { token, body: { minutes: 25, focus: true } })
  await h.req('DELETE', '/busy', { token })
  assert.equal((await today())?.sessions, 2)
})

test('a task is planned for a day, is due from that day on, and brings its note into focus', async (t) => {
  const h = await setup(t)
  const token = await h.pair(TZ)
  type Added = { id: number; title: string; day: string | null; note: string }
  const add = (body: object) => h.req<Added>('POST', '/tasks', { tma: h.tma(), body })
  for (const bad of [
    { day: '2026-02-31' },
    { day: 'tomorrow' },
    { day: 20261126 },
    { note: 7 },
    { note: 'x'.repeat(2001) },
  ])
    assert.equal((await add({ title: 'Bad', ...bad })).status, 400)
  const someday = (await add({ title: 'Someday' })).json
  const later = (await add({ title: 'Thursday', day: '2026-11-26' })).json
  const today = (await add({ title: 'Deck', day: '2026-11-25', note: ' Open with the numbers.\n\nThen the ask. ' }))
    .json
  assert.deepEqual([someday.day, someday.note, today.note], [null, '', 'Open with the numbers.\n\nThen the ask.'])
  // The Mini App sees the whole plan in day order; the glasses see only what is due.
  const planned = (await h.req<Me>('GET', '/me', { tma: h.tma() })).json.tasks
  assert.deepEqual(planned, [today, later, someday])
  const due = async () => (await h.ready(token)).tasks.map((task) => task.title)
  assert.deepEqual(await due(), ['Deck', 'Someday'])

  await h.req('POST', '/busy', { token, body: { minutes: 25, focus: true, taskId: today.id } })
  assert.equal((await h.ready(token)).focus?.note, 'Open with the numbers.\n\nThen the ask.')
  await h.req('POST', '/busy', { token, body: { minutes: 25, focus: true, taskId: someday.id } })
  assert.equal((await h.ready(token)).focus?.note, null)

  // The day turns at the wearer's midnight, and an unfinished task stays due.
  h.clock.now = at(23, 59)
  assert.deepEqual(await due(), ['Deck', 'Someday'])
  h.clock.now = at(0, 1, 26)
  assert.deepEqual(await due(), ['Deck', 'Thursday', 'Someday'])
  assert.ok(!h.logs.join('\n').includes('Open with the numbers'))
})

test('tasks and follow-ups of one wearer cannot be read or removed by another', async (t) => {
  const h = await setup(t)
  const token = await h.pair(TZ)
  await h.connection()
  const task = (await h.req<{ id: number }>('POST', '/tasks', { tma: h.tma(), body: { title: 'Mine' } })).json
  await h.incoming(1, 'Hi')
  await h.req('POST', '/busy', { token, body: { minutes: 30 } })
  const p = await h.preview(token, { messageId: (await h.ready(token)).inbox[0]?.id, option: 'after' })
  await h.send(token, p.id)
  const followUp = (await h.ready(token)).followUps[0]?.id

  const OTHER = 777
  const other = await h.req('POST', '/pair/start')
  await h.req('POST', '/pair/confirm', { tma: h.tma(OTHER), body: { code: other.json.code } })
  const otherToken = other.json.token
  assert.deepEqual((await h.ready(otherToken)).tasks, [])
  assert.deepEqual((await h.ready(otherToken)).followUps, [])
  await h.req('DELETE', `/tasks/${task.id}`, { tma: h.tma(OTHER) })
  await h.req('DELETE', `/tasks/${task.id}`, { token: otherToken })
  await h.req('DELETE', `/followups/${followUp}`, { token: otherToken })
  const borrowed = { minutes: 25, focus: true, taskId: task.id }
  assert.equal((await h.req('POST', '/busy', { token: otherToken, body: borrowed })).status, 404)
  const mine = await h.ready(token)
  assert.deepEqual(mine.tasks, [{ id: task.id, title: 'Mine' }])
  assert.deepEqual(
    mine.followUps.map((f) => f.contact),
    ['Anna'],
  )

  // Disconnecting Telegram also forgets who was promised an answer.
  await h.req('DELETE', '/integrations/telegram', { tma: h.tma() })
  assert.deepEqual((await h.ready(token)).followUps, [])
})

test('settings and notices stored before focus time are read with safe defaults', async (t) => {
  const h = await setup(t)
  const token = await h.pair(TZ)
  const old = { timeZone: TZ, dayStart: '09:00', dayEnd: '19:00', callMinutes: 30, bufferMinutes: 10, tzSuffix: true }
  h.db.run('UPDATE users SET settings = ? WHERE id = ?', JSON.stringify({ ...old, calendars: [] }), WEARER)
  h.db.run(
    "INSERT INTO notices (id, user_id, payload, created) VALUES ('old', ?, ?, 0)",
    WEARER,
    JSON.stringify({ kind: 'meeting_over', bookings: [], promised: [] }),
  )
  const me = (await h.req<Me>('GET', '/me', { tma: h.tma() })).json
  assert.deepEqual(
    [me.settings.workDays, me.settings.breakStart, me.settings.breakEnd, me.settings.focusEvent],
    [[0, 1, 2, 3, 4, 5, 6], '', '', false],
  )
  assert.equal((await h.ready(token)).notices.length, 1)
})

test('manual busy on top of a connected calendar extends the block and still books in the calendar', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  h.clock.now = at(15, 31)
  assert.deepEqual(plain((await h.ready(token)).calendar), { status: 'free', next: null })
  await h.req('POST', '/busy', { token, body: { minutes: 45 } })
  assert.deepEqual(plain((await h.ready(token)).calendar), {
    status: 'busy',
    until: at(16, 16),
    next: null,
    manual: true,
  })
  await h.incoming(1, 'Call?')
  const p = await h.preview(token, { messageId: (await h.ready(token)).inbox[0]?.id, option: 'offer' })
  assert.deepEqual(p.slots, ['16:30', '17:10', 'Tomorrow 09:00'])
  await h.send(token, p.id)
  await h.press(p.id, 0, h.tgf.sent.at(-1)?.id as number)
  assert.deepEqual([...h.calf.events.values()], [{ start: at(16, 30), end: at(17) }])
  await h.req('DELETE', '/busy', { token })
  assert.deepEqual(plain((await h.ready(token)).calendar), { status: 'free', next: at(16, 30) })
})

test('failure states: no reply right, edited, deleted, 24 h window, disconnected bot', async (t) => {
  const h = await setup(t)
  const token = await h.pair()
  await h.connection()

  await h.incoming(1, 'Original')
  let m = (await h.ready(token)).inbox[0]
  const pe = await h.preview(token, { messageId: m?.id, option: 'busy' })
  h.clock.now += 1000
  await h.update({
    edited_business_message: {
      message_id: 1,
      business_connection_id: 'c1',
      chat: { id: ANNA, type: 'private' },
      from: { id: ANNA },
      text: 'Edited',
    },
  })
  m = (await h.ready(token)).inbox[0]
  assert.equal(m?.text, 'Edited')
  assert.ok(m?.edited)
  assert.deepEqual(await h.send(token, pe.id), { result: 'blocked', reason: 'message_changed' })

  const pd = await h.preview(token, { messageId: m?.id, option: 'busy' })
  await h.update({ deleted_business_messages: { business_connection_id: 'c1', chat: { id: ANNA }, message_ids: [1] } })
  assert.deepEqual((await h.ready(token)).inbox, [])
  assert.deepEqual(await h.send(token, pd.id), { result: 'blocked', reason: 'message_gone' })
  assert.equal(
    (await h.req('POST', '/previews', { token, body: { messageId: m?.id, option: 'busy' } })).json.error,
    'message_gone',
  )

  await h.incoming(2, 'Old')
  m = (await h.ready(token)).inbox[0]
  const po = await h.preview(token, { messageId: m?.id, option: 'busy' })
  h.clock.now += DAY + MIN
  assert.equal((await h.ready(token)).inbox[0]?.answerable, false)
  assert.deepEqual(await h.send(token, po.id), { result: 'blocked', reason: 'window_expired' })

  await h.incoming(3, 'Fresh')
  m = (await h.ready(token)).inbox.find((x) => x.text === 'Fresh')
  const pr = await h.preview(token, { messageId: m?.id, option: 'busy' })
  await h.connection({ reply: false })
  assert.equal((await h.ready(token)).telegram, 'no_reply_right')
  assert.deepEqual(await h.send(token, pr.id), { result: 'blocked', reason: 'no_reply_right' })

  await h.connection({ enabled: false })
  const s = await h.ready(token)
  assert.equal(s.telegram, 'not_connected')
  assert.deepEqual(s.inbox, [])
  await h.incoming(4, 'Ignored')
  assert.deepEqual((await h.ready(token)).inbox, [])
  assert.equal(h.tgf.sent.length, 0)

  assert.equal((await h.req('POST', '/telegram/webhook', { body: { update_id: 9 } })).status, 401)
})

test('settings change the offered slots; invalid settings are refused', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  await h.incoming(1, 'Call?')
  const id = (await h.ready(token)).inbox[0]?.id
  assert.equal((await h.req('PATCH', '/settings', { tma: h.tma(), body: { callMinutes: 60 } })).status, 200)
  assert.deepEqual((await h.preview(token, { messageId: id, option: 'offer' })).slots, [
    '15:40',
    '16:50',
    'Tomorrow 09:00',
  ])
  // 25 November 2026 is a Wednesday (3): with Wednesday as the only working day no time is offered tomorrow.
  await h.req('PATCH', '/settings', { tma: h.tma(), body: { workDays: [3] } })
  assert.deepEqual((await h.preview(token, { messageId: id, option: 'offer' })).slots, ['15:40', '16:50'])
  await h.req('PATCH', '/settings', {
    tma: h.tma(),
    body: { workDays: [1, 2, 3, 4, 5], breakStart: '15:30', breakEnd: '16:30' },
  })
  assert.deepEqual((await h.preview(token, { messageId: id, option: 'offer' })).slots, [
    '16:30',
    '17:40',
    'Tomorrow 09:00',
  ])
  await h.req('PATCH', '/settings', {
    tma: h.tma(),
    body: { callMinutes: 30, dayEnd: '16:00', tzSuffix: false, breakStart: '', breakEnd: '' },
  })
  const p = await h.preview(token, { messageId: id, option: 'offer' })
  assert.deepEqual(p.slots, ['Tomorrow 09:00'])
  assert.equal(p.text, 'Busy till 15:30. Free for a call at:')

  for (const bad of [
    { dayStart: '18:00', dayEnd: '09:00' },
    { callMinutes: 5 },
    { timeZone: 'Mars/Base' },
    { bufferMinutes: 90 },
    { workDays: [] },
    { workDays: [1, 1] },
    { workDays: [7] },
    { breakStart: '13:00' },
    { breakStart: '14:00', breakEnd: '13:00' },
    { focusEvent: 'yes' },
    { focusAutoReply: 1 },
  ]) {
    const r = await h.req('PATCH', '/settings', { tma: h.tma(), body: bad })
    assert.equal(r.status, 400)
    assert.equal(r.json.error, 'invalid_settings')
  }
  const me = await h.req('GET', '/me', { tma: h.tma() })
  assert.equal(me.json.settings.dayEnd, '16:00')
  assert.equal(me.json.calendar, 'connected')
  assert.deepEqual(me.json.calendars, [{ id: 'me@test', name: 'Me', selected: true }])
})

test('disconnecting, deleting and retention leave no message text, tokens or secrets behind', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  const secretText = 'Secret plans for Friday call'
  await h.incoming(1, secretText)
  const m = (await h.ready(token)).inbox[0]
  const p = await h.preview(token, { messageId: m?.id, option: 'busy' })
  await h.send(token, p.id)
  assert.equal(h.db.get<{ text: string | null }>('SELECT text FROM messages WHERE id = ?', m?.id as number)?.text, null)

  await h.incoming(2, 'Skipped one')
  const sk = (await h.ready(token)).inbox[0]
  await h.req('POST', `/messages/${sk?.id}/skip`, { token })
  h.clock.now = at(15, 31)
  // Skipped during the meeting, so it is back after it. Skipped again while free, it is dropped with its text.
  assert.deepEqual(
    (await h.ready(token)).inbox.map((message) => message.text),
    ['Skipped one'],
  )
  await h.req('POST', `/messages/${sk?.id}/skip`, { token })
  assert.equal(
    h.db.get<{ text: string | null }>('SELECT text FROM messages WHERE id = ?', sk?.id as number)?.text,
    null,
  )

  assert.equal((await h.req('DELETE', '/integrations/calendar', { tma: h.tma() })).status, 200)
  assert.deepEqual(h.calf.revoked, ['refresh-secret'])
  assert.deepEqual(plain((await h.ready(token)).calendar), { status: 'not_connected' })

  await h.incoming(3, 'After calendar')
  assert.deepEqual(
    (await h.ready(token)).inbox[0]?.options.map((o) => o.id),
    ['busy', 'later_reply'],
  )
  assert.equal((await h.req('DELETE', '/integrations/telegram', { tma: h.tma() })).status, 200)
  assert.deepEqual((await h.ready(token)).inbox, [])
  await h.incoming(4, 'Ignored')
  assert.deepEqual((await h.ready(token)).inbox, [])

  assert.equal((await h.req('POST', '/tasks', { tma: h.tma(), body: { title: 'Private task' } })).status, 200)
  assert.equal((await h.req('DELETE', '/account', { tma: h.tma() })).status, 200)
  assert.equal((await h.req('GET', '/state', { token })).status, 401)
  for (const table of [
    'users',
    'devices',
    'messages',
    'replies',
    'bookings',
    'notices',
    'connections',
    'manual_busy',
    'tasks',
    'followups',
    'urgent',
  ])
    assert.equal(h.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)?.n, 0, table)

  const logs = h.logs.join('\n')
  for (const leak of [secretText, 'Skipped one', 'Private task', token, 'refresh-secret', BOT])
    assert.ok(!logs.includes(leak), leak)
  assert.ok(!h.db.get<{ google: string }>('SELECT google FROM users')?.google)
})

test('oversized and malformed bodies, unknown routes and CORS preflight', async (t) => {
  const h = await setup(t)
  const token = await h.pair()
  const big = await h.req('POST', '/previews', { token, body: { pad: 'x'.repeat(70_000) } })
  assert.equal(big.status, 413)
  const raw = await h.raw('POST', '/previews', '{not json', { authorization: `Bearer ${token}` })
  assert.equal(raw.status, 400)
  assert.equal((await h.req('GET', '/nowhere')).status, 404)
  assert.equal((await h.req('POST', '/previews', { token, body: { messageId: 'x', option: 'offer' } })).status, 400)
  assert.equal((await h.req('POST', '/previews', { token, body: { messageId: 1, option: 'hack' } })).status, 400)
  assert.equal((await h.req('POST', '/previews/abc/send', { token, body: { key: 'k'.repeat(101) } })).status, 400)
  const preflight = await h.raw('OPTIONS', '/state', undefined, {})
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*')
})

test('malformed Telegram updates are ignored without storing anything', async (t) => {
  const h = await setup(t)
  const token = await h.pair()
  await h.connection()
  const hook = { 'x-telegram-bot-api-secret-token': SECRET }
  for (const body of [[], { update_id: 'x' }, { update_id: 2, business_message: { message_id: 1, chat: 'nope' } }])
    assert.equal((await h.req('POST', '/telegram/webhook', { body, headers: hook })).status, 200)
  assert.deepEqual((await h.ready(token)).inbox, [])
})

test('several deleted messages are removed by one update', async (t) => {
  const h = await setup(t)
  const token = await h.pair()
  await h.connection()
  await h.incoming(1, 'One')
  await h.incoming(2, 'Two')
  await h.incoming(3, 'Three')
  await h.update({
    deleted_business_messages: { business_connection_id: 'c1', chat: { id: ANNA }, message_ids: [1, 2, 99] },
  })
  assert.deepEqual(
    (await h.ready(token)).inbox.map((m) => m.text),
    ['Three'],
  )
})

test('corrupted stored data falls back to safe defaults', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  h.db.run("UPDATE users SET settings = '{broken', google = 'not-a-sealed-token' WHERE id = ?", WEARER)
  h.db.run("INSERT INTO notices (id, user_id, payload, created) VALUES ('n1', ?, 'garbage', 0)", WEARER)
  const s = await h.ready(token)
  assert.deepEqual(plain(s.calendar), { status: 'not_connected' })
  assert.equal(s.timeZone, 'UTC')
  assert.deepEqual(s.notices, [])
  assert.ok(h.logs.some((line) => line.includes('google_token_unreadable')))
  assert.ok(!h.logs.some((line) => line.includes('not-a-sealed-token')))
})

test('a path that is not a valid URL gets 400 and the server keeps running', async (t) => {
  const h = await setup(t)
  assert.equal((await h.raw('GET', '//%2e%2e%2f%2eenv', undefined, {})).status, 400)
  assert.equal((await h.raw('GET', '/health', undefined, {})).status, 200)
})

test('the Mini App is served and paths cannot escape its folder', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'glancereply-app-'))
  mkdirSync(join(dir, 'assets'))
  writeFileSync(join(dir, 'index.html'), '<p>mini app</p>')
  writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1)')
  writeFileSync(join(tmpdir(), 'glancereply-secret.txt'), 'secret')
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
    rmSync(join(tmpdir(), 'glancereply-secret.txt'), { force: true })
  })
  const h = await setup(t, dir)
  const index = await h.raw('GET', '/app/', undefined, {})
  assert.equal(index.status, 200)
  assert.equal(index.text, '<p>mini app</p>')
  const script = await h.raw('GET', '/app/assets/app.js', undefined, {})
  assert.equal(script.headers.get('content-type'), 'text/javascript; charset=utf-8')
  assert.equal((await h.raw('GET', '/app/settings', undefined, {})).text, '<p>mini app</p>')
  for (const path of ['/app/..%2Fglancereply-secret.txt', '/app/%2e%2e/glancereply-secret.txt', '/app/%E0%A4%A'])
    assert.equal((await h.raw('GET', path, undefined, {})).status, 404, path)
})

test('/start in the bot chat answers with a button that opens the Mini App; other messages are ignored', async (t) => {
  const h = await setup(t)
  const message = (text: string, type = 'private') => ({
    message_id: 1,
    chat: { id: ANNA, type },
    from: { id: ANNA, first_name: 'Anna' },
    text,
  })
  await h.update({ message: message('/start') })
  await h.update({ message: message('/start@GlanceReplyBot pair') })
  await h.update({ message: message('hello') })
  await h.update({ message: message('/start', 'group') })
  assert.deepEqual(h.tgf.apps, [
    { chat: ANNA, button: 'Open GlanceReply', url: 'https://glancereply.test/app/' },
    { chat: ANNA, button: 'Open GlanceReply', url: 'https://glancereply.test/app/' },
  ])
  assert.deepEqual(h.tgf.sent, [])
})

test('a practice message arrives once after pairing, answers without Telegram and is never counted', async (t) => {
  const h = await setup(t)
  const token = await h.pair(TZ, true)
  let s = await h.ready(token)
  const practice = s.inbox[0]
  assert.deepEqual(
    s.inbox.map((m) => [m.contact, m.practice, m.urgent]),
    [['Sam', true, false]],
  )
  assert.equal(s.telegram, 'not_connected')
  const first = await h.preview(token, { messageId: practice?.id, option: 'busy' })
  assert.deepEqual(await h.send(token, first.id), { result: 'sent' })
  assert.deepEqual(await h.send(token, first.id), { result: 'sent' })
  assert.deepEqual((await h.ready(token)).inbox, [])

  await h.pair(TZ, true)
  assert.deepEqual((await h.ready(token)).inbox, [])
  assert.equal((await h.req('POST', '/practice')).status, 401)
  assert.equal((await h.req('POST', '/practice', { tma: h.tma() })).status, 200)
  assert.equal((await h.req('POST', '/practice', { tma: h.tma() })).status, 200)
  await h.connection()
  await h.incoming(1, 'Real one')
  s = await h.ready(token)
  assert.deepEqual(
    s.inbox.map((m) => [m.contact, m.practice]),
    [
      ['Anna', false],
      ['Sam', true],
    ],
  )

  assert.equal((await h.req('PATCH', '/settings', { tma: h.tma(), body: { urgentPrice: 5 } })).status, 200)
  assert.equal((await h.req('POST', '/busy', { token, body: { minutes: 30 } })).status, 200)
  s = await h.ready(token)
  const again = s.inbox.find((m) => m.practice)
  assert.ok(again?.options.some((o) => o.id === 'offer'))
  const offer = await h.preview(token, { messageId: again?.id, option: 'after' })
  assert.equal(offer.urgent, null)
  assert.deepEqual(await h.send(token, offer.id), { result: 'sent' })
  assert.deepEqual((await h.ready(token)).followUps, [])

  assert.equal((await h.req('POST', '/practice', { tma: h.tma() })).status, 200)
  const third = (await h.ready(token)).inbox.find((m) => m.practice)
  assert.equal((await h.req('POST', `/messages/${third?.id}/skip`, { token })).status, 200)
  h.clock.now = at(15, 31)
  s = await h.ready(token)
  assert.deepEqual(
    s.inbox.map((m) => m.contact),
    ['Anna'],
  )
  const over = s.notices.find((n) => n.kind === 'meeting_over')
  assert.ok(over?.kind === 'meeting_over')
  assert.deepEqual([over.replies, over.promised], [0, []])
  assert.deepEqual(h.tgf.sent, [])
  assert.deepEqual(h.tgf.invoices, [])
})

test('the Mini App setup goes pair, Telegram, done, and stays done', async (t) => {
  const h = await setup(t)
  const step = async () => (await h.req<Me>('GET', '/me', { tma: h.tma() })).json.setup
  assert.equal(await step(), 'pair')
  await h.pair()
  assert.equal(await step(), 'telegram')
  await h.connection({ reply: false })
  assert.equal(await step(), 'telegram')
  await h.connection()
  assert.equal(await step(), 'done')
  assert.equal((await h.req('DELETE', '/integrations/telegram', { tma: h.tma() })).status, 200)
  assert.equal(await step(), 'done')
  assert.equal((await h.req('DELETE', '/account', { tma: h.tma() })).status, 200)
  assert.equal(await step(), 'pair')
})

test('Urgent: a priced button on busy replies, one paid pass, priority through the block, one refund', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  const price = (urgentPrice: unknown) => h.req('PATCH', '/settings', { tma: h.tma(), body: { urgentPrice } })
  for (const bad of [3, '5', -5, null]) assert.equal((await price(bad)).status, 400, String(bad))
  assert.equal((await h.req<Me>('GET', '/me', { tma: h.tma() })).json.settings.urgentPrice, 0)
  assert.equal((await price(10)).status, 200)

  await h.incoming(1, 'Call?')
  const p = await h.preview(token, { messageId: (await h.ready(token)).inbox[0]?.id, option: 'offer' })
  assert.equal(p.urgent, 10)
  assert.equal((await price(25)).status, 200)
  assert.deepEqual(await h.send(token, p.id), { result: 'sent' })
  const sent = h.tgf.sent.at(-1)
  const invoice = h.tgf.invoices[0]
  assert.equal(invoice?.stars, 10)
  assert.deepEqual(sent?.buttons.at(-1), { text: 'Urgent · 10 ⭐', url: 'https://t.me/$inv1' })
  assert.equal(sent?.buttons.length, 4)
  const passId = invoice?.payload as string

  await h.incoming(3, 'Bob here', BOB, 'Bob')
  await h.incoming(2, 'Hello?')
  let s = await h.ready(token)
  assert.deepEqual(
    s.inbox.map((m) => [m.contact, m.urgent]),
    [
      ['Bob', false],
      ['Anna', false],
    ],
  )
  const again = await h.preview(token, { messageId: s.inbox[1]?.id, option: 'busy' })
  assert.equal(again.urgent, null)

  const checkout = (o: object = {}) =>
    h.hook({
      pre_checkout_query: {
        id: 'pc',
        from: { id: ANNA },
        currency: 'XTR',
        total_amount: 10,
        invoice_payload: passId,
        ...o,
      },
    })
  await checkout({ from: { id: BOB } })
  await checkout({ total_amount: 5 })
  await checkout({ invoice_payload: 'unknown' })
  await checkout()
  assert.deepEqual(h.tgf.checkouts, [false, false, false, true])

  const pay = (payload: string, from: number, stars: number, charge: string) =>
    h.hook({
      message: {
        message_id: 50,
        chat: { id: from, type: 'private' },
        from: { id: from, first_name: 'X' },
        successful_payment: {
          currency: 'XTR',
          total_amount: stars,
          invoice_payload: payload,
          telegram_payment_charge_id: charge,
        },
      },
    })
  await pay(passId, ANNA, 10, 'charge-anna')
  await pay(passId, ANNA, 10, 'charge-anna')
  const stars = async () => (await h.req<Me>('GET', '/me', { tma: h.tma() })).json.today.week.at(-1)?.stars
  // A repeated payment update is counted once.
  assert.equal(await stars(), 10)
  s = await h.ready(token)
  assert.deepEqual(
    s.notices.filter((n) => n.kind === 'urgent').map(({ id: _, ...n }) => n),
    [{ kind: 'urgent', passId, contact: 'Anna', stars: 10, refunded: false }],
  )
  assert.deepEqual(h.tgf.markups, [{ message: sent?.id, buttons: sent?.buttons.slice(0, 3) }])
  assert.deepEqual(
    s.inbox.map((m) => [m.contact, m.urgent]),
    [
      ['Anna', true],
      ['Bob', false],
    ],
  )
  assert.equal(s.inbox.length, 2)
  await checkout()
  assert.equal(h.tgf.checkouts.at(-1), false)

  const bobReply = await h.preview(token, { messageId: s.inbox[1]?.id, option: 'busy' })
  assert.equal(bobReply.urgent, 25)
  assert.deepEqual(await h.send(token, bobReply.id), { result: 'sent' })
  assert.deepEqual(h.tgf.sent.at(-1)?.buttons, [{ text: 'Urgent · 25 ⭐', url: 'https://t.me/$inv2' }])
  const bobPass = h.tgf.invoices[1]?.payload as string
  const bobCheckout = () =>
    h.hook({
      pre_checkout_query: { id: 'pb', from: { id: BOB }, currency: 'XTR', total_amount: 25, invoice_payload: bobPass },
    })
  assert.equal((await price(0)).status, 200)
  await bobCheckout()
  assert.equal(h.tgf.checkouts.at(-1), false)
  assert.equal((await price(25)).status, 200)
  await bobCheckout()
  assert.equal(h.tgf.checkouts.at(-1), true)
  await pay(bobPass, BOB, 25, 'charge-bob')

  const refund = (id: string) => h.req('POST', `/urgent/${id}/refund`, { token })
  assert.equal((await h.req('POST', `/urgent/${passId}/refund`)).status, 401)
  assert.equal((await refund('nope')).status, 404)
  h.tgf.refundOk = false
  assert.equal((await refund(passId)).json.error, 'refund_failed')
  h.tgf.refundOk = true
  assert.equal((await refund(passId)).status, 200)
  assert.equal((await refund(passId)).status, 200)
  // Anna's 10 are taken back off the day; Bob's 25 stay.
  assert.equal(await stars(), 25)
  assert.deepEqual(h.tgf.refunds, [
    { user: ANNA, charge: 'charge-anna' },
    { user: ANNA, charge: 'charge-anna' },
  ])
  s = await h.ready(token)
  assert.equal(s.notices.find((n) => n.kind === 'urgent' && n.passId === passId && n.refunded) !== undefined, true)
  assert.equal(s.inbox[0]?.urgent, true)

  h.clock.now = at(15, 31)
  s = await h.ready(token)
  assert.ok(s.inbox.every((m) => !m.urgent))
  const over = s.notices.find((n) => n.kind === 'meeting_over')
  assert.ok(over?.kind === 'meeting_over')
  assert.deepEqual([over.replies, over.stars], [2, 25])
  await h.incoming(4, 'Free now?')
  const free = await h.preview(token, { messageId: (await h.ready(token)).inbox.at(-1)?.id, option: 'later_reply' })
  assert.equal(free.urgent, null)
  assert.deepEqual(h.tgf.apps, [])

  const logs = h.logs.join('\n')
  for (const leak of ['charge-anna', 'charge-bob', passId, bobPass]) assert.ok(!logs.includes(leak), leak)
  assert.equal((await h.req('DELETE', '/integrations/telegram', { tma: h.tma() })).status, 200)
  assert.equal(h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM urgent')?.n, 0)
})

test('a pass paid after its block ended lasts 30 minutes; booking edits keep an unpaid Urgent button', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  assert.equal((await h.req('PATCH', '/settings', { tma: h.tma(), body: { urgentPrice: 5 } })).status, 200)
  await h.incoming(1, 'Call?')
  const p = await h.preview(token, { messageId: (await h.ready(token)).inbox[0]?.id, option: 'offer' })
  await h.send(token, p.id)
  const sent = h.tgf.sent.at(-1)
  await h.press(p.id, 0, sent?.id as number)
  assert.deepEqual(h.tgf.edits.at(-1)?.buttons, [{ text: 'Urgent · 5 ⭐', url: 'https://t.me/$inv1' }])

  h.clock.now = at(15, 40)
  await h.ready(token)
  await h.hook({
    business_message: {
      message_id: 60,
      business_connection_id: 'c1',
      chat: { id: ANNA, type: 'private' },
      from: { id: ANNA, first_name: 'Anna' },
      successful_payment: {
        currency: 'XTR',
        total_amount: 5,
        invoice_payload: h.tgf.invoices[0]?.payload,
        telegram_payment_charge_id: 'c',
      },
    },
  })
  await h.incoming(2, 'Please?')
  let s = await h.ready(token)
  assert.deepEqual(
    s.inbox.map((m) => [m.text, m.urgent]),
    [['Please?', true]],
  )
  assert.deepEqual(h.tgf.markups.at(-1)?.buttons, [])
  h.clock.now = at(16, 11)
  s = await h.ready(token)
  assert.equal(s.inbox[0]?.urgent, false)
})

test('after the first meeting the bot tells the wearer about Urgent, once', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  await h.ready(token)
  h.clock.now = at(15, 31)
  await h.ready(token)
  assert.deepEqual(h.tgf.apps, [{ chat: WEARER, button: 'Open GlanceReply', url: 'https://glancereply.test/app/' }])
  assert.equal((await h.req('POST', '/busy', { token, body: { minutes: 30 } })).status, 200)
  await h.ready(token)
  h.clock.now = at(16, 10)
  const s = await h.ready(token)
  assert.equal(s.notices.filter((n) => n.kind === 'meeting_over').length, 2)
  assert.equal(h.tgf.apps.length, 1)
})

test('a database created before Urgent gets the new columns', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'glancereply-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'old.db')
  const old = new DatabaseSync(path)
  old.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, settings TEXT NOT NULL)')
  old.exec("INSERT INTO users VALUES (1, '{}')")
  old.close()
  const db = openDb(path)
  const row = db.get<{ practiced: number; onboarded: number; urgent_hint: number }>('SELECT * FROM users')
  assert.deepEqual([row?.practiced, row?.onboarded, row?.urgent_hint], [0, 0, 0])
  assert.ok(db.get("SELECT 1 FROM pragma_table_info('replies') WHERE name = 'urgent'"))
  db.close()
})

test('Urgent degrades safely: no link, a failed send, foreign payments and a failing hint change nothing', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  assert.equal((await h.req('PATCH', '/settings', { tma: h.tma(), body: { urgentPrice: 10 } })).status, 200)
  const passes = () => h.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM urgent')?.n

  await h.incoming(1, 'Call?')
  h.tgf.invoiceThrows = true
  const first = await h.preview(token, { messageId: (await h.ready(token)).inbox[0]?.id, option: 'offer' })
  assert.deepEqual(await h.send(token, first.id), { result: 'sent' })
  assert.ok(h.tgf.sent.at(-1)?.buttons.every((b) => 'data' in b))
  assert.equal(passes(), 0)
  assert.ok(h.logs.some((line) => line.includes('urgent_link_failed')))

  h.tgf.invoiceThrows = false
  await h.incoming(2, 'Hello?', BOB, 'Bob')
  h.tgf.mode = 'fail'
  const second = await h.preview(token, { messageId: (await h.ready(token)).inbox[0]?.id, option: 'busy' })
  assert.deepEqual(await h.send(token, second.id), { result: 'failed' })
  assert.equal(passes(), 0)

  h.tgf.mode = 'ok'
  assert.deepEqual(await h.send(token, second.id, 'retry'), { result: 'sent' })
  const payload = h.tgf.invoices.at(-1)?.payload as string
  const pay = (invoice_payload: string, currency: string, total_amount: number) =>
    h.hook({
      message: {
        message_id: 70,
        chat: { id: BOB, type: 'private' },
        from: { id: BOB },
        successful_payment: { currency, total_amount, invoice_payload, telegram_payment_charge_id: 'x' },
      },
    })
  await pay('unknown', 'XTR', 10)
  await pay(payload, 'USD', 10)
  await pay(payload, 'XTR', 0)
  await h.hook({
    pre_checkout_query: { id: 'q', from: { id: BOB }, currency: 'XTR', total_amount: -1, invoice_payload: payload },
  })
  assert.deepEqual(h.tgf.checkouts, [])
  assert.deepEqual((await h.ready(token)).notices, [])
  assert.ok((await h.ready(token)).inbox.every((m) => !m.urgent))

  h.tgf.appThrows = true
  await h.req('PATCH', '/settings', { tma: h.tma(), body: { urgentPrice: 0 } })
  h.clock.now = at(15, 31)
  assert.equal((await h.req('GET', '/state', { token })).status, 200)
  await new Promise((resolve) => setImmediate(resolve))
  assert.ok(h.logs.some((line) => line.includes('urgent_hint_failed')))
})

test('Easy read: off by default and for older accounts, validated, and reported to the glasses', async (t) => {
  const h = await setup(t)
  const token = await h.full()
  const set = (easyRead: unknown) => h.req('PATCH', '/settings', { tma: h.tma(), body: { easyRead } })
  const me = async () => (await h.req<Me>('GET', '/me', { tma: h.tma() })).json.settings.easyRead
  assert.equal(await me(), false)
  assert.equal((await h.ready(token)).easyRead, false)
  for (const bad of [1, 'true', null]) assert.equal((await set(bad)).status, 400, String(bad))
  assert.equal((await set(true)).status, 200)
  assert.equal(await me(), true)
  assert.equal((await h.ready(token)).easyRead, true)

  h.db.run('UPDATE users SET settings = ?', JSON.stringify({ timeZone: 'Asia/Dubai', dayEnd: '18:00' }))
  assert.equal(await me(), false)
  assert.equal((await h.ready(token)).easyRead, false)
  assert.equal((await h.req<Me>('GET', '/me', { tma: h.tma() })).json.settings.dayEnd, '18:00')
})

test('the Mini App polling /me asks Google for the calendar list once a minute, and retries after a failure', async (t) => {
  const h = await setup(t, null, MIN)
  await h.full()
  const lists = async () => (await h.req('GET', '/me', { tma: h.tma() })).json.calendars
  const entry = [{ id: 'me@test', name: 'Me', selected: true }]
  h.calf.lists = 0
  assert.deepEqual(await lists(), entry)
  assert.deepEqual(await lists(), entry)
  assert.equal(h.calf.lists, 1)

  h.clock.now += MIN
  h.calf.fail = true
  assert.deepEqual(await lists(), [])
  h.calf.fail = false
  assert.deepEqual(await lists(), entry)
  assert.equal(h.calf.lists, 3)
})

test('one offer goes to several waiting contacts from one calendar read and is sent with one request', async (t) => {
  const h = await setup(t, null, 60_000)
  const token = await h.full()
  const CARL = 400
  await h.incoming(1, 'Call?')
  await h.incoming(2, 'Call?', BOB, 'Bob')
  await h.incoming(3, 'Call?', CARL, 'Carl')
  const ids = (await h.ready(token)).inbox.filter((m) => !m.practice).map((m) => m.id)

  const tooMany = Array.from({ length: 21 }, (_, i) => i + 1)
  for (const body of [
    null,
    {},
    { messageIds: [] },
    { messageIds: ['1'] },
    { messageIds: [1.5] },
    { messageIds: tooMany },
  ])
    assert.equal((await h.req('POST', '/previews/batch', { token, body })).status, 400, JSON.stringify(body))
  assert.equal((await h.req('POST', '/previews/batch', { body: { messageIds: ids } })).status, 401)

  h.calf.reads = 0
  // An id that is not a waiting message of this wearer is left out.
  const batch = await h.req<Preview[]>('POST', '/previews/batch', { token, body: { messageIds: [...ids, 9999] } })
  assert.equal(batch.status, 200, JSON.stringify(batch.json))
  assert.equal(h.calf.reads, 1)
  assert.deepEqual(
    batch.json.map((p) => p.contact),
    ['Anna', 'Bob', 'Carl'],
  )
  assert.equal(new Set(batch.json.map((p) => `${p.text}|${p.slots.join()}`)).size, 1)
  const previewIds = batch.json.map((p) => p.id)

  for (const body of [
    { ids: [], key: 'k' },
    { ids: ['../x'], key: 'k' },
    { ids: [previewIds[0], previewIds[0]], key: 'k' },
    { ids: previewIds },
    { ids: previewIds, key: '' },
  ])
    assert.equal((await h.req('POST', '/previews/send', { token, body })).status, 400, JSON.stringify(body))

  h.calf.reads = 0
  const sent = await h.req<SendResult[]>('POST', '/previews/send', {
    token,
    body: { ids: [...previewIds, 'nope'], key: 'batch1' },
  })
  assert.deepEqual(sent.json, [
    { result: 'sent' },
    { result: 'sent' },
    { result: 'sent' },
    { result: 'blocked', reason: 'message_gone' },
  ])
  assert.equal(h.calf.reads, 1)
  assert.deepEqual(
    h.tgf.sent.slice(-3).map((m) => m.chat),
    [ANNA, BOB, CARL],
  )
  // Sending again changes nothing.
  const count = h.tgf.sent.length
  const again = await h.req<SendResult[]>('POST', '/previews/send', { token, body: { ids: previewIds, key: 'batch2' } })
  assert.deepEqual(
    again.json.map((r) => r.result),
    ['sent', 'sent', 'sent'],
  )
  assert.equal(h.tgf.sent.length, count)

  // Anna books a time; her next message is not offered times again, Bob's is.
  await h.press(previewIds[0] as string, 0, h.tgf.sent.at(-3)?.id as number)
  await h.incoming(4, 'One more thing', ANNA, 'Anna')
  await h.incoming(5, 'And?', BOB, 'Bob')
  const next = (await h.ready(token)).inbox.filter((m) => !m.practice).map((m) => m.id)
  const second = await h.req<Preview[]>('POST', '/previews/batch', { token, body: { messageIds: next } })
  assert.deepEqual(
    second.json.map((p) => p.contact),
    ['Bob'],
  )
})
