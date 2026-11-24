import { newToken } from './crypto.ts'

export function loadConfig(env: NodeJS.ProcessEnv) {
  const need = (k: string) => {
    const v = env[k]
    if (!v) throw new Error(`Missing environment variable ${k}`)
    return v
  }
  const key = Buffer.from(need('ENCRYPTION_KEY'), 'base64')
  if (key.length !== 32) throw new Error('ENCRYPTION_KEY must be 32 bytes, base64-encoded')
  const mode = env.TELEGRAM_MODE === 'webhook' ? 'webhook' : 'polling'
  const webhookSecret = mode === 'webhook' ? need('WEBHOOK_SECRET') : env.WEBHOOK_SECRET || newToken()
  if (!/^[\w-]{1,256}$/.test(webhookSecret)) throw new Error('WEBHOOK_SECRET may contain only A-Z, a-z, 0-9, _ and -')
  const port = Number(env.PORT ?? 8787)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a number from 1 to 65535')
  return {
    botToken: need('BOT_TOKEN'),
    key,
    googleClientId: need('GOOGLE_CLIENT_ID'),
    googleClientSecret: need('GOOGLE_CLIENT_SECRET'),
    publicUrl: need('PUBLIC_URL').replace(/\/+$/, ''),
    mode,
    webhookSecret,
    port,
    dbPath: env.DB_PATH ?? 'data/glancereply.db',
    corsOrigin: env.CORS_ORIGIN ?? '*',
    miniappDir: env.MINIAPP_DIR ?? 'apps/miniapp/dist',
  }
}
