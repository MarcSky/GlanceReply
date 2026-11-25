<div align="center">

<img src="design/brand/cover.png" alt="A meeting seen through G2 glasses, with a message and three reply buttons in green" width="100%" />

# GlanceReply

**Telegram replies that know your calendar, on Even Realities G2.**

Two taps on the ring answer a message with real free times. No phone, no talking.

![Even Realities G2](https://img.shields.io/badge/Even%20Realities-G2-22c55e)
![Telegram Business API](https://img.shields.io/badge/Telegram-Business%20API-26a5e4?logo=telegram&logoColor=white)
![Google Calendar](https://img.shields.io/badge/Google-Calendar-4285f4?logo=googlecalendar&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178c6?logo=typescript&logoColor=white)
![Node 22.13+](https://img.shields.io/badge/node-22.13%2B-3c873a?logo=nodedotjs&logoColor=white)
![Backend runtime dependencies: 0](https://img.shields.io/badge/backend%20runtime%20deps-0-22c55e)

[One idea](#-one-idea) · [What it does](#-what-it-does) · [How it works](#-how-it-works) · [Guarantees](#-guarantees) · [Run locally](#-run-locally) · [Deploy](#-deploy) · [Roadmap](#-roadmap)

</div>

---

## ⚡ Thirty seconds in a meeting

You are in a meeting. You cannot talk and you cannot take out your phone. Someone asks on Telegram for a call.

| | |
|---|---|
| **1. Glance** | The glasses show the message with ready replies. |
| **2. Two taps** | Your own Telegram account sends: *"Busy till 15:30 (GMT+4). Free for a call at:"* with buttons **`15:40`** **`16:20`** **`Tomorrow 09:00`** |
| **3. They pick** | The contact taps a time. The call lands in your Google Calendar and the glasses say *"Anna picked 15:40"*. |
| **4. Running over?** | One selection sends *"Running 10 min late. 15:50?"* and moves the event. |

> **Track:** 04 · AI Assistants & Work, also entered for *Best Telegram integration*.
> **For:** G2 owners who spend the day in in-person meetings, lectures or on stage.
> **Built before 23 November 2026:** everything except the reading help (pages, Easy read, pasted text), tasks by day, task notes and the tabbed Mini App was written before the official build start.

## 🧩 One idea

**One thing in front of your eyes at a time, and your calendar decides which.**

A message costs more than the seconds it takes to read. You take out the phone, read a block of text, open the calendar, type an answer, and then find your way back to your work. With dyslexia, every one of these steps takes longer. GlanceReply does not try to make the steps faster. It takes them away:

| | Step | What happens |
|:-:|---|---|
| 1 | **Plan** | In the Mini App you give each task a day and, if you like, a note: the steps, an outline, what to say. |
| 2 | **Protect** | The calendar knows when you are free. You start Focus on a task from the glasses. Messages wait, and a reply offers only times after the session. |
| 3 | **Read** | What you read on the glasses comes one page at a time: the note of your task, a long message, a pasted summary. With Easy read it comes in short lines. |
| 4 | **Reply** | When a message does reach you, two taps answer it with times that the same calendar says are free. |

The calendar is the one source for both sides. It tells your contacts when you can talk, and it tells Focus how much time you have before the next meeting. Tasks say what the free time is for. Easy read decides how every text is shown.

## ✨ What it does

| | Feature | What you get |
|:-:|---|---|
| 🗓️ | **Calendar-aware replies** | Every offered time is free in your calendar, inside your working hours, outside your daily break. |
| 👆 | **One-tap booking** | The contact picks a time with a button. One offer books at most one event. |
| ⏱️ | **Running late** | One selection tells the contact and moves the event. |
| 🎯 | **Focus 25 / 50 / 90 min** | Messages are held back and only the count is shown. Everything arrives as one batch when focus ends. Nobody is answered automatically. |
| ✅ | **Tasks by day** | Add a task in the Mini App for today, for one of the next six days, or for any day. From its day on, the glasses offer it when focus starts, and a task you did not finish stays on the list. The glasses ask whether it is done. A finished task is deleted. |
| 📝 | **Task notes** | A task can carry a note of up to 2,000 characters. During focus on that task, **Read note** shows it on the glasses page by page. |
| 💬 | **Later and follow-ups** | *Later* brings a message back when the meeting ends. After *"Will reply later"* the contact stays on a short "Reply to" list for up to 7 days. |
| ⭐ | **Urgent** | Optional. Replies sent during a busy block carry an **Urgent** button priced in Telegram Stars (5, 10 or 25). A contact who pays gets through at once, even during focus. You can give the Stars back with one tap. |
| 🧪 | **Practice message** | The moment the glasses are paired, a practice message arrives. You try the two taps before connecting anything else. Its reply is sent to nobody. |
| 📊 | **End-of-block summary** | When a meeting ends, the glasses say who you promised to answer, how many replies you sent and how many Stars came in. |
| 📖 | **Read it all** | A long message is read page by page with **More**. The reply options stay on every page. |
| 🔤 | **Easy read** | Optional. Messages, reply previews, task notes and pasted text come in short lines of about four words, which are easier to read with dyslexia. It follows a 2013 study of 103 students with dyslexia; it does not promise faster reading. |
| 📋 | **Read pasted text** | Paste a meeting summary on the phone and read it on the glasses, one point per page. Works without Telegram. The text never leaves the phone. |
| 📅 | **Today** | The Mini App opens on the rest of the day: busy blocks without titles, free windows, booked calls and follow-ups. |
| 🧭 | **Five short tabs** | The Mini App has tabs at the bottom: Today, Tasks, Calendar, Reading and More. Each holds one subject, and the days with calls are one row of buttons. |

Setup is two steps in the Mini App: pair the glasses, then connect Telegram. Google Calendar is a suggestion after that, not a requirement.

> [!NOTE]
> Urgent is covered by automated tests against a fake Telegram. It has not yet been run with real Stars on two real accounts.
> The reading help and task notes are covered by automated tests. They have not yet been tried on real glasses or by a reader with dyslexia.

## 🧭 How it works

```mermaid
flowchart LR
    G2["🕶️ G2 glasses"] <-->|Bluetooth| EVEN["Even Realities app<br/><code>apps/glasses</code>"]
    EVEN -->|HTTPS| API["<code>apps/backend</code><br/>Node, SQLite"]
    MINI["Telegram Mini App<br/><code>apps/miniapp</code>"] -->|HTTPS| API
    TG["Telegram<br/>Business Bot API"] <--> API
    API <--> GC["Google Calendar"]
```

| Folder | Contents |
|---|---|
| `packages/contract` | Shared request and response types |
| `apps/backend` | Node 22 server with no runtime dependencies; storage is one SQLite file |
| `apps/glasses` | Even Hub app for G2: a pure renderer, plus one module that touches the SDK |
| `apps/miniapp` | Setup and settings page inside Telegram, served by the backend at `/app/` |

## 🔒 Guarantees

- **Nothing is sent without the Send tap**, and exactly the previewed text is sent.
- **Every offered time is checked three times**: before it is shown, before it is sent, and when the contact taps it. If a connected calendar cannot be read, replies carry no time.
- **A reply is never sent twice**, and one offer books at most one event.
- **No message text goes to an AI model**, is stored longer than needed, or is written to logs.
- **Pasted text stays on the phone.** It is never sent to the backend.
- **A task note is your own text.** It is stored on the server only until the task is done, then deleted with the task. It is never written to logs or sent to an AI model.
- **Google access is narrow**: free/busy, your own events and the calendar list. Tokens are encrypted at rest.
- **Without Google Calendar**, replies carry a time only while you set **Busy 30 / 45 / 60 min** on the glasses. A picked call is then saved in GlanceReply, not in a calendar.
- **Only the contact can pay for Urgent**, the amount is checked before Telegram takes the payment, and the Stars go to you.

## 🚀 Run locally

Requires Node 22.13+ and pnpm.

```bash
pnpm install
cp .env.example .env
```

| Variable | Value |
|---|---|
| `BOT_TOKEN` | From @BotFather, with **Secretary Mode** (formerly Business Mode, under Bot Settings) switched on |
| `ENCRYPTION_KEY` | `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google Cloud OAuth client (Web); redirect URI `PUBLIC_URL/google/callback` |
| `PUBLIC_URL` | Public HTTPS address of the backend |
| `TELEGRAM_MODE` | `polling` locally, `webhook` in production (with `WEBHOOK_SECRET`) |

```bash
pnpm --filter @glancereply/miniapp build
pnpm dev:backend
VITE_API_URL=https://your-backend VITE_BOT_NAME=@YourBot pnpm dev:glasses
evenhub-simulator http://localhost:5173
```

1. In @BotFather, set the Mini App URL to `PUBLIC_URL/app/`.
2. In Telegram: **Settings → Telegram Business → Chatbots**, add the bot, choose chats, allow replies.
3. The glasses show a code. Open the bot's Mini App and enter it. A practice message arrives on the glasses.
4. Connect Google Calendar when the Mini App suggests it. Without a calendar, pick **Busy 30 / 45 / 60 min** on the glasses when a meeting starts.

Keep real tokens, domains and server names in `.env` and in your shell, never in a committed file.

## 📦 Deploy

<details>
<summary><b>Server: two containers with Docker Compose</b></summary>

<br/>

`deploy/compose.yml` runs the backend and Caddy, which serves HTTPS and gets the certificate. Point a domain at the server. In Cloudflare, set the record to **DNS only** so Caddy can get its certificate.

One-time server setup, as root:

```bash
curl -fsSL https://get.docker.com | sh
apt-get install -y rsync
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
mkdir -p /opt/glancereply
```

Put the production `.env` at `/opt/glancereply/.env`, with `PUBLIC_URL=https://your-domain` and a `WEBHOOK_SECRET`. Then deploy from your machine:

```bash
DEPLOY_HOST=root@your-server ./deploy/deploy.sh
```

The script copies the code with `rsync`, builds the image on the server and restarts the containers. The image runs as a non-root user and keeps its SQLite database in a Docker volume. Run a single instance: SQLite is the only store.

</details>

<details>
<summary><b>Glasses app: package for Even Hub</b></summary>

<br/>

```bash
VITE_API_URL=https://your-backend VITE_BOT_NAME=@YourBot pnpm pack:glasses
```

The package may only call the backend named in `VITE_API_URL`: the build writes that origin into the packed manifest. `apps/glasses/app.json` in the repository keeps a placeholder.

Run `evenhub login` once, then publish from `apps/glasses`: `pnpm store:create` for the first upload (it sets the name, tagline and `icon.png`), `pnpm store:update` to change them later, and `evenhub upload glancereply.ehpk -m "<changes>"` for new versions.

</details>

## 🧪 Checks

```bash
pnpm test        # node:test, the real HTTP server against fake Telegram and Calendar
pnpm typecheck
pnpm run lint    # Biome
pnpm build
```

## 🗺️ Roadmap

- **Run Urgent with real Stars** on two real accounts.
- **Try the reading help on real glasses** and with a reader with dyslexia.
- **Line focus.** The current line bright and the others dim, like a reading ruler. Built only if the trial supports it.

## 🚧 Limits

- The glasses show nothing while GlanceReply is closed, and only one G2 app runs at a time.
- Private chats only, those you allowed the bot, within 24 h of the contact's last message.
- One Business bot per Telegram account.
- Connecting the bot (Telegram Business → Chatbots) needs Telegram Premium on the wearer's account. Contacts need nothing.
- English only.
