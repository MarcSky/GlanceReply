import assert from 'node:assert/strict'
import { rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import { botApi, readUpdate, type Update } from './telegram.ts'

type Call = { url: string; body: Record<string, unknown> }

function stubFetch(t: TestContext, respond: (method: string, body: Record<string, unknown>) => unknown) {
  const calls: Call[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const raw = init?.body
    const body = (raw instanceof FormData ? Object.fromEntries(raw) : JSON.parse(String(raw ?? '{}'))) as Record<
      string,
      unknown
    >
    calls.push({ url, body })
    const out = respond(url.split('/').at(-1) ?? '', body)
    if (out instanceof Error) throw out
    return new Response(JSON.stringify(out))
  }) as typeof fetch
  t.after(() => {
    globalThis.fetch = original
  })
  return calls
}

const message = {
  message_id: 5,
  business_connection_id: 'c1',
  chat: { id: 200, type: 'private' },
  from: { id: 200, first_name: 'Anna', is_bot: false },
  text: 'Hi',
}

test('valid updates are read field by field', () => {
  const update = readUpdate({ update_id: 7, business_message: message, unknown_field: 1 })
  assert.deepEqual(update?.business_message, {
    ...message,
    from: { ...message.from, last_name: undefined },
    caption: undefined,
    successful_payment: undefined,
  })
  assert.equal(update?.update_id, 7)
})

test('malformed parts are dropped and oversized text is cut', () => {
  assert.equal(readUpdate(null), null)
  assert.equal(readUpdate([]), null)
  assert.equal(readUpdate({ update_id: '7' }), null)
  const bad = readUpdate({
    update_id: 1,
    business_message: { ...message, chat: { id: 'x', type: 'private' } },
    edited_business_message: { ...message, text: 'a'.repeat(5000) },
    business_connection: { id: 'c1', user: { id: 1 } },
    deleted_business_messages: { business_connection_id: 'c1', chat: { id: 1 }, message_ids: [1, 'two'] },
    callback_query: { id: 'q', from: { id: 2 }, data: 'x'.repeat(100) },
  }) as Update
  assert.equal(bad.business_message, undefined)
  assert.equal(bad.edited_business_message?.text?.length, 4096)
  assert.equal(bad.business_connection, undefined)
  assert.equal(bad.deleted_business_messages, undefined)
  assert.equal(bad.callback_query?.data?.length, 64)
  const many = readUpdate({
    update_id: 2,
    deleted_business_messages: { business_connection_id: 'c1', chat: { id: 1 }, message_ids: Array(1001).fill(1) },
  })
  assert.equal(many?.deleted_business_messages, undefined)
})

test('send reports delivery, a refusal, or throws when the outcome is unknown', async (t) => {
  let reply: unknown = { ok: true, result: { message_id: 99 } }
  const calls = stubFetch(t, () => reply)
  const bot = botApi('TOKEN')
  assert.deepEqual(await bot.send('c1', 200, 'Hello', [{ text: '15:40', data: 's:a:0' }]), { ok: true, id: 99 })
  assert.match(calls[0]?.url ?? '', /\/botTOKEN\/sendMessage$/)
  assert.deepEqual(calls[0]?.body, {
    business_connection_id: 'c1',
    chat_id: 200,
    text: 'Hello',
    reply_markup: { inline_keyboard: [[{ text: '15:40', callback_data: 's:a:0' }]] },
  })
  reply = { ok: true, result: {} }
  assert.deepEqual(await bot.send('c1', 200, 'Plain', []), { ok: false })
  assert.equal('reply_markup' in (calls[1]?.body ?? {}), false)
  reply = { ok: false, description: 'Forbidden' }
  assert.deepEqual(await bot.send('c1', 200, 'x', []), { ok: false })
  reply = new Error('network down')
  await assert.rejects(bot.send('c1', 200, 'x', []))
  assert.equal(await bot.edit('c1', 200, 1, 'x', []), false)
  await bot.answer('q', 'Booked')
})

test('the welcome picture is uploaded once, then sent by file_id; without it the caption goes as text', async (t) => {
  const photo = join(tmpdir(), `welcome-${process.pid}.jpg`)
  writeFileSync(photo, 'jpeg bytes')
  t.after(() => rmSync(photo, { force: true }))
  let refuse = false
  const calls = stubFetch(t, (method) =>
    method === 'sendPhoto'
      ? refuse
        ? { ok: false, description: 'Bad Request' }
        : { ok: true, result: { photo: [{ file_id: 'small' }, { file_id: 'large' }] } }
      : { ok: true, result: {} },
  )
  const bot = botApi('TOKEN')
  const markup = { inline_keyboard: [[{ text: 'Open', web_app: { url: 'https://example.com/app/' } }]] }
  assert.equal(await bot.welcome(1, photo, '<b>Hi</b>', 'Open', 'https://example.com/app/'), true)
  // Multipart fields are strings; the keyboard travels as JSON, and the file as a blob.
  assert.equal(calls[0]?.body.chat_id, '1')
  assert.equal(calls[0]?.body.parse_mode, 'HTML')
  assert.deepEqual(JSON.parse(String(calls[0]?.body.reply_markup)), markup)
  assert.ok(calls[0]?.body.photo instanceof Blob)
  assert.equal(await bot.welcome(2, photo, '<b>Hi</b>', 'Open', 'https://example.com/app/'), true)
  assert.deepEqual(calls[1]?.body, {
    chat_id: 2,
    caption: '<b>Hi</b>',
    parse_mode: 'HTML',
    reply_markup: markup,
    photo: 'large',
  })

  refuse = true
  const fresh = botApi('TOKEN')
  assert.equal(
    await fresh.welcome(3, join(tmpdir(), 'missing.jpg'), '<b>Hi</b>', 'Open', 'https://example.com/app/'),
    true,
  )
  assert.equal(await fresh.welcome(3, photo, '<b>Hi</b>', 'Open', 'https://example.com/app/'), true)
  assert.deepEqual(
    calls.slice(2).map((c) => c.url.split('/').at(-1)),
    ['sendMessage', 'sendPhoto', 'sendMessage'],
  )
  assert.deepEqual(calls.at(-1)?.body, { chat_id: 3, text: '<b>Hi</b>', parse_mode: 'HTML', reply_markup: markup })
})

