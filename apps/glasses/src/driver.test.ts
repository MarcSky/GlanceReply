import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'
import {
  type EvenAppBridge,
  type EvenHubEvent,
  ImageRawDataUpdateResult,
  OsEventTypeList,
  StartUpPageCreateResult,
} from '@evenrealities/even_hub_sdk'
import { createDriver } from './driver.ts'
import type { Action, Page } from './screens.ts'

// paint.ts draws on a canvas, which Node does not have. A 2D context that accepts every call and keeps what is
// set on it is enough here: these tests are about what the driver sends, not about the pixels.
function fakeCanvas() {
  const context = new Proxy({} as Record<string | symbol, unknown>, {
    get: (target, key) => (key in target ? target[key] : key === 'measureText' ? () => ({ width: 0 }) : () => {}),
  })
  return {
    width: 0,
    height: 0,
    getContext: () => context,
    toBlob: (done: (blob: Blob) => void) => done(new Blob([new Uint8Array([1])])),
  }
}

type Layout = { listObject: { height: number }[]; imageObject: unknown[] }

function fakeBridge() {
  const layouts: Layout[] = []
  let onEvent: (event: EvenHubEvent) => void = () => {}
  const state = { imageResult: ImageRawDataUpdateResult.success as string, images: 0 }
  const bridge = {
    createStartUpPageContainer: async (layout: Layout) => {
      layouts.push(layout)
      return StartUpPageCreateResult.success
    },
    rebuildPageContainer: async (layout: Layout) => {
      layouts.push(layout)
      return true
    },
    textContainerUpgrade: async () => true,
    updateImageRawData: async () => {
      state.images++
      return state.imageResult
    },
    onEvenHubEvent: (handler: (event: EvenHubEvent) => void) => {
      onEvent = handler
    },
  }
  return { bridge: bridge as unknown as EvenAppBridge, layouts, state, send: (e: object) => onEvent(e as EvenHubEvent) }
}

const go: Action = { type: 'go', nav: { screen: 'home' } }
const items = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `Item ${i}`, action: go }))
const withPicture = (text: string): Page => ({
  header: 'Booked',
  items: items(1),
  footer: 'Scroll · Tap',
  hero: { kind: 'big', text, caption: 'Anna' },
})

beforeEach(() => {
  ;(globalThis as { document?: unknown }).document = { createElement: fakeCanvas }
  mock.timers.enable({ apis: ['Date'], now: 0 })
})

afterEach(() => {
  mock.timers.reset()
  delete (globalThis as { document?: unknown }).document
})

test('a one-line text gives its room to the list, so a queue shows four rows', async () => {
  const { bridge, layouts } = fakeBridge()
  const driver = createDriver(bridge, () => {})

  await driver.show({ header: '4 messages waiting', items: items(4), footer: 'Scroll · Tap' })
  await driver.show({ header: 'Two lines\nof text', items: items(4), footer: 'Scroll · Tap' })

  // A row is 40 px, with 8 px of space above the list.
  assert.equal(layouts[0]?.listObject[0]?.height, 4 * 40 + 8)
  assert.equal(layouts[1]?.listObject[0]?.height, 2 * 40 + 8)
})

test('a failed picture falls back to text, and pictures are tried again after a pause that doubles', async () => {
  const { bridge, layouts, state } = fakeBridge()
  const driver = createDriver(bridge, () => {})
  const minute = 60_000
  const pictures = () => layouts.at(-1)?.imageObject.length

  state.imageResult = ImageRawDataUpdateResult.sendFailed
  await driver.show(withPicture('1'))
  assert.equal(state.images, 1)
  assert.equal(pictures(), 0, 'the screen is drawn again as text')
  assert.equal(driver.current()?.header, 'Booked')

  mock.timers.setTime(minute - 1)
  await driver.show(withPicture('2'))
  assert.equal(state.images, 1, 'no picture is sent during the pause')

  mock.timers.setTime(minute)
  await driver.show(withPicture('3'))
  assert.equal(state.images, 2, 'tried again once the pause is over')
  assert.equal(pictures(), 0)

  // The second failure in a row doubles the pause: two minutes from now.
  mock.timers.setTime(3 * minute - 1)
  await driver.show(withPicture('4'))
  assert.equal(state.images, 2)

  state.imageResult = ImageRawDataUpdateResult.success
  mock.timers.setTime(3 * minute)
  await driver.show(withPicture('5'))
  assert.equal(state.images, 3)
  assert.equal(pictures(), 1, 'the picture is back')

  // A success resets the pause to one minute.
  state.imageResult = ImageRawDataUpdateResult.sendFailed
  await driver.show(withPicture('6'))
  mock.timers.setTime(4 * minute)
  state.imageResult = ImageRawDataUpdateResult.success
  await driver.show(withPicture('7'))
  assert.equal(state.images, 5)
  assert.equal(pictures(), 1)
})

test('a screen without pictures that cannot be drawn is dropped, so the next one is drawn in full', async () => {
  const { bridge, layouts } = fakeBridge()
  const driver = createDriver(bridge, () => {})
  let fail = true
  const original = bridge.createStartUpPageContainer
  bridge.createStartUpPageContainer = (async (layout: never) => {
    if (fail) throw new Error('bridge down')
    return original(layout)
  }) as typeof bridge.createStartUpPageContainer

  await driver.show({ header: 'Hi', items: items(1) })
  assert.equal(driver.current(), null)

  fail = false
  await driver.show({ header: 'Hi', items: items(1) })
  assert.equal(driver.current()?.header, 'Hi')
  assert.equal(layouts.length, 1)
})

test('a menu pick and a list tap run their actions; a scroll and an unknown item do nothing', async () => {
  const { bridge, send } = fakeBridge()
  const done: Action[] = []
  const driver = createDriver(bridge, (action) => done.push(action))
  const free: Action = { type: 'free' }
  const exit: Action = { type: 'exit' }

  // Before anything is shown, input has nothing to act on.
  send({ listEvent: { currentSelectItemIndex: 0, eventType: OsEventTypeList.CLICK_EVENT } })
  await driver.show({
    header: 'Focus',
    items: [
      { label: 'In focus', action: go },
      { label: 'Read note', action: exit },
    ],
    menu: [{ label: 'End focus now', action: free }],
  })
  send({ menuItemClickEvent: { itemID: 1 } })
  send({ menuItemClickEvent: { itemID: 9 } })
  send({ listEvent: { currentSelectItemIndex: 1, eventType: OsEventTypeList.CLICK_EVENT } })
  send({ listEvent: { currentSelectItemIndex: 1, eventType: OsEventTypeList.SCROLL_BOTTOM_EVENT } })
  // The simulator sends a tap on the first item without an index; the name finds it.
  send({ listEvent: { currentSelectItemName: 'In focus' } })

  assert.deepEqual(done, [free, exit, go])
})
