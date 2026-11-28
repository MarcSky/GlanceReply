import {
  CreateStartUpPageContainer,
  type EvenAppBridge,
  ImageContainerProperty,
  ImageRawDataUpdate,
  ImageRawDataUpdateResult,
  ListContainerProperty,
  ListItemContainerProperty,
  MenuContainerProperty,
  MenuItemProperty,
  OsEventTypeList,
  RebuildPageContainer,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
} from '@evenrealities/even_hub_sdk'
import { HERO, draw as paint, png, STRIP } from './paint.ts'
import { type Action, lineCount, type Page } from './screens.ts'

const WIDTH = 576
const HEIGHT = 288
// One text line is about 26 px on the lens; a one-line container needs a little more.
const BAR = 32
const LINE = 27
const ROW = 40
// Text brightness 0–4; 2 for the frame, so the eye lands on the body. To be confirmed on real glasses.
const DIM = 2
const IMAGE_TIMEOUT = 5_000
// After a failed image the screens are text for this long; each failure in a row doubles it.
const PICTURE_PAUSE = 60_000

const STATUS = { containerID: 1, containerName: 'status' }
const BODY = { containerID: 2, containerName: 'body' }
const LIST = { containerID: 3, containerName: 'list' }
const FOOTER = { containerID: 4, containerName: 'footer' }
const HERO_IMAGE = { containerID: 5, containerName: 'hero' }
const STRIP_LEFT = { containerID: 6, containerName: 'strip-l' }
const STRIP_RIGHT = { containerID: 7, containerName: 'strip-r' }

type Box = { xPosition: number; yPosition: number; width: number; height: number }
type Geometry = { body: Box; list: Box; footer: Box | null; hero: Box | null; strip: Box | null }

const box = (xPosition: number, yPosition: number, width: number, height: number): Box => ({
  xPosition,
  yPosition,
  width,
  height,
})

// About 40 characters fit the full 576 px width.
const CHAR_WIDTH = 14.4

function geometry(page: Page, pictures: boolean): Geometry {
  if (pictures && page.hero) {
    const footer = page.footer ? box(0, HEIGHT - BAR, WIDTH, BAR) : null
    const top = BAR + HERO.height
    return {
      hero: box(0, BAR, HERO.width, HERO.height),
      body: box(HERO.width + 8, BAR, WIDTH - HERO.width - 8, HERO.height),
      list: box(0, top, WIDTH, HEIGHT - top - (footer ? BAR : 0)),
      footer,
      strip: null,
    }
  }
  const strip = pictures && page.strip ? STRIP.height : 0
  // A one-line text leaves its room to the list: a queue shows four rows at a glance, not two.
  const rows = Math.min(page.items.length, !strip && lineCount(page.header) <= 1 ? 4 : 2)
  const layout = (withFooter: boolean): Geometry => {
    const bottom = HEIGHT - (withFooter ? BAR : 0)
    const listTop = bottom - rows * ROW - 8
    const bodyHeight = listTop - strip - BAR
    return {
      hero: null,
      body: box(0, BAR, WIDTH, bodyHeight),
      strip: strip ? box(0, BAR + bodyHeight, WIDTH, strip) : null,
      list: box(0, listTop, WIDTH, bottom - listTop),
      footer: withFooter ? box(0, bottom, WIDTH, BAR) : null,
    }
  }
  const framed = layout(!!page.footer)
  // The hint gives way when the text needs its room.
  const fits = lineCount(page.header, Math.floor(framed.body.width / CHAR_WIDTH)) * LINE <= framed.body.height - 8
  return fits ? framed : layout(false)
}

function containers(page: Page, g: Geometry) {
  const labels = page.items.map((item) => item.label)
  const text = (id: typeof STATUS, b: Box, content: string, extra: Partial<TextContainerProperty> = {}) =>
    new TextContainerProperty({ ...id, ...b, content, isEventCapture: 0, paddingLength: 3, ...extra })
  const textObject = [
    // No padding on one-line bars: with it the line overflows and the lens shows a scroll mark.
    text(STATUS, box(4, 0, WIDTH - 4, BAR), page.status ?? '', { textColor: DIM, paddingLength: 0 }),
    text(BODY, g.body, page.header, { paddingLength: 4, borderWidth: 1, borderColor: 8, borderRadius: 6 }),
    ...(g.footer
      ? [
          text(FOOTER, { ...g.footer, xPosition: 4, width: WIDTH - 4 }, page.footer ?? '', {
            textColor: DIM,
            paddingLength: 0,
          }),
        ]
      : []),
  ]
  const imageObject = [
    ...(g.hero ? [new ImageContainerProperty({ ...HERO_IMAGE, ...g.hero })] : []),
    ...(g.strip
      ? [
          new ImageContainerProperty({ ...STRIP_LEFT, ...g.strip, width: WIDTH / 2 }),
          new ImageContainerProperty({ ...STRIP_RIGHT, ...g.strip, xPosition: WIDTH / 2, width: WIDTH / 2 }),
        ]
      : []),
  ]
  const menu = page.menu ?? []
  return {
    containerTotalNum: textObject.length + imageObject.length + 1,
    textObject,
    imageObject,
    listObject: [
      new ListContainerProperty({
        ...LIST,
        ...g.list,
        paddingLength: 4,
        isEventCapture: 1,
        itemContainer: new ListItemContainerProperty({
          itemCount: labels.length,
          itemName: labels,
          isItemSelectBorderEn: 1,
        }),
      }),
    ],
    ...(menu.length
      ? {
          menuObject: new MenuContainerProperty({
            menuItems: menu.map((item, index) => new MenuItemProperty({ itemName: item.label, itemID: index + 1 })),
          }),
        }
      : {}),
  }
}

