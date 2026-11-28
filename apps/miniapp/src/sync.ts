import type { Me } from '@glancereply/contract'

// The server clock moves on every response, so it is compared to the minute: a redraw then also moves
// the focus countdown, and an unchanged answer draws nothing.
const snapshot = (me: Me) => JSON.stringify({ ...me, today: { ...me.today, now: Math.floor(me.today.now / 60_000) } })

export const changed = (shown: Me | null, next: Me) => shown === null || snapshot(shown) !== snapshot(next)
