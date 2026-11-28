import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CalendarState } from '@glancereply/contract'
import { isCallRequest, LABEL_MAX, options, type ReplyCtx, replyText, TEXT } from './replies.ts'

const at = (h: number, m = 0, day = 25) => Date.UTC(2026, 10, day, h - 4, m)

const ctx = (calendar: CalendarState, slots: number[]): ReplyCtx => ({
  timeZone: 'Asia/Dubai',
  tzSuffix: true,
  now: at(15),
  calendar,
  slots,
})

const busy = ctx({ status: 'busy', until: at(15, 30), next: null, manual: false }, [
  at(15, 40),
  at(16, 20),
  at(9, 0, 26),
])

const states: ReplyCtx[] = [
  busy,
  ctx({ status: 'busy', until: at(18, 50), next: null, manual: false }, [at(9, 0, 26)]),
  ctx({ status: 'busy', until: at(18, 50), next: null, manual: true }, []),
  ctx({ status: 'free', next: at(16) }, [at(15, 10), at(16, 40), at(9, 0, 26)]),
  ctx({ status: 'not_connected' }, []),
  ctx({ status: 'unavailable' }, []),
]

test('every listed option has text, fits one line, and never carries a time without a calendar', () => {
  for (const c of states)
    for (const call of [true, false]) {
      const list = options(c, call)
      assert.ok(list.length >= 2)
      for (const o of list) {
        assert.ok(o.label.length <= LABEL_MAX, o.label)
        const text = replyText(c, o.id)
        assert.ok(text, `${c.calendar.status} ${o.id}`)
        if (c.calendar.status === 'not_connected' || c.calendar.status === 'unavailable')
          assert.doesNotMatch(text, /\d:\d\d/)
      }
    }
})

test('call requests put the slot offer first', () => {
  assert.deepEqual(
    options(busy, true).map((o) => o.id),
    ['offer', 'after', 'busy'],
  )
  assert.deepEqual(
    options(busy, false).map((o) => o.id),
    ['after', 'offer', 'busy'],
  )
  assert.equal(options(busy, true)[0]?.label, 'Offer 15:40 +2')
  assert.equal(options(states[1] as ReplyCtx, true)[0]?.label, 'Offer Tmrw 09:00')
})

test('call request detection', () => {
  assert.ok(isCallRequest('Hi! Can we have a quick call today?'))
  assert.ok(isCallRequest('Can we meet at 5?'))
  assert.ok(isCallRequest('Zoom later?'))
  assert.ok(!isCallRequest('Did you see the document?'))
  assert.ok(!isCallRequest('Recalled the invoice'))
})

test('the bot texts fit the limits Telegram sets', () => {
  // Telegram counts the caption after its HTML tags are parsed; counting with the tags is the stricter check.
  assert.ok(TEXT.welcome.length <= 1024)
  assert.ok(TEXT.botDescription.length <= 512)
  assert.ok(TEXT.botAbout.length <= 120)
})
