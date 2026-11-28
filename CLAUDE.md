# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

GlanceReply: replies to Telegram private messages that use the wearer's calendar, shown on Even Realities G2 glasses. The product spec is `docs/specs/glancereply.md` (it has a glossary: wearer, contact, slot, offer, booking, manual busy…). Tickets and their status are in `.scratch/glancereply/issues/`.

## Commands

pnpm monorepo, Node >= 22.13. Run everything from the repo root.

```bash
pnpm install
pnpm dev:backend                 # runs apps/backend/src/main.ts with Node type stripping, reads .env
pnpm dev:glasses                 # Vite; needs VITE_API_URL and VITE_BOT_NAME
pnpm dev:miniapp                 # Vite on /app/, proxies API paths to localhost:8787
pnpm test                        # node:test over apps/*/src/**/*.test.ts
pnpm typecheck                   # tsc for backend, glasses, miniapp (noEmit)
pnpm build                       # typecheck + Vite builds of glasses and miniapp
pnpm pack:glasses                # build the .ehpk package for Even Hub
```

Run one test file, or tests matching a name:

```bash
node --experimental-strip-types --disable-warning=ExperimentalWarning --test apps/backend/src/slots.test.ts
node --experimental-strip-types --disable-warning=ExperimentalWarning --test --test-name-pattern="late" "apps/*/src/**/*.test.ts"
```

Lint uses Biome, not ESLint. On this machine the RTK hook rewrites `pnpm lint` into an eslint call that fails. Call Biome directly:

```bash
rtk proxy ./node_modules/.bin/biome check .          # add --write to fix
```

The backend serves the Mini App from `MINIAPP_DIR`, so build it once (`pnpm --filter @glancereply/miniapp build`) before you run the backend locally. Environment variables are listed in `.env.example` and the README.

Deploy: `DEPLOY_HOST=root@host ./deploy/deploy.sh` rsyncs the repo (never `.env`, databases or `.scratch`) and runs `deploy/compose.yml` (backend + Caddy for HTTPS) on the server, reading the server's own `/opt/glancereply/.env`. The glasses app is published from `apps/glasses` with the `evenhub` CLI (`pnpm store:create` / `store:update`, then `evenhub upload glancereply.ehpk`).

## Architecture

```
G2 ⇄ Even Realities app WebView (apps/glasses) ──HTTPS──┐
Telegram Business ⇄ Bot API ⇄ apps/backend ⇄ Google Calendar
Telegram Mini App (apps/miniapp, served by backend at /app/) ──┘
```

- `packages/contract`: types only (request and response shapes, `State`, `Preview`, `Settings`, error codes). It exports `src/index.ts` directly, with no build step.
- `apps/backend`: Node HTTP server with no runtime dependencies. The Docker image copies only `apps/backend/src` and runs it with `--experimental-strip-types`, with no `node_modules`. So:
  - Import only `node:*` built-ins. Import `@glancereply/contract` with `import type` only, because the import is removed at runtime.
  - Use only erasable TypeScript (no enums, namespaces or parameter properties; `erasableSyntaxOnly` is on). Write relative imports with the `.ts` extension.
  - Storage is `node:sqlite` (`db.ts`, schema created on start). There is a single instance and no other store.
- `apps/glasses`: Even Hub WebView app. `screens.ts` is a pure renderer `render(view, nav, now) → Page { header, items, status, footer, menu, hero, strip }` and is the part to unit test. Pictures are plain data in the page (`Art`, `Strip`); `paint.ts` draws them on a canvas as PNG. `driver.ts` is the only module that touches the Even Hub SDK: a status bar, the body text, an event-capturing list, a footer hint and up to three image containers on a 576×288 screen, with the long-press menu. It falls back to text for the session if an image update fails. `gallery.mjs` (`pnpm gallery`) screenshots every screen in the simulator against a fake backend. `main.ts` connects them: it polls the backend, keeps the device token and nav in bridge local storage, and maps list and menu selections to actions. Display length limits are `LINE_CHARS`, `ITEM_MAX` and `HEADER_MAX` in `screens.ts`.
  The page itself is what the wearer sees on the phone, inside the Even Realities app: `phone.ts` draws it from the same state (start and end focus, tasks for today, the week of focus, Easy read, pasted text). `kit.ts` and `kit.css` hold what this page and the Mini App share; the Mini App imports them from here, never the other way, and the Dockerfile copies `apps/glasses/src` for that build.
- `apps/miniapp`: a plain TS page inside Telegram. Tabs at the bottom choose the page (`route` in `main.ts`): Today, Tasks, Calendar, Reading, More. Every page is drawn from the last `/me` response.

### Backend layout

