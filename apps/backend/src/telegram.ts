import { readFile } from 'node:fs/promises'

export type Button = { text: string; data: string } | { text: string; url: string }

export type Invoice = { title: string; description: string; payload: string; stars: number }

export type SendOutcome = { ok: true; id: number } | { ok: false }

export interface Telegram {
  send(connection: string, chat: number, text: string, buttons: Button[]): Promise<SendOutcome>
  edit(connection: string, chat: number, message: number, text: string, buttons: Button[]): Promise<boolean>
  answer(callbackId: string, text: string): Promise<void>
  appButton(chat: number, text: string, button: string, url: string): Promise<boolean>
  welcome(chat: number, photo: string | null, caption: string, button: string, url: string): Promise<boolean>
  markup(connection: string, chat: number, message: number, buttons: Button[]): Promise<boolean>
  invoiceLink(connection: string, invoice: Invoice): Promise<string | null>
  checkout(queryId: string, ok: boolean, error?: string): Promise<void>
  refund(user: number, charge: string): Promise<boolean>
}

export type Payment = { currency: string; total_amount: number; invoice_payload: string; charge: string }

export type PreCheckout = {
  id: string
  from: TgUser
  currency: string
  total_amount: number
  invoice_payload: string
}

export type TgUser = { id: number; is_bot?: boolean; first_name?: string; last_name?: string }

export type TgMessage = {
  message_id: number
  business_connection_id?: string
  chat: { id: number; type: string }
  from?: TgUser
  text?: string
  caption?: string
  successful_payment?: Payment
}

export type Connection = {
  id: string
  user: TgUser
  is_enabled: boolean
  can_reply?: boolean
  rights?: { can_reply?: boolean }
}

export type Deletion = { business_connection_id: string; chat: { id: number }; message_ids: number[] }

export type CallbackQuery = { id: string; from: TgUser; data?: string; message?: TgMessage }

export type Update = {
  update_id: number
  message?: TgMessage
  business_connection?: Connection
  business_message?: TgMessage
  edited_business_message?: TgMessage
  deleted_business_messages?: Deletion
  callback_query?: CallbackQuery
  pre_checkout_query?: PreCheckout
}

export const ALLOWED_UPDATES = [
  'message',
  'business_connection',
  'business_message',
  'edited_business_message',
  'deleted_business_messages',
  'callback_query',
  'pre_checkout_query',
]

const MAX_TEXT = 4096
const MAX_NAME = 64
const MAX_IDS = 1000

type Obj = Record<string, unknown>

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const isId = (v: unknown): v is number => Number.isSafeInteger(v)
const isStr = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max
const isStars = (v: unknown): v is number => isId(v) && v > 0
const optStr = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined)

function readUser(v: unknown): TgUser | undefined {
  if (!isObj(v) || !isId(v.id)) return undefined
  return {
    id: v.id,
    is_bot: v.is_bot === true,
    first_name: optStr(v.first_name, MAX_NAME),
    last_name: optStr(v.last_name, MAX_NAME),
  }
}

const MAX_PAYLOAD = 128

function readPayment(v: unknown): Payment | undefined {
  if (
    !isObj(v) ||
    !isStr(v.currency, 8) ||
    !isStars(v.total_amount) ||
    !isStr(v.invoice_payload, MAX_PAYLOAD) ||
    !isStr(v.telegram_payment_charge_id, 256)
  )
    return undefined
  return {
    currency: v.currency,
    total_amount: v.total_amount,
    invoice_payload: v.invoice_payload,
    charge: v.telegram_payment_charge_id,
  }
}

function readPreCheckout(v: unknown): PreCheckout | undefined {
  const from = isObj(v) ? readUser(v.from) : undefined
  if (
    !isObj(v) ||
    !from ||
    !isStr(v.id, 256) ||
    !isStr(v.currency, 8) ||
    !isStars(v.total_amount) ||
    !isStr(v.invoice_payload, MAX_PAYLOAD)
  )
    return undefined
  return { id: v.id, from, currency: v.currency, total_amount: v.total_amount, invoice_payload: v.invoice_payload }
}