test('polling backs off after a refusal, skips unreadable updates and stops on abort', async (t) => {
  const stop = new AbortController()
  let polls = 0
  const calls = stubFetch(t, (method) => {
    if (method === 'deleteWebhook') return { ok: true }
    polls++
    if (polls === 1) return { ok: false, description: 'Conflict' }
    if (polls === 2) return { ok: true, result: [{ update_id: 'bad' }, { update_id: 10, business_message: message }] }
    stop.abort()
    return { ok: true, result: [] }
  })
  const seen: Update[] = []
  const errors: string[] = []
  await botApi('TOKEN', 1).poll(
    async (u) => {
      seen.push(u)
    },
    stop.signal,
    (e) => errors.push(String(e)),
  )
  assert.equal(seen.length, 1)
  assert.equal(seen[0]?.business_message?.text, 'Hi')
  assert.match(errors[0] ?? '', /Conflict/)
  assert.equal(calls.at(-1)?.body.offset, 11)
})

test('payments and pre-checkout questions are read field by field', () => {
  const paid = readUpdate({
    update_id: 3,
    message: {
      ...message,
      successful_payment: {
        currency: 'XTR',
        total_amount: 10,
        invoice_payload: 'pass1',
        telegram_payment_charge_id: 'ch1',
      },
    },
    pre_checkout_query: { id: 'q1', from: { id: 200 }, currency: 'XTR', total_amount: 10, invoice_payload: 'pass1' },
  })
  assert.deepEqual(paid?.message?.successful_payment, {
    currency: 'XTR',
    total_amount: 10,
    invoice_payload: 'pass1',
    charge: 'ch1',
  })
  assert.equal(paid?.pre_checkout_query?.invoice_payload, 'pass1')
  const bad = readUpdate({
    update_id: 4,
    message: { ...message, successful_payment: { currency: 'XTR', total_amount: '10', invoice_payload: 'p' } },
    pre_checkout_query: {
      id: 'q1',
      from: { id: 200 },
      currency: 'XTR',
      total_amount: 10,
      invoice_payload: 'x'.repeat(200),
    },
  })
  assert.equal(bad?.message?.successful_payment, undefined)
  assert.equal(bad?.pre_checkout_query, undefined)
  for (const total_amount of [0, -5, 1.5])
    assert.equal(
      readUpdate({
        update_id: 5,
        pre_checkout_query: { id: 'q', from: { id: 200 }, currency: 'XTR', total_amount, invoice_payload: 'p' },
      })?.pre_checkout_query,
      undefined,
    )
})

test('link buttons go on their own row; invoices, checkout, markup and refunds call the Bot API', async (t) => {
  const calls = stubFetch(t, (method) =>
    method === 'createInvoiceLink' ? { ok: true, result: 'https://t.me/$abc' } : { ok: true, result: true },
  )
  const bot = botApi('TOKEN')
  const buttons = [
    { text: '15:40', data: 's:a:0' },
    { text: 'Urgent · 10 ⭐', url: 'https://t.me/$abc' },
  ]
  await bot.send('c1', 200, 'Hello', buttons)
  assert.deepEqual(calls[0]?.body.reply_markup, {
    inline_keyboard: [
      [{ text: '15:40', callback_data: 's:a:0' }],
      [{ text: 'Urgent · 10 ⭐', url: 'https://t.me/$abc' }],
    ],
  })
  const link = await bot.invoiceLink('c1', { title: 'T', description: 'D', payload: 'pass1', stars: 10 })
  assert.equal(link, 'https://t.me/$abc')
  assert.deepEqual(calls[1]?.body, {
    business_connection_id: 'c1',
    title: 'T',
    description: 'D',
    payload: 'pass1',
    currency: 'XTR',
    prices: [{ label: 'T', amount: 10 }],
  })
  await bot.checkout('q1', false, 'Closed')
  assert.deepEqual(calls[2]?.body, { pre_checkout_query_id: 'q1', ok: false, error_message: 'Closed' })
  await bot.checkout('q2', true)
  assert.deepEqual(calls[3]?.body, { pre_checkout_query_id: 'q2', ok: true })
  assert.equal(await bot.markup('c1', 200, 5, []), true)
  assert.match(calls[4]?.url ?? '', /editMessageReplyMarkup$/)
  assert.equal(await bot.refund(200, 'ch1'), true)
  assert.deepEqual(calls[5]?.body, { user_id: 200, telegram_payment_charge_id: 'ch1' })
})
