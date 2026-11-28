import assert from 'node:assert/strict'
import { test } from 'node:test'
import { offerRuns } from './paint.ts'

test('offers that overlap or touch share one outline, with every start kept', () => {
  assert.deepEqual(offerRuns([]), [])
  // Unsorted input: 14:20 overlaps 14:10, 14:40 touches the end of 14:20, 16:00 stands alone.
  assert.deepEqual(
    offerRuns([
      { start: 960, end: 990 },
      { start: 860, end: 890 },
      { start: 850, end: 880 },
      { start: 890, end: 920 },
    ]),
    [
      { start: 850, end: 920, starts: [850, 860, 890] },
      { start: 960, end: 990, starts: [960] },
    ],
  )
  // A shorter offer inside a longer one does not shorten the run.
  assert.deepEqual(
    offerRuns([
      { start: 0, end: 60 },
      { start: 10, end: 20 },
    ]),
    [{ start: 0, end: 60, starts: [0, 10] }],
  )
})

test('offerRuns leaves its input untouched', () => {
  const offers = [
    { start: 30, end: 60 },
    { start: 0, end: 30 },
  ]
  offerRuns(offers)
  assert.deepEqual(offers, [
    { start: 30, end: 60 },
    { start: 0, end: 30 },
  ])
})