function readMessage(v: unknown): TgMessage | undefined {
  if (!isObj(v) || !isId(v.message_id) || !isObj(v.chat) || !isId(v.chat.id) || !isStr(v.chat.type, 32))
    return undefined
  return {
    message_id: v.message_id,
    business_connection_id: optStr(v.business_connection_id, 256),
    chat: { id: v.chat.id, type: v.chat.type },
    from: readUser(v.from),
    text: optStr(v.text, MAX_TEXT),
    caption: optStr(v.caption, MAX_TEXT),
    successful_payment: readPayment(v.successful_payment),
  }
}

function readConnection(v: unknown): Connection | undefined {
  const user = isObj(v) ? readUser(v.user) : undefined
  if (!isObj(v) || !user || !isStr(v.id, 256) || typeof v.is_enabled !== 'boolean') return undefined
  return {
    id: v.id,
    user,
    is_enabled: v.is_enabled,
    can_reply: v.can_reply === true,
    rights: isObj(v.rights) ? { can_reply: v.rights.can_reply === true } : undefined,
  }
}

function readDeletion(v: unknown): Deletion | undefined {
  if (
    !isObj(v) ||
    !isStr(v.business_connection_id, 256) ||
    !isObj(v.chat) ||
    !isId(v.chat.id) ||
    !Array.isArray(v.message_ids) ||
    v.message_ids.length > MAX_IDS ||
    !v.message_ids.every(isId)
  )
    return undefined
  return { business_connection_id: v.business_connection_id, chat: { id: v.chat.id }, message_ids: v.message_ids }
}

function readCallback(v: unknown): CallbackQuery | undefined {
  const from = isObj(v) ? readUser(v.from) : undefined
  if (!isObj(v) || !from || !isStr(v.id, 256)) return undefined
  return { id: v.id, from, data: optStr(v.data, 64), message: readMessage(v.message) }
}

export function readUpdate(raw: unknown): Update | null {
  if (!isObj(raw) || !isId(raw.update_id)) return null
  return {
    update_id: raw.update_id,
    message: readMessage(raw.message),
    business_connection: readConnection(raw.business_connection),
    business_message: readMessage(raw.business_message),
    edited_business_message: readMessage(raw.edited_business_message),
    deleted_business_messages: readDeletion(raw.deleted_business_messages),
    callback_query: readCallback(raw.callback_query),
    pre_checkout_query: readPreCheckout(raw.pre_checkout_query),
  }
}

const keyboard = (buttons: Button[]) => {
  const slots = buttons.flatMap((b) => ('data' in b ? [{ text: b.text, callback_data: b.data }] : []))
  const links = buttons.flatMap((b) => ('url' in b ? [{ text: b.text, url: b.url }] : []))
  return { inline_keyboard: [slots, links].filter((row) => row.length) }
}

type ApiResult<T> = { ok: boolean; result?: T; description?: string }

