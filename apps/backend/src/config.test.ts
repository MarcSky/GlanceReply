import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadConfig } from './config.ts'

const base = {
  BOT_TOKEN: '1:abc',
  ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64'),
  GOOGLE_CLIENT_ID: 'id',
  GOOGLE_CLIENT_SECRET: 'secret',
  PUBLIC_URL: 'https://glancereply.test/',
}

test('defaults are applied and the public URL is normalised', () => {
  const c = loadConfig(base)
  assert.equal(c.publicUrl, 'https://glancereply.test')
  assert.equal(c.mode, 'polling')
  assert.equal(c.port, 8787)
  assert.equal(c.dbPath, 'data/glancereply.db')
  assert.match(c.webhookSecret, /^[\w-]+$/)
})

test('missing or invalid values stop the start', () => {
  for (const key of Object.keys(base)) {
    const env: Record<string, string> = { ...base }
    delete env[key]
    assert.throws(() => loadConfig(env), new RegExp(key))
  }
  assert.throws(() => loadConfig({ ...base, ENCRYPTION_KEY: 'c2hvcnQ=' }), /32 bytes/)
  assert.throws(() => loadConfig({ ...base, TELEGRAM_MODE: 'webhook' }), /WEBHOOK_SECRET/)
  assert.throws(
    () => loadConfig({ ...base, TELEGRAM_MODE: 'webhook', WEBHOOK_SECRET: 'bad secret!' }),
    /WEBHOOK_SECRET/,
  )
  assert.throws(() => loadConfig({ ...base, PORT: 'eighty' }), /PORT/)
})
