import { loadConfig } from './config.ts'
import { openDb } from './db.ts'
import { googleCalendar } from './google.ts'
import { createHttp } from './http.ts'
import { createService, describeError, type Log } from './service.ts'
import { botApi } from './telegram.ts'

const c = loadConfig(process.env)
const log: Log = (event, data) => console.log(JSON.stringify({ t: new Date().toISOString(), event, ...data }))
const db = openDb(c.dbPath)
const bot = botApi(c.botToken)
const cal = googleCalendar({
  clientId: c.googleClientId,
  clientSecret: c.googleClientSecret,
  redirectUri: `${c.publicUrl}/google/callback`,
})
const svc = createService({
  db,
  telegram: bot,
  calendar: cal,
  now: Date.now,
  key: c.key,
  botToken: c.botToken,
  appUrl: `${c.publicUrl}/app/`,
  log,
})
const server = createHttp(svc, {
  webhookSecret: c.webhookSecret,
  miniappDir: c.miniappDir,
  corsOrigin: c.corsOrigin,
  log,
})
const stop = new AbortController()

server.listen(c.port, () => log('listening', { port: c.port, mode: c.mode }))

if (c.mode === 'webhook') {
  const r = await bot.setWebhook(`${c.publicUrl}/telegram/webhook`, c.webhookSecret)
  log('webhook_set', { ok: r.ok })
} else {
  void bot.poll(svc.handleUpdate, stop.signal, (e) => log('poll_error', { error: describeError(e) }))
}

const shutdown = () => {
  stop.abort()
  server.close(() => {
    db.close()
    process.exit(0)
  })
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
