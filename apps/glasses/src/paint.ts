import type { Span } from '@glancereply/contract'
import { TEXT } from './i18n.ts'
import type { Art, Strip } from './screens.ts'

// Draws pictures for the lens: white on black, encoded as PNG. The host turns PNG into the glasses' grey levels;
// raw grey bytes showed only on and off in the simulator. Meaning is never carried by the dim level alone.
const FULL = '#fff'
const MID = '#9a9a9a'
const DIM = '#3c3c3c'
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'
// The smallest type in a picture. To be confirmed on real glasses, like the grey levels.
const SMALL = 14

export const HERO = { width: 160, height: 144 }
export const STRIP = { width: 576, height: 44 }

// One canvas per size, reused: the driver paints one picture at a time, so none is in use twice.
const canvases = new Map<string, HTMLCanvasElement>()

function canvas(width: number, height: number) {
  const key = `${width}x${height}`
  let c = canvases.get(key)
  if (!c) {
    c = document.createElement('canvas')
    c.width = width
    c.height = height
    canvases.set(key, c)
  }
  const g = c.getContext('2d') as CanvasRenderingContext2D
  g.setLineDash([])
  g.lineCap = 'butt'
  g.lineJoin = 'miter'
  g.textAlign = 'left'
  g.fillStyle = '#000'
  g.fillRect(0, 0, width, height)
  return { c, g }
}

// Large type shrinks until it fits the width.
function fit(g: CanvasRenderingContext2D, text: string, size: number, width: number) {
  for (let px = size; px >= 12; px -= 2) {
    g.font = `bold ${px}px ${FONT}`
    if (g.measureText(text).width <= width) return
  }
}

function ring(g: CanvasRenderingContext2D, art: Extract<Art, { kind: 'ring' }>) {
  const x = HERO.width / 2
  const y = 66
  const r = 56
  g.lineWidth = 10
  g.strokeStyle = DIM
  g.beginPath()
  g.arc(x, y, r, 0, Math.PI * 2)
  g.stroke()
  // The bright arc is the time left; it empties clockwise from the top.
  const share = Math.min(1, art.left / Math.max(art.total, 1))
  g.strokeStyle = FULL
  g.lineCap = 'round'
  g.beginPath()
  g.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * share)
  g.stroke()
  g.fillStyle = FULL
  g.textAlign = 'center'
  fit(g, String(art.left), 48, 84)
  g.fillText(String(art.left), x, y + 12)
  g.font = `16px ${FONT}`
  g.fillStyle = MID
  g.fillText(TEXT.minutes, x, y + 32)
  // Waiting messages as pips under the ring: a sense of the pile, not a number to chase.
  if (!art.waiting) return
  g.fillStyle = FULL
  const pips = Math.min(art.waiting, 5)
  for (let i = 0; i < pips; i++) {
    g.beginPath()
    g.arc(x - (pips - 1) * 7 + i * 14, 136, 4, 0, Math.PI * 2)
    g.fill()
  }
  if (art.waiting > 5) {
    g.font = `bold 12px ${FONT}`
    g.textAlign = 'left'
    g.fillText('+', x + (pips - 1) * 7 + 8, 140)
  }
}

function check(g: CanvasRenderingContext2D, art: Extract<Art, { kind: 'check' }>) {
  const x = HERO.width / 2
  g.strokeStyle = FULL
  g.lineWidth = 5
  // A booking kept only in GlanceReply gets a dashed circle: it is not in the calendar.
  if (art.local) g.setLineDash([8, 6])
  g.beginPath()
  g.arc(x, 44, 36, 0, Math.PI * 2)
  g.stroke()
  g.setLineDash([])
  g.lineWidth = 7
  g.lineCap = 'round'
  g.lineJoin = 'round'
  g.beginPath()
  g.moveTo(x - 17, 45)
  g.lineTo(x - 5, 57)
  g.lineTo(x + 18, 32)
  g.stroke()
  g.fillStyle = FULL
  g.textAlign = 'center'
  fit(g, art.time, 36, 150)
  g.fillText(art.time, x, 114)
  g.fillStyle = MID
  fit(g, art.contact, 16, 150)
  g.font = g.font.replace('bold ', '')
  g.fillText(art.contact, x, 138)
}

function big(g: CanvasRenderingContext2D, art: Extract<Art, { kind: 'big' }>) {
  const x = HERO.width / 2
  g.fillStyle = FULL
  g.textAlign = 'center'
  fit(g, art.text, 48, 150)
  g.fillText(art.text, x, 80)
  g.fillStyle = MID
  fit(g, art.caption, 16, 150)
  g.font = g.font.replace('bold ', '')
  g.fillText(art.caption, x, 112)
}

