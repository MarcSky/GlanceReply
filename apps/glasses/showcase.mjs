// Showcase pictures for the README: the lens shots from `pnpm gallery` set on a dark background, in the order a
// wearer meets them, with a short caption each. Each picture is an HTML page rendered by headless Chrome.
//
//   pnpm --filter @glancereply/glasses showcase       (run `gallery` first; CHROME= overrides the browser path)
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const LENS = new URL('../../design/lens/', import.meta.url).pathname
const OUT = new URL('../../design/showcase/', import.meta.url).pathname
// A screenshot from Telegram, added by hand: the contact's side of Urgent cannot come from the simulator.
const TELEGRAM = new URL('../../design/telegram/urgent.png', import.meta.url).pathname
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const WIDTH = 1200

const shot = (name) => pathToFileURL(join(LENS, `${name}.png`)).href
const esc = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;')

const CSS = `
* { box-sizing: border-box; margin: 0 }
html { background: #030805 }
body {
  min-height: 100vh; background-repeat: no-repeat;
  width: ${WIDTH}px; padding: 64px 72px 72px; color: #e8f5ec;
  font: 22px/1.45 -apple-system, 'Segoe UI', Roboto, sans-serif;
  background: radial-gradient(ellipse 80% 50% at 50% 0%, #0f3a1f 0%, #06140b 55%, #030805 100%);
}
h1 { font-size: 44px; line-height: 1.15; letter-spacing: -0.02em; font-weight: 700 }
h1 em { font-style: normal; color: #3dff7a; text-shadow: 0 0 24px rgba(61, 255, 122, 0.45) }
.sub { margin-top: 12px; color: #8fb59b; font-size: 22px }
.steps { margin-top: 48px; display: grid; gap: 28px }
.step { display: grid; grid-template-columns: 1fr 600px; gap: 40px; align-items: center }
.num {
  width: 40px; height: 40px; border-radius: 50%; display: grid; place-items: center; margin-bottom: 14px;
  font-weight: 700; color: #3dff7a; border: 2px solid #3dff7a; box-shadow: 0 0 16px rgba(61, 255, 122, 0.35);
}
.step h2 { font-size: 27px; line-height: 1.25; font-weight: 650 }
.step p { margin-top: 8px; color: #9dbfa7 }
.lens {
  padding: 12px; border-radius: 26px; background: #000;
  border: 1px solid #1e4a2c; box-shadow: 0 0 0 6px #0b1d11, 0 18px 60px rgba(0, 0, 0, 0.6), 0 0 60px rgba(61, 255, 122, 0.12);
}
/* The simulator draws the lens in pure green on transparency; a soft glow makes it read like the real display. */
.lens img { display: block; width: 576px; height: 288px; filter: drop-shadow(0 0 3px rgba(61, 255, 122, 0.55)) }
.pair { margin-top: 48px; display: grid; grid-template-columns: 380px 1fr; gap: 48px; align-items: center }
.phone {
  border-radius: 44px; padding: 12px; background: #1b1d1f; border: 1px solid #333;
  box-shadow: 0 24px 70px rgba(0, 0, 0, 0.65);
}
.phone img {
  display: block; width: 100%; border-radius: 34px;
  /* The shot ends on the edge of the next card; cut it just after the week card. */
  aspect-ratio: 1200 / 1465; object-fit: cover; object-position: top;
}
.num.label { display: inline-grid; width: auto; padding: 0 16px; border-radius: 20px; font-size: 18px; letter-spacing: 0.04em }
.tg img { aspect-ratio: auto; max-height: 760px }
.missing {
  height: 640px; border-radius: 34px; border: 2px dashed #3dff7a; display: grid; place-items: center;
  padding: 24px; text-align: center; color: #3dff7a; font-size: 18px;
}
.side h2 { font-size: 27px; font-weight: 650; margin-bottom: 8px }
.side p { color: #9dbfa7; margin-bottom: 28px }
`

const page = (body) =>
  `<!doctype html><html><head><meta charset="utf-8"><style>${CSS}</style></head><body>${body}</body></html>`

const flow = (title, sub, steps) =>
  page(
    `<h1>${title}</h1><p class="sub">${esc(sub)}</p><div class="steps">${steps
      .map(
        (
          s,
          i,
        ) => `<div class="step"><div>${s.label ? `<div class="num label">${esc(s.label)}</div>` : `<div class="num">${i + 1}</div>`}<h2>${esc(s.title)}</h2><p>${esc(s.text)}</p></div>
      <div class="lens"><img src="${shot(s.lens)}" alt=""></div></div>`,
      )
      .join('')}</div>`,
  )

