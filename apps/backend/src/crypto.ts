import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto'

export const newToken = () => randomBytes(32).toString('base64url')
export const newId = () => randomBytes(12).toString('base64url')
export const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0')
export const hash = (s: string) => createHash('sha256').update(s).digest('base64url')

export function seal(key: Buffer, plain: string): string {
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', key, iv)
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()])
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64')
}

export function unseal(key: Buffer, sealed: string): string {
  const b = Buffer.from(sealed, 'base64')
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12))
  d.setAuthTag(b.subarray(12, 28))
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8')
}

const safeEqual = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))

export function signInitData(fields: Record<string, string>, botToken: string): string {
  const p = new URLSearchParams(fields)
  p.set('hash', initDataHash(p, botToken))
  return p.toString()
}

function initDataHash(p: URLSearchParams, botToken: string): string {
  const check = [...p.entries()]
    .filter(([k]) => k !== 'hash')
    .map(([k, v]) => `${k}=${v}`)
    .sort()
    .join('\n')
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest()
  return createHmac('sha256', secret).update(check).digest('hex')
}

export function verifyInitData(raw: string, botToken: string, now: number, maxAgeMs = 86_400_000): number | null {
  const p = new URLSearchParams(raw)
  const h = p.get('hash')
  if (!h || !safeEqual(initDataHash(p, botToken), h)) return null
  const auth = Number(p.get('auth_date')) * 1000
  if (!Number.isFinite(auth) || auth <= 0 || now - auth > maxAgeMs) return null
  try {
    const user = JSON.parse(p.get('user') ?? '')
    return Number.isSafeInteger(user?.id) ? user.id : null
  } catch {
    return null
  }
}
