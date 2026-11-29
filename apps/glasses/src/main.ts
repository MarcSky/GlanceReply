import { waitForEvenAppBridge } from '@evenrealities/even_hub_sdk'
import type {
  BusyRequest,
  ErrorBody,
  PairStart,
  Preview,
  PreviewBatchRequest,
  SendBatchRequest,
  SendResult,
  State,
} from '@glancereply/contract'
import { createDriver } from './driver.ts'
import { TEXT } from './i18n.ts'
import './kit.css'
import './phone.css'
import { createPhone } from './phone.ts'
import {
  type Action,
  type Nav,
  READING_MAX,
  type Reading,
  render,
  restoreNav,
  restoreReading,
  settle,
  type View,
} from './screens.ts'

const API = String(import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '')
const BOT = String(import.meta.env.VITE_BOT_NAME ?? '@GlanceReplyBot')

class ApiError extends Error {
  status: number
  code: string
  constructor(status: number, code: string) {
    super(code)
    this.status = status
    this.code = code
  }
}

const bridge = await waitForEvenAppBridge()
// The simulator forgets bridge storage when it restarts, which made the wearer pair again.
// A copy in the WebView's own localStorage survives that; access can throw, so failures are ignored.
const browser = {
  get(key: string) {
    try {
      return localStorage.getItem(key) ?? ''
    } catch {
      return ''
    }
  },
  set(key: string, value: string) {
    try {
      localStorage.setItem(key, value)
    } catch {
      return
    }
  },
}
const load = async (key: string) => (await bridge.getLocalStorage(key).catch(() => '')) || browser.get(key)
const save = (key: string, value: string) => {
  browser.set(key, value)
  void bridge.setLocalStorage(key, value).catch(() => false)
}

let token = await load('token')
let code = await load('code')
let nav = restoreNav(await load('nav'))
let view: View = { status: 'loading' }
let busy = false
let polling = false

let reading = restoreReading(await load('reading'), await load('readingPage'), await load('easyRead'))

function setReading(next: Reading | null) {
  if (next?.text !== reading?.text) save('reading', next?.text ?? '')
  save('readingPage', String(next?.page ?? 0))
  if (next) save('easyRead', next.easy ? '1' : '')
  reading = next
}

const driver = createDriver(bridge, (action) => void act(action))
const phone = createPhone({ call, refresh })

// The lens and the page on the phone are drawn from the same state.
const draw = () => {
  const now = Date.now()
  void driver.show(render(view, nav, now, reading))
  phone.show(view, now)
}

function go(next: Nav) {
  nav = next
  save('nav', JSON.stringify(nav))
  draw()
}

const sendKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')

async function call<T>(method: string, path: string, body?: unknown, timeout = 15_000): Promise<T> {
  const response = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  })
  const json = (await response.json().catch(() => ({}))) as T & Partial<ErrorBody>
  if (!response.ok) throw new ApiError(response.status, json.error ?? 'internal')
  return json
}

async function refresh() {
  if (polling) return
  polling = true
  try {
    if (!token) {
      const pairing = await call<PairStart>('POST', '/pair/start')
      token = pairing.token
      code = pairing.code
      save('token', token)
      save('code', code)
    }
    const state = await call<State>('GET', '/state')
    view = state.status === 'pairing' ? { status: 'pairing', code, bot: BOT } : state
    if (reading && state.status === 'ready' && reading.easy !== state.easyRead)
      setReading({ ...reading, easy: state.easyRead })
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      token = ''
      code = ''
      save('token', '')
      save('code', '')
      nav = { screen: 'home' }
      view = { status: 'loading' }
    } else view = { status: 'offline' }
  } finally {
    polling = false
  }
  const settled = settle(view, nav)
  if (settled !== nav) go(settled)
  else draw()
}

async function sendPreview(previewId: string) {
  const shown = nav.screen === 'preview' || nav.screen === 'result' ? nav.preview : null
  let sent: SendResult
  try {
    sent = await call<SendResult>('POST', `/previews/${previewId}/send`, { key: sendKey() })
  } catch (e) {
    if (e instanceof ApiError && e.status < 500) throw e
    sent = { result: 'unknown' }
  }
  if (sent.result === 'changed') go({ screen: 'preview', preview: sent.preview, updated: true })
  else
    go({
      screen: 'result',
      preview: shown,
      outcome: sent.result === 'blocked' ? { kind: 'blocked', reason: sent.reason } : { kind: sent.result },
    })
}

// One offer for all of them, from one calendar read. Messages that can no longer be offered are left out.
const offerTo = (messageIds: number[]) =>
  call<Preview[]>('POST', '/previews/batch', { messageIds } satisfies PreviewBatchRequest)

