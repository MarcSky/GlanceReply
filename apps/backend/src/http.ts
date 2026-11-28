import { timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { extname, resolve, sep } from 'node:path'
import type { ErrorBody } from '@glancereply/contract'
import { describeError, HttpError, type Log, type Service } from './service.ts'
import { readUpdate } from './telegram.ts'

export type HttpOptions = {
  webhookSecret: string
  miniappDir: string | null
  corsOrigin: string
  log: Log
}

type RouteRequest = { req: IncomingMessage; url: URL; params: string[]; body: () => Promise<unknown> }
type RouteResponse = { status: number; json?: unknown; html?: string }
type Handler = (r: RouteRequest) => Promise<RouteResponse> | RouteResponse

const MAX_BODY = 64 * 1024

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
}

const bearerToken = (req: IncomingMessage) => /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? null
const initData = (req: IncomingMessage) => /^tma (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? ''
// For the routes that the Mini App and the glasses app both call, each with its own kind of credentials.
const credentials = (req: IncomingMessage) => ({ token: bearerToken(req), initData: initData(req) })
const ok = (json: unknown = { ok: true }): RouteResponse => ({ status: 200, json })
const field = (body: unknown, key: string) =>
  body && typeof body === 'object' ? (body as Record<string, unknown>)[key] : undefined

const page = (title: string, text: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>GlanceReply</title></head><body style="font-family:system-ui,sans-serif;padding:24px;max-width:480px;margin:auto"><h1>${title}</h1><p>${text}</p></body></html>`

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_BODY) throw new HttpError(413, 'bad_request')
    chunks.push(chunk)
  }
  if (!size) return {}
  try {
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
  } catch {
    throw new HttpError(400, 'bad_request')
  }
}

function sameSecret(given: string | string[] | undefined, expected: string) {
  return (
    typeof given === 'string' &&
    given.length === expected.length &&
    timingSafeEqual(Buffer.from(given), Buffer.from(expected))
  )
}

function decodePath(path: string): string | null {
  try {
    return decodeURIComponent(path)
  } catch {
    return null
  }
}

export function createHttp(svc: Service, options: HttpOptions) {
  const root = options.miniappDir ? resolve(options.miniappDir) : null

  async function staticFile(path: string): Promise<{ type: string; data: Buffer } | null> {
    const relative = decodePath(path.replace(/^\/app\/?/, ''))
    if (!root || relative === null) return null
    const file = resolve(root, relative || 'index.html')
    if (file !== root && !file.startsWith(root + sep)) return null
    const type = CONTENT_TYPES[extname(file)]
    const data = await readFile(type ? file : resolve(root, 'index.html')).catch(() => null)
    return data ? { type: type ?? 'text/html; charset=utf-8', data } : null
  }

  const routes: [string, RegExp, Handler][] = [
    ['GET', /^\/health$/, () => ok()],
    ['POST', /^\/pair\/start$/, () => ok(svc.pairStart())],
    ['GET', /^\/state$/, async ({ req }) => ok(await svc.state(bearerToken(req)))],
    ['POST', /^\/previews$/, async ({ req, body }) => ok(await svc.preview(bearerToken(req), await body()))],
    [
      'POST',
      /^\/previews\/batch$/,
      async ({ req, body }) => ok(await svc.previewBatch(bearerToken(req), await body())),
    ],
    ['POST', /^\/previews\/send$/, async ({ req, body }) => ok(await svc.sendBatch(bearerToken(req), await body()))],
    [
      'POST',
      /^\/previews\/([\w-]{1,40})\/send$/,
      async ({ req, params, body }) =>
        ok(await svc.send(bearerToken(req), params[0] ?? '', field(await body(), 'key'))),
    ],
    [
      'POST',
      /^\/messages\/(\d{1,15})\/skip$/,
      async ({ req, params }) => {
        await svc.skip(bearerToken(req), Number(params[0]))
        return ok()
      },
    ],
    [
      'POST',
      /^\/busy$/,
      async ({ req, body }) => {
        const json = await body()
        await svc.setBusy(
          bearerToken(req),
          field(json, 'minutes'),
          field(json, 'focus') ?? false,
          field(json, 'taskId') ?? null,
        )
        return ok()
      },
    ],
    [
      'DELETE',
      /^\/busy$/,
      async ({ req }) => {
        await svc.clearBusy(bearerToken(req))
        return ok()
      },
    ],
    [
      'POST',
      /^\/tasks$/,
      async ({ req, body }) => {
        const json = await body()
        return ok(
          svc.addTask(credentials(req), field(json, 'title'), field(json, 'day') ?? null, field(json, 'note') ?? ''),
        )
      },
    ],
    [
      'DELETE',
      /^\/tasks\/(\d{1,15})$/,
      ({ req, params }) => {
        svc.completeTask(credentials(req), Number(params[0]))
        return ok()
      },
    ],
    [
      'DELETE',
      /^\/followups\/(\d{1,15})$/,
      ({ req, params }) => {
        svc.dismissFollowUp(bearerToken(req), Number(params[0]))
        return ok()
      },
    ],
    [
      'DELETE',
      /^\/notices\/([\w-]{1,40})$/,
      ({ req, params }) => {
        svc.ack(bearerToken(req), params[0] ?? '')
        return ok()
      },
    ],
    [
      'POST',
      /^\/pair\/confirm$/,
      async ({ req, body }) => {
        const json = await body()
        svc.pairConfirm(initData(req), field(json, 'code'), field(json, 'timeZone'))
        return ok()
      },
    ],
    ['GET', /^\/me$/, async ({ req }) => ok(await svc.me(initData(req)))],
    [
      'POST',
      /^\/practice$/,
      ({ req }) => {
        svc.practice(initData(req))
        return ok()
      },
    ],
    [
      'POST',
      /^\/urgent\/([\w-]{1,40})\/refund$/,
      async ({ req, params }) => {
        await svc.refund(bearerToken(req), params[0] ?? '')
        return ok()
      },
    ],
    ['PATCH', /^\/settings$/, async ({ req, body }) => ok(svc.updateSettings(credentials(req), await body()))],
    ['POST', /^\/google\/connect$/, ({ req }) => ok(svc.googleConnect(initData(req)))],
    [
      'GET',
      /^\/google\/callback$/,
      async ({ url }) => {
        const code = url.searchParams.get('code') ?? ''
        const state = url.searchParams.get('state') ?? ''
        return (await svc.googleCallback(code, state))
          ? { status: 200, html: page('Calendar connected', 'You can close this page and return to Telegram.') }
          : { status: 400, html: page('Calendar not connected', 'Open the GlanceReply Mini App and try again.') }
      },
    ],
    [
      'DELETE',
      /^\/integrations\/calendar$/,
      async ({ req }) => {
        await svc.disconnectCalendar(initData(req))
        return ok()
      },
    ],
    [
      'DELETE',
      /^\/integrations\/telegram$/,
      ({ req }) => {
        svc.disconnectTelegram(initData(req))
        return ok()
      },
    ],
    [
      'DELETE',
      /^\/account$/,
      async ({ req }) => {
        await svc.deleteAccount(initData(req))
        return ok()
      },
    ],
    [
      'POST',
      /^\/telegram\/webhook$/,
      async ({ req, body }) => {
        if (!sameSecret(req.headers['x-telegram-bot-api-secret-token'], options.webhookSecret))
          throw new HttpError(401, 'unauthorized')
        const update = readUpdate(await body())
        if (update) await svc.handleUpdate(update)
        return ok()
      },
    ],
  ]

  function respond(res: ServerResponse, out: RouteResponse) {
    if (out.html !== undefined) {
      res.writeHead(out.status, { 'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff' })
      res.end(out.html)
      return
    }
    res.writeHead(out.status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify(out.json ?? {}))
  }

  const server = createServer({ requestTimeout: 30_000, headersTimeout: 15_000 }, async (req, res) => {
    res.setHeader('access-control-allow-origin', options.corsOrigin)
    res.setHeader('access-control-allow-headers', 'authorization, content-type')
    res.setHeader('access-control-allow-methods', 'GET, POST, PATCH, DELETE, OPTIONS')
    res.setHeader('access-control-max-age', '86400')
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end()
      return
    }
    // A path such as "//%2e%2e" parses as a host name and makes new URL() throw,
    // which crashed the whole process. Scanners send such paths, so reject them here.
    const url = URL.parse(req.url ?? '/', 'http://localhost')
    if (!url) {
      respond(res, { status: 400, json: { error: 'bad_request' } satisfies ErrorBody })
      return
    }
    try {
      for (const [method, pattern, handler] of routes) {
        const match = req.method === method ? pattern.exec(url.pathname) : null
        if (!match) continue
        let parsed: Promise<unknown> | null = null
        respond(res, await handler({ req, url, params: match.slice(1), body: () => (parsed ??= readBody(req)) }))
        return
      }
      if (req.method === 'GET' && /^\/app(\/|$)/.test(url.pathname)) {
        const file = await staticFile(url.pathname)
        if (file) {
          res.writeHead(200, { 'content-type': file.type, 'x-content-type-options': 'nosniff' })
          res.end(file.data)
          return
        }
      }
      respond(res, { status: 404, json: { error: 'not_found' } satisfies ErrorBody })
    } catch (e) {
      if (e instanceof HttpError) {
        respond(res, { status: e.status, json: { error: e.code } satisfies ErrorBody })
        return
      }
      options.log('http_error', { path: url.pathname, error: describeError(e) })
      respond(res, { status: 500, json: { error: 'internal' } satisfies ErrorBody })
    }
  })
  server.keepAliveTimeout = 5_000
  return server
}