export function botApi(token: string, retryMs = 2000) {
  const call = async <T>(method: string, body: unknown, timeoutMs = 10_000): Promise<ApiResult<T>> => {
    const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      // A file upload goes as FormData, which sets its own multipart content type.
      ...(body instanceof FormData
        ? { body }
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    })
    return (await response.json()) as ApiResult<T>
  }

  // Telegram keeps an uploaded photo and returns its file_id, so the welcome picture is uploaded once per process.
  let welcomeFile: string | null = null
  async function sendPhoto(fields: Record<string, unknown>, path: string) {
    if (welcomeFile) return (await call('sendPhoto', { ...fields, photo: welcomeFile })).ok
    const form = new FormData()
    for (const [key, value] of Object.entries(fields))
      form.set(key, typeof value === 'string' ? value : JSON.stringify(value))
    form.set('photo', new Blob([await readFile(path)], { type: 'image/jpeg' }), 'welcome.jpg')
    const result = await call<{ photo?: { file_id: string }[] }>('sendPhoto', form, 30_000)
    welcomeFile = (result.ok && result.result?.photo?.at(-1)?.file_id) || null
    return result.ok
  }

  const api: Telegram = {
    async send(connection, chat, text, buttons) {
      const result = await call<{ message_id: number }>('sendMessage', {
        business_connection_id: connection,
        chat_id: chat,
        text,
        ...(buttons.length ? { reply_markup: keyboard(buttons) } : {}),
      })
      const id = result.result?.message_id
      return result.ok && isId(id) ? { ok: true, id } : { ok: false }
    },
    async edit(connection, chat, message, text, buttons) {
      const result = await call('editMessageText', {
        business_connection_id: connection,
        chat_id: chat,
        message_id: message,
        text,
        reply_markup: keyboard(buttons),
      }).catch(() => ({ ok: false }))
      return result.ok
    },
    async answer(callbackId, text) {
      await call('answerCallbackQuery', { callback_query_id: callbackId, text }).catch(() => undefined)
    },
    // A web_app button opens the Mini App with signed initData, which is how the Mini App knows who the user is.
    async appButton(chat, text, button, url) {
      const result = await call('sendMessage', {
        chat_id: chat,
        text,
        reply_markup: { inline_keyboard: [[{ text: button, web_app: { url } }]] },
      }).catch(() => ({ ok: false }))
      return result.ok
    },
    // A picture with an HTML caption and the Mini App button. Without the picture (no file, upload refused) the
    // same words still go out as a text message.
    async welcome(chat, photo, caption, button, url) {
      const reply_markup = { inline_keyboard: [[{ text: button, web_app: { url } }]] }
      if (
        photo &&
        (await sendPhoto({ chat_id: chat, caption, parse_mode: 'HTML', reply_markup }, photo).catch(() => false))
      )
        return true
      const result = await call('sendMessage', {
        chat_id: chat,
        text: caption,
        parse_mode: 'HTML',
        reply_markup,
      }).catch(() => ({ ok: false }))
      return result.ok
    },
    async markup(connection, chat, message, buttons) {
      const result = await call('editMessageReplyMarkup', {
        business_connection_id: connection,
        chat_id: chat,
        message_id: message,
        reply_markup: keyboard(buttons),
      }).catch(() => ({ ok: false }))
      return result.ok
    },
    async invoiceLink(connection, invoice) {
      const result = await call<string>('createInvoiceLink', {
        business_connection_id: connection,
        title: invoice.title,
        description: invoice.description,
        payload: invoice.payload,
        currency: 'XTR',
        prices: [{ label: invoice.title, amount: invoice.stars }],
      }).catch(() => ({ ok: false, result: undefined }))
      return result.ok && typeof result.result === 'string' ? result.result : null
    },
    async checkout(queryId, ok, error) {
      await call('answerPreCheckoutQuery', {
        pre_checkout_query_id: queryId,
        ok,
        ...(ok ? {} : { error_message: error }),
      }).catch(() => undefined)
    },
    async refund(user, charge) {
      const result = await call('refundStarPayment', { user_id: user, telegram_payment_charge_id: charge }).catch(
        () => ({ ok: false }),
      )
      return result.ok
    },
  }

  return {
    ...api,
    // The texts on the bot's empty chat ("What can this bot do?") and in its profile. Telegram keeps them, so
    // setting them at each start only keeps them in step with the code.
    describe: async (description: string, about: string) =>
      (
        await Promise.all([
          call('setMyDescription', { description }),
          call('setMyShortDescription', { short_description: about }),
        ])
      ).every((r) => r.ok),
    setWebhook: (url: string, secret: string) =>
      call('setWebhook', { url, secret_token: secret, allowed_updates: ALLOWED_UPDATES }),
    async poll(onUpdate: (u: Update) => Promise<void>, signal: AbortSignal, onError: (e: unknown) => void) {
      await call('deleteWebhook', {}).catch(onError)
      let offset = 0
      while (!signal.aborted) {
        try {
          const result = await call<unknown[]>(
            'getUpdates',
            { offset, timeout: 30, allowed_updates: ALLOWED_UPDATES },
            40_000,
          )
          if (!result.ok || !Array.isArray(result.result))
            throw new Error(`getUpdates rejected: ${result.description ?? 'no description'}`)
          const before = offset
          for (const raw of result.result) {
            const update = readUpdate(raw)
            if (!update) continue
            await onUpdate(update).catch(onError)
            offset = update.update_id + 1
          }
          if (result.result.length && offset === before) throw new Error('getUpdates returned unreadable updates')
        } catch (e) {
          if (signal.aborted) return
          onError(e)
          await new Promise((resolve) => setTimeout(resolve, retryMs))
        }
      }
    },
  }
}
