import type { Interval } from './slots.ts'

export type CalendarInfo = { id: string; name: string; primary: boolean; timeZone: string }

export interface Calendar {
  authUrl(state: string): string
  exchange(code: string): Promise<string>
  calendars(refreshToken: string): Promise<CalendarInfo[]>
  busy(refreshToken: string, ids: string[], from: number, to: number): Promise<Interval[]>
  create(refreshToken: string, title: string, start: number, end: number): Promise<string>
  move(refreshToken: string, eventId: string, start: number, end: number): Promise<void>
  // Times of the timed events in the primary calendar that overlap [from, to), by event id. Deleted events are left out.
  eventTimes(refreshToken: string, from: number, to: number): Promise<Map<string, Interval>>
  revoke(refreshToken: string): Promise<void>
}

export const SCOPES = [
  'https://www.googleapis.com/auth/calendar.freebusy',
  'https://www.googleapis.com/auth/calendar.events.owned',
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
]

const API = 'https://www.googleapis.com/calendar/v3'
const TIMEOUT = 10_000
// The most events Google returns in one page of a list.
const EVENTS_MAX = 2500

export class GoogleError extends Error {}

type TokenResponse = { access_token?: unknown; expires_in?: unknown; refresh_token?: unknown }
type GoogleConfig = { clientId: string; clientSecret: string; redirectUri: string }

const iso = (t: number) => new Date(t).toISOString()

// Holiday, birthday and other built-in calendars live under this domain. Free/busy answers "notFound" for them,
// and they hold only all-day entries that never make the wearer busy, so they are neither offered nor queried.
const isBuiltIn = (id: string) => id.endsWith('@group.v.calendar.google.com')

export function googleCalendar(config: GoogleConfig): Calendar {
  const accessTokens = new Map<string, { token: string; until: number }>()

  function remember(refreshToken: string, body: TokenResponse): string {
    if (typeof body.access_token !== 'string' || typeof body.expires_in !== 'number')
      throw new GoogleError('malformed token response')
    accessTokens.set(refreshToken, { token: body.access_token, until: Date.now() + (body.expires_in - 60) * 1000 })
    return body.access_token
  }

  async function tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, ...body }),
      signal: AbortSignal.timeout(TIMEOUT),
    })
    if (!response.ok) throw new GoogleError(`token request failed with ${response.status}`)
    return (await response.json()) as TokenResponse
  }

  async function accessToken(refreshToken: string): Promise<string> {
    const cached = accessTokens.get(refreshToken)
    if (cached && cached.until > Date.now()) return cached.token
    return remember(refreshToken, await tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken }))
  }

  async function api<T>(refreshToken: string, method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${API}${path}`, {
      method,
      headers: { authorization: `Bearer ${await accessToken(refreshToken)}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT),
    })
    if (response.status === 401) accessTokens.delete(refreshToken)
    if (!response.ok) throw new GoogleError(`${method} ${path.split('?')[0]} failed with ${response.status}`)
    return (await response.json()) as T
  }

  return {
    authUrl: (state) =>
      `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: config.redirectUri,
        response_type: 'code',
        scope: SCOPES.join(' '),
        access_type: 'offline',
        prompt: 'consent',
        state,
      })}`,

    async exchange(code) {
      const body = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: config.redirectUri })
      if (typeof body.refresh_token !== 'string') throw new GoogleError('no refresh token')
      remember(body.refresh_token, body)
      return body.refresh_token
    },

    async calendars(refreshToken) {
      const list = await api<{ items?: { id?: unknown; summary?: unknown; primary?: unknown; timeZone?: unknown }[] }>(
        refreshToken,
        'GET',
        '/users/me/calendarList?minAccessRole=freeBusyReader',
      )
      return (list.items ?? []).flatMap((c) =>
        typeof c.id === 'string' && !isBuiltIn(c.id)
          ? [
              {
                id: c.id,
                name: typeof c.summary === 'string' ? c.summary : c.id,
                primary: c.primary === true,
                timeZone: typeof c.timeZone === 'string' ? c.timeZone : 'UTC',
              },
            ]
          : [],
      )
    },

    async busy(refreshToken, ids, from, to) {
      const own = ids.filter((id) => !isBuiltIn(id))
      const items = (own.length ? own : ['primary']).map((id) => ({ id }))
      const result = await api<{
        calendars?: Record<string, { busy?: { start: string; end: string }[]; errors?: unknown[] }>
      }>(refreshToken, 'POST', '/freeBusy', { timeMin: iso(from), timeMax: iso(to), items })
      return Object.values(result.calendars ?? {}).flatMap((cal) => {
        if (cal.errors?.length) throw new GoogleError('free/busy returned a calendar error')
        return (cal.busy ?? []).map((b) => {
          const interval = { start: Date.parse(b.start), end: Date.parse(b.end) }
          if (!Number.isFinite(interval.start) || !Number.isFinite(interval.end))
            throw new GoogleError('free/busy returned an invalid time')
          return interval
        })
      })
    },

    async create(refreshToken, title, start, end) {
      const event = await api<{ id?: unknown }>(refreshToken, 'POST', '/calendars/primary/events', {
        summary: title,
        start: { dateTime: iso(start) },
        end: { dateTime: iso(end) },
      })
      if (typeof event.id !== 'string') throw new GoogleError('event created without an id')
      return event.id
    },

    async move(refreshToken, eventId, start, end) {
      await api(refreshToken, 'PATCH', `/calendars/primary/events/${encodeURIComponent(eventId)}`, {
        start: { dateTime: iso(start) },
        end: { dateTime: iso(end) },
      })
    },

    async eventTimes(refreshToken, from, to) {
      const query = new URLSearchParams({
        timeMin: iso(from),
        timeMax: iso(to),
        maxResults: String(EVENTS_MAX),
        fields: 'nextPageToken,items(id,start/dateTime,end/dateTime)',
      })
      const list = await api<{
        nextPageToken?: unknown
        items?: { id?: unknown; start?: { dateTime?: unknown }; end?: { dateTime?: unknown } }[]
      }>(refreshToken, 'GET', `/calendars/primary/events?${query}`)
      // A partial list would make the events past its end look deleted.
      if (list.nextPageToken !== undefined) throw new GoogleError('too many events to list')
      const times = new Map<string, Interval>()
      for (const item of list.items ?? []) {
        const start = Date.parse(String(item.start?.dateTime))
        const end = Date.parse(String(item.end?.dateTime))
        // All-day events have a date and no dateTime; GlanceReply never creates them.
        if (typeof item.id === 'string' && Number.isFinite(start) && Number.isFinite(end))
          times.set(item.id, { start, end })
      }
      return times
    },

    async revoke(refreshToken) {
      accessTokens.delete(refreshToken)
      await fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: refreshToken }),
        signal: AbortSignal.timeout(TIMEOUT),
      })
    },
  }
}