export function createDriver(bridge: EvenAppBridge, onAction: (action: Action) => void) {
  let shown: Page | null = null
  let shape = ''
  let started = false
  // A failed image turns pictures off for a while, so every screen falls back to text. They are tried again
  // later: one lost Bluetooth packet must not cost the pictures for the whole session, and the growing pause
  // keeps a device that cannot show them from blinking.
  let pause = PICTURE_PAUSE
  let pausedUntil = 0
  let queue: Promise<void> = Promise.resolve()

  async function image(id: typeof HERO_IMAGE, bytes: number[]) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), IMAGE_TIMEOUT)
    })
    try {
      const update = bridge.updateImageRawData(new ImageRawDataUpdate({ ...id, imageData: bytes }))
      const result = await Promise.race([update, timeout])
      if (result !== ImageRawDataUpdateResult.success) throw new Error(String(result))
    } finally {
      clearTimeout(timer)
    }
  }

  // Sends only the pictures whose art changed: an image update is the slow part of a screen.
  async function images(before: Page | null, page: Page, g: Geometry) {
    if (g.hero && page.hero && JSON.stringify(before?.hero) !== JSON.stringify(page.hero))
      await image(HERO_IMAGE, await png(paint(page.hero), 0, HERO.width))
    if (g.strip && page.strip && JSON.stringify(before?.strip) !== JSON.stringify(page.strip)) {
      const canvas = paint(page.strip)
      await image(STRIP_LEFT, await png(canvas, 0, WIDTH / 2))
      await image(STRIP_RIGHT, await png(canvas, WIDTH / 2, WIDTH / 2))
    }
  }

  async function draw(page: Page, pictures: boolean) {
    const g = geometry(page, pictures)
    const next = JSON.stringify([g, page.items.map((i) => i.label), (page.menu ?? []).map((i) => i.label)])
    if (shown && shape === next) {
      const before: Page = shown
      for (const [id, key] of [
        [STATUS, 'status'],
        [BODY, 'header'],
        [FOOTER, 'footer'],
      ] as const)
        if (before[key] !== page[key] && (id !== FOOTER || g.footer))
          await bridge.textContainerUpgrade(new TextContainerUpgrade({ ...id, content: page[key] ?? '' }))
      shown = page
      await images(before, page, g)
      return
    }
    const layout = containers(page, g)
    if (started) await bridge.rebuildPageContainer(new RebuildPageContainer(layout))
    else
      started =
        (await bridge.createStartUpPageContainer(new CreateStartUpPageContainer(layout))) ===
        StartUpPageCreateResult.success
    shown = started ? page : null
    shape = started ? next : ''
    // Image containers are blank until painted, after every create or rebuild.
    if (started) await images(null, page, g)
  }

  async function drawSafely(page: Page) {
    const pictures = Date.now() >= pausedUntil
    const painted = pictures && (!!page.hero || !!page.strip)
    try {
      await draw(page, pictures)
      if (painted) pause = PICTURE_PAUSE
    } catch {
      if (!painted) throw new Error('draw')
      pausedUntil = Date.now() + pause
      pause *= 2
      shown = null
      await draw(page, false)
    }
  }

  bridge.onEvenHubEvent((event) => {
    if (!shown) return
    const menuItem = event.menuItemClickEvent?.itemID
    if (menuItem !== undefined) {
      const action = shown.menu?.[menuItem - 1]?.action
      if (action) onAction(action)
      return
    }
    const listEvent = event.listEvent
    if (!listEvent) return
    if (listEvent.eventType !== undefined && listEvent.eventType !== OsEventTypeList.CLICK_EVENT) return
    const byName = shown.items.findIndex((item) => item.label === listEvent.currentSelectItemName)
    const action = shown.items[listEvent.currentSelectItemIndex ?? Math.max(byName, 0)]?.action
    if (action) onAction(action)
  })

  return {
    show(page: Page) {
      queue = queue
        .then(() => drawSafely(page))
        .catch(() => {
          shown = null
        })
      return queue
    },
    current: () => shown,
  }
}