const telegram = existsSync(TELEGRAM)
  ? `<img src="${pathToFileURL(TELEGRAM).href}" alt="">`
  : `<div class="missing">Add a Telegram screenshot<br>design/telegram/urgent.png</div>`
if (!existsSync(TELEGRAM)) console.warn('missing design/telegram/urgent.png: the urgent picture shows a placeholder')

const pictures = [
  {
    name: 'easy-read',
    height: 1000,
    html: flow(
      'Easy read: <em>short lines</em><br>for readers with dyslexia.',
      'One switch in the Mini App. The same words, in lines of about four words. Nothing is rewritten.',
      [
        {
          lens: '12-message-long',
          label: 'STANDARD',
          title: 'Full lines',
          text: 'A long message is read page by page with More. The replies stay on every page.',
        },
        {
          lens: '13-easy-read',
          label: 'EASY READ',
          title: 'About four words a line',
          text: 'A line ends after a sentence or clause. It follows a 2013 study of 103 students with dyslexia.',
        },
      ],
    ),
  },
  {
    name: 'urgent',
    height: 1060,
    html: page(`<h1>Urgent: <em>pay to get through</em></h1>
      <p class="sub">Optional. While you are busy, your reply carries an Urgent button priced in Telegram Stars.</p>
      <div class="pair"><div class="phone tg">${telegram}</div>
      <div class="side"><h2>The contact taps Urgent and pays</h2><p>5, 10 or 25 Stars, paid inside Telegram.</p>
      <h2>It reaches you at once, even in focus</h2><p>Keep the Stars, or give them back with one tap.</p>
      <div class="lens"><img src="${shot('07-urgent')}" alt=""></div></div></div>`),
  },
  {
    name: 'reply',
    height: 1330,
    html: flow(
      'A message comes in.<br><em>Two taps</em> book the call.',
      'Replies built from your calendar, sent from your own Telegram account.',
      [
        {
          lens: '10-message',
          title: 'Anna asks for a call',
          text: 'The reply already offers your free times. Tap it.',
        },
        {
          lens: '11-preview',
          title: 'Check it, then Send',
          text: 'The strip shows your next hours. Offered times are outlined.',
        },
        { lens: '06-booked', title: 'Anna picks a time', text: 'It is checked again and added to your calendar.' },
      ],
    ),
  },
  {
    name: 'focus',
    height: 1330,
    html: flow(
      'Focus.<br><em>Messages wait</em> until you are done.',
      'Nothing is answered for you, and only a paid Urgent gets through.',
      [
        {
          lens: '03-focus-ring',
          title: 'A ring counts down',
          text: 'Your task, the minutes left, and a dot for each waiting message.',
        },
        {
          lens: '09-queue',
          title: 'The queue, if you want it',
          text: 'Hold for the menu: who wrote, how long ago, ★ for Urgent.',
        },
        {
          lens: '08-focus-done',
          title: 'One batch at the end',
          text: 'What you focused on, who you promised to answer, and what came in.',
        },
      ],
    ),
  },
  {
    name: 'phone',
    height: 760,
    html: page(`<h1>On the lens and <em>on the phone</em></h1>
      <p class="sub">The page in the Even Realities app shows the same session, with your week of focus.</p>
      <div class="pair"><div class="phone"><img src="${pathToFileURL(join(LENS, 'phone-focus.png')).href}" alt=""></div>
      <div class="side"><h2>Start focus from either side</h2><p>Pick a task on the phone, read the time left on the glasses.</p>
      <div class="lens"><img src="${shot('03-focus-ring')}" alt=""></div></div></div>`),
  },
]

mkdirSync(OUT, { recursive: true })
const dir = mkdtempSync(join(tmpdir(), 'showcase-'))
try {
  for (const { name, html, height } of pictures) {
    const file = join(dir, `${name}.html`)
    writeFileSync(file, html)
    // Headless Chrome cannot size the window to the page, so each picture carries its height.
    const run = spawnSync(CHROME, [
      '--headless=new',
      '--hide-scrollbars',
      '--force-device-scale-factor=2',
      `--window-size=${WIDTH},${height}`,
      `--screenshot=${join(OUT, `${name}.png`)}`,
      '--allow-file-access-from-files',
      pathToFileURL(file).href,
    ])
    if (run.status !== 0) throw new Error(`chrome failed for ${name}: ${run.stderr}`)
    console.log('saved', `${name}.png`)
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