- `main.ts` wires the real dependencies. `createService(deps)` in `service.ts` holds all the business logic. Its dependencies (`db`, `telegram`, `calendar`, `now`, `key`, `log`) are injected, so tests use fakes and a fake clock (see the `setup()` helper in `app.test.ts`, which runs the real HTTP server against a temporary SQLite file).
- `http.ts` is a thin regex route table that calls service methods. Errors are thrown as `HttpError(status, code)`.
- Telegram updates arrive through `svc.handleUpdate`, by long polling when `TELEGRAM_MODE=polling` and by `/telegram/webhook` when it is `webhook` (checked against `WEBHOOK_SECRET`). The bot uses the Business API: it sends from the wearer's own account through a business connection.
- A device token can do what the glasses and their phone page need: read the state, preview and send, set busy and focus, add and complete tasks, and switch Easy read (`PATCH /settings` with `easyRead` alone, anything else is 403). All other settings, Telegram and the calendar belong to the Mini App.
- Auth: the glasses get a bearer device token from `/pair/start`. The wearer links it to their Telegram identity by entering the code in the Mini App. Mini App requests are authenticated with Telegram `initData` (`verifyInitData` in `crypto.ts`). Google tokens are encrypted at rest with `ENCRYPTION_KEY` (`seal`/`unseal`).
- Pure domain modules, each with its own tests: `slots.ts` (merging busy intervals, free slots, late slot), `time.ts` (time zone maths without libraries), `replies.ts` (reply options and text; `TEXT` holds every outgoing string), `google.ts` (free/busy and events over `fetch`), `telegram.ts` (Bot API client and update parsing).

### Invariants (from README and spec; tests check them)

- Nothing is sent without the Send tap, and the sent text is exactly the preview. The one exception is the focus auto-reply (`focusAutoReply`, off by default, `autoReplyInFocus` in `service.ts`). Sends are idempotent through a client-generated `key`.
- An offered slot is checked against the calendar at preview, again before send (the result can be `changed`, with a new preview), and again when the contact taps it. One offer books at most one event.
- If a connected calendar cannot be read, replies carry no time. Without a calendar, a reply carries a time only while manual busy (30/45/60 min) is active. Bookings are then kept locally (`LOCAL_EVENT`).
- A focus session (25/50/90 min) is a manual busy block with `focus = 1`, an optional task and an optional calendar event. The backend still returns the inbox; `render` in `screens.ts` holds messages and notices back while `state.focus` is set; Urgent and booked notices get through. With `focusAutoReply` on, a contact's first message in the session gets an offer (times after the session, free in the calendar) or "Busy till", plus the Urgent button. The reply is not linked to the message, which still waits for the wearer.
- "Later" during a busy block sets a message to `deferred`; it turns `pending` again when the block ends (`trackBusyBlock`). Outside a block it is `skipped` and its text is deleted at once.
- Every picture on the lens repeats what its text says. Strings for the glasses use only characters in `GLYPHS` (others are drawn as nothing on G2); a test checks it.
- The day strip outlines only times a contact can still take: slots of sent offers that are in the future and still free (`openOffers`), sent as intervals of the call length. The glasses never parse a time from a label.
- A finished focus session is added to `focus_days` once, whatever ended it (`countFocus`, the `counted` flag). On the glasses, a block ends from the long-press menu, or from the confirm screen (`end` in `screens.ts`, Back first) that the last list item ("Tap to end") opens; never from one tap.
- A contact with a call booked ahead gets no offer and no "can't talk" option, only a promise to reply. A booking is moved ("Running late") at most once. A booked Google event the wearer deletes or moves by hand drops or moves the booking (`syncBookings`).
- "Offer times to all" makes one preview per message from one calendar read (`POST /previews/batch`) and sends them with one request (`POST /previews/send`); the glasses show one text and send only previews with exactly that text and times.
- An offer does not hold its times. When a contact taps one, bookings made before it count as busy, so two contacts tapping the same time at once book it only once.
- Navigation on the glasses that a new state makes stale (a pin on the home screen, the focus picker) is dropped by `settle` in `screens.ts`, which `main.ts` calls after each poll.
- Tasks and follow-ups hold no message text. A task has an optional day (a date in the wearer's time zone) and an optional note, which is the wearer's own text. The glasses get only the due tasks (today or earlier, or any day), and a note only through `state.focus` while that task is in focus. A finished task is deleted with its note; a follow-up keeps the contact name and expires after 7 days.
- A long message is read page by page; the page position lives in the navigation state and belongs to the message on screen. Easy read (a setting, sent to the glasses in the state) only changes where lines break. The rules are in `docs/specs/easy-read.md`.
- Text pasted on the phone page of the glasses app stays in that app's local storage. It is never sent to the backend.
- No message text is written to logs or sent to an AI model. Logs are structured JSON events with scalar fields only.

## Conventions

- English only. User-facing strings live in `apps/backend/src/replies.ts` and `apps/glasses/src/i18n.ts`.
- Biome style: single quotes, no semicolons, 2 spaces, line width 120.
- This is a public project, and strangers will read the code. Write short, clear comments where the reason behind the code is not obvious: invariants, Telegram, Google and Even Hub API quirks, and security checks. Do not write comments that only repeat what the code says.
- Tests sit next to the code as `*.test.ts` and use `node:test` and `node:assert/strict`. There is no test framework dependency.
- Keep `README.md` current and good to look at. When a feature ships, a command changes or a limit goes away, update the README in the same change. It describes only what works; planned work goes under Roadmap.
- Nothing sensitive goes into a committed file, this one included: no tokens, real domains, server names, IP addresses, account names or personal data. Use `example.com` placeholders and environment variables. Specs (`docs/`) and tickets (`.scratch/`) are ignored by git on purpose.
