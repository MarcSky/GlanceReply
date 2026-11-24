import {
  CreateStartUpPageContainer,
  type EvenAppBridge,
  ListContainerProperty,
  ListItemContainerProperty,
  OsEventTypeList,
  RebuildPageContainer,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
} from '@evenrealities/even_hub_sdk'
import type { Page } from './screens.ts'

const WIDTH = 576
const HEIGHT = 288
const SPLIT = 150
const HEADER = { containerID: 1, containerName: 'header' }
const LIST = { containerID: 2, containerName: 'list' }

const sameItems = (a: Page, b: Page) =>
  a.items.length === b.items.length && a.items.every((item, index) => item.label === b.items[index]?.label)

function layout(page: Page) {
  const labels = page.items.map((item) => item.label)
  return {
    containerTotalNum: 2,
    textObject: [
      new TextContainerProperty({
        ...HEADER,
        xPosition: 0,
        yPosition: 0,
        width: WIDTH,
        height: SPLIT,
        paddingLength: 4,
        content: page.header,
        isEventCapture: 0,
      }),
    ],
    listObject: [
      new ListContainerProperty({
        ...LIST,
        xPosition: 0,
        yPosition: SPLIT,
        width: WIDTH,
        height: HEIGHT - SPLIT,
        paddingLength: 4,
        isEventCapture: 1,
        itemContainer: new ListItemContainerProperty({
          itemCount: labels.length,
          itemName: labels,
          isItemSelectBorderEn: 1,
        }),
      }),
    ],
  }
}

export function createDriver(bridge: EvenAppBridge, onSelect: (index: number) => void) {
  let shown: Page | null = null
  let started = false
  let queue: Promise<void> = Promise.resolve()

  async function draw(page: Page) {
    if (shown && sameItems(shown, page)) {
      if (shown.header !== page.header)
        await bridge.textContainerUpgrade(new TextContainerUpgrade({ ...HEADER, content: page.header }))
      shown = page
      return
    }
    if (started) await bridge.rebuildPageContainer(new RebuildPageContainer(layout(page)))
    else
      started =
        (await bridge.createStartUpPageContainer(new CreateStartUpPageContainer(layout(page)))) ===
        StartUpPageCreateResult.success
    shown = started ? page : null
  }

  bridge.onEvenHubEvent((event) => {
    const listEvent = event.listEvent
    if (!listEvent || !shown) return
    if (listEvent.eventType !== undefined && listEvent.eventType !== OsEventTypeList.CLICK_EVENT) return
    const byName = shown.items.findIndex((item) => item.label === listEvent.currentSelectItemName)
    onSelect(listEvent.currentSelectItemIndex ?? Math.max(byName, 0))
  })

  return {
    show(page: Page) {
      queue = queue
        .then(() => draw(page))
        .catch(() => {
          shown = null
        })
      return queue
    },
    current: () => shown,
  }
}