// Sends the batch. When the calendar changed under it, the changed previews come back to check again, because
// nothing is sent that the wearer has not seen.
async function sendAll(ids: string[]) {
  let results: SendResult[]
  try {
    // Telegram takes the messages one by one, so a full batch can outlast the usual 15 s.
    const body: SendBatchRequest = { ids, key: sendKey() }
    results = await call<SendResult[]>('POST', '/previews/send', body, 30_000)
  } catch (e) {
    if (e instanceof ApiError && e.status < 500) throw e
    results = ids.map(() => ({ result: 'unknown' }))
  }
  const changed = results.flatMap((r) => (r.result === 'changed' ? [r.preview] : []))
  if (changed.length) return go({ screen: 'batch', previews: changed, updated: true })
  const count = (kind: SendResult['result']) => results.filter((r) => r.result === kind).length
  go({
    screen: 'result',
    preview: null,
    outcome: { kind: 'batch', sent: count('sent'), unknown: count('unknown'), total: ids.length },
  })
}

async function act(action: Action | undefined) {
  if (!action || busy) return
  if (action.type === 'exit') {
    await bridge.shutDownPageContainer(0)
    return
  }
  if (action.type === 'back' || action.type === 'go') {
    go(action.type === 'go' ? action.nav : { screen: 'home' })
    return
  }
  if (action.type === 'read') {
    if (reading) setReading({ ...reading, page: action.page })
    draw()
    return
  }
  if (action.type === 'readDone') {
    setReading(null)
    showPasted()
    go({ screen: 'home' })
    return
  }
  busy = true
  try {
    if (action.type === 'reply') {
      const body = { messageId: action.messageId, option: action.option }
      go({ screen: 'preview', preview: await call<Preview>('POST', '/previews', body) })
    }
    if (action.type === 'offerFollowUp')
      go({ screen: 'preview', preview: await call<Preview>('POST', '/previews', { followUpId: action.id }) })
    if (action.type === 'late')
      go({ screen: 'preview', preview: await call<Preview>('POST', '/previews', { bookingId: action.bookingId }) })
    if (action.type === 'send') await sendPreview(action.previewId)
    if (action.type === 'offerAll') go({ screen: 'batch', previews: await offerTo(action.messageIds) })
    if (action.type === 'sendAll') await sendAll(action.previewIds)
    if (action.type === 'skip') await call('POST', `/messages/${action.messageId}/skip`)
    if (action.type === 'ack') await call('DELETE', `/notices/${action.noticeId}`)
    if (action.type === 'refund') await call('POST', `/urgent/${action.passId}/refund`)
    if (action.type === 'busy') await call('POST', '/busy', { minutes: action.minutes } satisfies BusyRequest)
    // The screen changes when the next state shows the session (see settle). Going home here would
    // flash a waiting message just as focus starts.
    if (action.type === 'focus')
      await call('POST', '/busy', {
        minutes: action.minutes,
        focus: true,
        taskId: action.taskId,
      } satisfies BusyRequest)
    if (action.type === 'complete') {
      await call('DELETE', `/tasks/${action.taskId}`)
      if (action.noticeId) await call('DELETE', `/notices/${action.noticeId}`)
      go({ screen: 'home' })
    }
    if (action.type === 'replied') await call('DELETE', `/followups/${action.id}`)
    if (action.type === 'free') await call('DELETE', '/busy')
  } catch (e) {
    go({
      screen: 'result',
      preview: null,
      outcome: { kind: 'error', code: e instanceof ApiError ? e.code : 'offline' },
    })
  } finally {
    busy = false
  }
  void refresh()
}

const pasteField = document.querySelector<HTMLTextAreaElement>('#reading')
const note = document.querySelector<HTMLElement>('#note')
const showNote = (text: string) => {
  if (note) note.textContent = text
}
function showPasted() {
  if (pasteField) pasteField.value = reading?.text ?? ''
}
document.querySelector('#read')?.addEventListener('click', () => {
  const text = pasteField?.value.trim() ?? ''
  if (!text) return showNote(TEXT.phone.empty)
  if (text.length > READING_MAX) return showNote(TEXT.phone.tooLong(text.length, READING_MAX))
  setReading({ text, page: 0, easy: view.status === 'ready' ? view.easyRead : (reading?.easy ?? false) })
  go({ screen: 'reader' })
  showNote(TEXT.phone.sent)
})
document.querySelector('#clear')?.addEventListener('click', () => {
  setReading(null)
  showPasted()
  go(nav.screen === 'reader' ? { screen: 'home' } : nav)
  showNote(TEXT.phone.cleared)
})
showPasted()

draw()
void refresh()
setInterval(() => void refresh(), 2000)