function strip(g: CanvasRenderingContext2D, art: Strip) {
  const { width } = STRIP
  // Whole pixels only: a fractional x smears every edge into grey, which the lens shows as a blur.
  const x = (t: number) => Math.round(((t - art.from) / (art.to - art.from)) * width)
  const bar = (span: { start: number; end: number }, top: number, height: number) => {
    const left = Math.max(0, x(span.start))
    const right = Math.min(width, x(span.end))
    if (right > left) g.fillRect(left, top, Math.max(2, right - left), height)
  }
  // Everything stands on the axis and nothing crosses it, so the labels below stay clear.
  g.fillStyle = MID
  g.fillRect(0, 26, width, 2)
  for (const span of art.busy) bar(span, 14, 12)
  // Calls booked through GlanceReply are brighter and taller than other busy time.
  g.fillStyle = FULL
  for (const span of art.mine) bar(span, 10, 16)
  // An offered slot is an outline as long as the call: free time the contact may take. Offers that overlap
  // share one outline with a notch at each start; separate outlines drawn over each other read as a tangle.
  g.strokeStyle = FULL
  g.fillStyle = FULL
  g.lineWidth = 2
  for (const run of offerRuns(art.offers)) {
    const left = x(run.start)
    g.strokeRect(left + 1, 5, Math.max(8, Math.min(width, x(run.end)) - left - 2), 20)
    for (const start of run.starts.slice(1)) g.fillRect(x(start), 4, 2, 6)
  }
  g.fillRect(x(art.now) - 1, 0, 3, 28)
  // Bold and as large as the strip allows: thin 12 px digits are the first thing to vanish on a lens.
  g.font = `bold ${SMALL}px ${FONT}`
  g.textAlign = 'center'
  for (const tick of art.ticks) {
    g.fillStyle = MID
    g.fillRect(x(tick.at), 29, 1, 4)
    g.fillText(tick.label, Math.min(Math.max(x(tick.at), 8), width - 8), 43)
  }
}

// Offers that overlap or touch, joined into runs. `starts` lists every offer's start in the run, first included.
export function offerRuns(offers: Span[]): { start: number; end: number; starts: number[] }[] {
  const runs: { start: number; end: number; starts: number[] }[] = []
  for (const span of [...offers].sort((a, b) => a.start - b.start)) {
    const last = runs.at(-1)
    if (last && span.start <= last.end) {
      last.end = Math.max(last.end, span.end)
      last.starts.push(span.start)
    } else {
      runs.push({ start: span.start, end: span.end, starts: [span.start] })
    }
  }
  return runs
}

// Two by two: a large number over a small word.
function tiles(g: CanvasRenderingContext2D, art: Extract<Art, { kind: 'tiles' }>) {
  const w = HERO.width / 2
  const h = HERO.height / 2
  g.textAlign = 'center'
  art.items.slice(0, 4).forEach((tile, i) => {
    const x = (i % 2) * w + w / 2
    const y = Math.floor(i / 2) * h
    g.fillStyle = FULL
    fit(g, tile.big, 30, w - 8)
    g.fillText(tile.big, x, y + 38)
    g.fillStyle = MID
    g.font = `${SMALL}px ${FONT}`
    g.fillText(tile.small, x, y + 58)
  })
}

export function draw(art: Art | Strip): HTMLCanvasElement {
  if (art.kind === 'strip') {
    const { c, g } = canvas(STRIP.width, STRIP.height)
    strip(g, art)
    return c
  }
  const { c, g } = canvas(HERO.width, HERO.height)
  if (art.kind === 'ring') ring(g, art)
  else if (art.kind === 'check') check(g, art)
  else if (art.kind === 'tiles') tiles(g, art)
  else big(g, art)
  return c
}

// PNG bytes of a part of the canvas, as the SDK wants them: a plain number array.
export async function png(source: HTMLCanvasElement, x: number, width: number): Promise<number[]> {
  let c = source
  if (x !== 0 || width !== source.width) {
    const part = canvas(width, source.height)
    part.g.drawImage(source, x, 0, width, source.height, 0, 0, width, source.height)
    c = part.c
  }
  const blob = await new Promise<Blob | null>((resolve) => c.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('png')
  return Array.from(new Uint8Array(await blob.arrayBuffer()))
}
