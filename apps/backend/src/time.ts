export const MIN = 60_000

export type Parts = { y: number; m: number; d: number; h: number; min: number }

const formats = new Map<string, Intl.DateTimeFormat>()

function format(tz: string) {
  let f = formats.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
    })
    formats.set(tz, f)
  }
  return f
}

export function isTimeZone(tz: string): boolean {
  try {
    format(tz)
    return true
  } catch {
    return false
  }
}

export function parts(t: number, tz: string): Parts {
  const p: Record<string, number> = {}
  for (const x of format(tz).formatToParts(t)) if (x.type !== 'literal') p[x.type] = Number(x.value)
  return { y: p.year ?? 0, m: p.month ?? 0, d: p.day ?? 0, h: p.hour ?? 0, min: p.minute ?? 0 }
}

const asUtc = (p: Parts) => Date.UTC(p.y, p.m - 1, p.d, p.h, p.min)

export function offset(t: number, tz: string): number {
  return asUtc(parts(t, tz)) - Math.floor(t / MIN) * MIN
}

export function toUtc(p: Parts, tz: string): number {
  const local = asUtc(p)
  const guess = local - offset(local, tz)
  return local - offset(guess, tz)
}

export function startOfDay(t: number, tz: string, plusDays = 0): number {
  const p = parts(t, tz)
  return toUtc({ y: p.y, m: p.m, d: p.d + plusDays, h: 0, min: 0 }, tz)
}

export function atLocal(t: number, tz: string, hm: string, plusDays = 0): number {
  const p = parts(t, tz)
  const [h, min] = hm.split(':').map(Number)
  return toUtc({ y: p.y, m: p.m, d: p.d + plusDays, h: h ?? 0, min: min ?? 0 }, tz)
}

export function dayDiff(t: number, from: number, tz: string): number {
  const a = parts(t, tz)
  const b = parts(from, tz)
  return Math.round((Date.UTC(a.y, a.m - 1, a.d) - Date.UTC(b.y, b.m - 1, b.d)) / 86_400_000)
}

// 0 is Sunday, as in Date.getUTCDay.
export function weekday(t: number, tz: string): number {
  const p = parts(t, tz)
  return new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()
}

const pad = (n: number) => String(n).padStart(2, '0')

// The calendar date in the time zone, as YYYY-MM-DD. Such dates compare correctly as strings.
export function localDate(t: number, tz: string): string {
  const p = parts(t, tz)
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`
}

export function hhmm(t: number, tz: string): string {
  const p = parts(t, tz)
  return `${pad(p.h)}:${pad(p.min)}`
}

export function gmtLabel(t: number, tz: string): string {
  const o = Math.round(offset(t, tz) / MIN)
  if (o === 0) return 'GMT'
  const a = Math.abs(o)
  return `GMT${o > 0 ? '+' : '-'}${Math.floor(a / 60)}${a % 60 ? `:${pad(a % 60)}` : ''}`
}
