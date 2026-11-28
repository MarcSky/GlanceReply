import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import { GoogleError, googleCalendar, SCOPES } from './google.ts'

type Reply = { status?: number; body: unknown }
type Call = { url: string; method: string; auth: string | null }

function stubFetch(t: TestContext, respond: (url: string, method: string) => Reply) {
  const calls: Call[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    calls.push({ url, method, auth: new Headers(init?.headers).get('authorization') })
    const reply = respond(url, method)
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 })
  }) as typeof fetch
  t.after(() => {
    globalThis.fetch = original
  })
  return calls
}

const config = { clientId: 'id', clientSecret: 'secret', redirectUri: 'https://x.test/google/callback' }
const token = { access_token: 'access-1', expires_in: 3600, refresh_token: 'refresh-1' }

test('the consent link asks for offline access with minimal scopes', () => {
  const url = new URL(googleCalendar(config).authUrl('state-1'))
  assert.equal(url.searchParams.get('state'), 'state-1')
  assert.equal(url.searchParams.get('access_type'), 'offline')
  assert.equal(url.searchParams.get('scope'), SCOPES.join(' '))
  assert.equal(url.searchParams.get('redirect_uri'), config.redirectUri)
})

test('exchange returns the refresh token and refuses responses without one', async (t) => {
  let body: unknown = token
  stubFetch(t, () => ({ body }))
  const cal = googleCalendar(config)
  assert.equal(await cal.exchange('code'), 'refresh-1')
  body = { access_token: 'a', expires_in: 3600 }
  await assert.rejects(cal.exchange('code'), GoogleError)
})

test('busy times are parsed, the access token is reused, and a 401 forces a new one', async (t) => {
  let freeBusyStatus = 200
  const calls = stubFetch(t, (url) => {
    if (url.includes('oauth2.googleapis.com/token')) return { body: token }
    return {
      status: freeBusyStatus,
      body: {
        calendars: {
          primary: { busy: [{ start: '2026-11-25T10:30:00Z', end: '2026-11-25T11:30:00Z' }] },
        },
      },
    }
  })
  const cal = googleCalendar(config)
  const busy = await cal.busy('refresh-1', ['primary'], 0, 1)
  assert.deepEqual(busy, [{ start: Date.UTC(2026, 10, 25, 10, 30), end: Date.UTC(2026, 10, 25, 11, 30) }])
  await cal.busy('refresh-1', ['primary'], 0, 1)
  assert.equal(calls.filter((c) => c.url.includes('/token')).length, 1)
  assert.equal(calls.at(-1)?.auth, 'Bearer access-1')
  freeBusyStatus = 401
  await assert.rejects(cal.busy('refresh-1', ['primary'], 0, 1), GoogleError)
  freeBusyStatus = 200
  await cal.busy('refresh-1', ['primary'], 0, 1)
  assert.equal(calls.filter((c) => c.url.includes('/token')).length, 2)
})

test('calendar errors and invalid times are not treated as free time', async (t) => {
  let calendars: unknown = { primary: { errors: [{ reason: 'notFound' }] } }
  stubFetch(t, (url) => (url.includes('/token') ? { body: token } : { body: { calendars } }))
  const cal = googleCalendar(config)
  await assert.rejects(cal.busy('refresh-1', ['primary'], 0, 1), /calendar error/)
  calendars = { primary: { busy: [{ start: 'nonsense', end: '2026-11-25T11:30:00Z' }] } }
  await assert.rejects(cal.busy('refresh-1', ['primary'], 0, 1), /invalid time/)
})

test('events are created and moved on the primary calendar; malformed answers are refused', async (t) => {
  let eventBody: unknown = { id: 'ev1' }
  const calls = stubFetch(t, (url) => {
    if (url.includes('/token')) return { body: token }
    if (url.includes('calendarList'))
      return {
        body: { items: [{ id: 'me@x', summary: 'Me', primary: true, timeZone: 'Asia/Dubai' }, { summary: 'no id' }] },
      }
    return { body: eventBody }
  })
  const cal = googleCalendar(config)
  assert.equal(await cal.create('refresh-1', 'Call: Anna', 0, 1), 'ev1')
  await cal.move('refresh-1', 'ev/1', 0, 1)
  assert.equal(calls.at(-1)?.method, 'PATCH')
  assert.match(calls.at(-1)?.url ?? '', /\/calendars\/primary\/events\/ev%2F1$/)
  assert.deepEqual(await cal.calendars('refresh-1'), [
    { id: 'me@x', name: 'Me', primary: true, timeZone: 'Asia/Dubai' },
  ])
  eventBody = {}
  await assert.rejects(cal.create('refresh-1', 'Call', 0, 1), /without an id/)
})

test('built-in holiday and birthday calendars are never offered or queried', async (t) => {
  const holidays = 'en.cy#holiday@group.v.calendar.google.com'
  const bodies: unknown[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/token')) return new Response(JSON.stringify(token))
    if (url.includes('calendarList'))
      return new Response(
        JSON.stringify({
          items: [
            { id: 'me@x', summary: 'Me', primary: true, timeZone: 'Asia/Dubai' },
            { id: holidays, summary: 'Holidays' },
            { id: 'addressbook#contacts@group.v.calendar.google.com', summary: 'Birthdays' },
          ],
        }),
      )
    bodies.push(JSON.parse(String(init?.body)))
    return new Response(JSON.stringify({ calendars: { 'me@x': { busy: [] }, primary: { busy: [] } } }))
  }) as typeof fetch
  t.after(() => {
    globalThis.fetch = original
  })
  const cal = googleCalendar(config)
  assert.deepEqual(
    (await cal.calendars('refresh-1')).map((c) => c.id),
    ['me@x'],
  )
  await cal.busy('refresh-1', ['me@x', holidays], 0, 1)
  await cal.busy('refresh-1', [holidays], 0, 1)
  assert.deepEqual(
    bodies.map((b) => (b as { items: { id: string }[] }).items.map((i) => i.id)),
    [['me@x'], ['primary']],
  )
})

test('event times are listed in one request, all-day and malformed items skipped, a partial list refused', async (t) => {
  let page: unknown
  const calls = stubFetch(t, (url) => (url.includes('oauth2.googleapis.com/token') ? { body: token } : { body: page }))
  page = {
    items: [
      { id: 'ev1', start: { dateTime: '2026-11-25T10:30:00Z' }, end: { dateTime: '2026-11-25T11:00:00Z' } },
      { id: 'allday', start: { date: '2026-11-25' }, end: { date: '2026-11-26' } },
      { id: 'broken', start: { dateTime: 'soon' }, end: { dateTime: '2026-11-25T11:00:00Z' } },
      { start: { dateTime: '2026-11-25T10:30:00Z' }, end: { dateTime: '2026-11-25T11:00:00Z' } },
    ],
  }
  const cal = googleCalendar(config)
  const times = await cal.eventTimes('refresh-1', 0, 1)
  assert.deepEqual([...times], [['ev1', { start: Date.UTC(2026, 10, 25, 10, 30), end: Date.UTC(2026, 10, 25, 11) }]])
  const list = new URL(calls.at(-1)?.url ?? '')
  assert.equal(list.pathname, '/calendar/v3/calendars/primary/events')
  assert.equal(list.searchParams.get('timeMin'), new Date(0).toISOString())
  // A list cut into pages would make events past the first page look deleted.
  page = { items: [], nextPageToken: 'more' }
  await assert.rejects(cal.eventTimes('refresh-1', 0, 1), GoogleError)
})
