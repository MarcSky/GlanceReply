import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hash, newCode, newId, newToken, seal, signInitData, unseal, verifyInitData } from './crypto.ts'

const KEY = Buffer.alloc(32, 1)
const BOT = 'bot-token'
const NOW = Date.UTC(2026, 10, 25, 12)
const fields = (id: unknown, authAt = NOW) => ({
  auth_date: String(Math.floor(authAt / 1000)),
  user: JSON.stringify({ id, first_name: 'W' }),
})

test('sealed values round-trip and differ every time', () => {
  const a = seal(KEY, 'refresh-token')
  const b = seal(KEY, 'refresh-token')
  assert.notEqual(a, b)
  assert.equal(unseal(KEY, a), 'refresh-token')
})

test('tampered or foreign sealed values are rejected', () => {
  const sealed = Buffer.from(seal(KEY, 'secret'), 'base64')
  sealed[sealed.length - 1] = (sealed[sealed.length - 1] ?? 0) ^ 1
  assert.throws(() => unseal(KEY, sealed.toString('base64')))
  assert.throws(() => unseal(Buffer.alloc(32, 2), seal(KEY, 'secret')))
})

test('init data is accepted only when signed by the bot and fresh', () => {
  assert.equal(verifyInitData(signInitData(fields(42), BOT), BOT, NOW), 42)
  assert.equal(verifyInitData(signInitData(fields(42), 'other-bot'), BOT, NOW), null)
  assert.equal(verifyInitData(signInitData(fields(42, NOW - 86_400_001), BOT), BOT, NOW), null)
  assert.equal(verifyInitData(signInitData(fields('42'), BOT), BOT, NOW), null)
  assert.equal(verifyInitData(signInitData({ auth_date: String(NOW / 1000) }, BOT), BOT, NOW), null)
  const tampered = signInitData(fields(42), BOT).replace('%3A42', '%3A43')
  assert.equal(verifyInitData(tampered, BOT, NOW), null)
  assert.equal(verifyInitData('', BOT, NOW), null)
  assert.equal(verifyInitData('hash=abc', BOT, NOW), null)
})

test('random values have the expected shape', () => {
  assert.match(newCode(), /^\d{6}$/)
  assert.match(newToken(), /^[\w-]{43}$/)
  assert.match(newId(), /^[\w-]{16}$/)
  assert.equal(hash('x'), hash('x'))
  assert.notEqual(hash('x'), hash('y'))
})
