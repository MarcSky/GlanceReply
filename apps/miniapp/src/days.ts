export type Bucket = 'today' | 'upcoming' | 'any'

export type PlanDay = { value: string; label: string }

const DAY_MS = 86_400_000
const PLAN_DAYS = 7

export const dateLabel = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', timeZone: 'UTC' })

// The next seven dates in the wearer's time zone, as the YYYY-MM-DD values the backend stores.
// en-CA formats a date as YYYY-MM-DD.
export function planDays(now: number, timeZone: string): PlanDay[] {
  const today = Date.parse(new Intl.DateTimeFormat('en-CA', { timeZone }).format(now))
  return Array.from({ length: PLAN_DAYS }, (_, i) => {
    const date = new Date(today + i * DAY_MS)
    const label = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : dateLabel.format(date)
    return { value: date.toISOString().slice(0, 10), label }
  })
}

// A task left over from an earlier day counts as today's, as it does on the glasses.
export function bucketOf(day: string | null, today: string): Bucket {
  if (day === null) return 'any'
  return day <= today ? 'today' : 'upcoming'
}

// The Today heading: a greeting by the hour in the wearer's time zone.
export function greeting(now: number, timeZone: string): string {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone }).format(now))
  return hour >= 5 && hour < 12 ? 'Good morning' : hour >= 12 && hour < 18 ? 'Good afternoon' : 'Good evening'
}
