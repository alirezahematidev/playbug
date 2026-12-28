import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto'

/** Short, unguessable, and safe in a URL. */
export const newId = (bytes = 9): string => randomBytes(bytes).toString('base64url')

/** An upload key. The prefix says what it is wherever it turns up. */
export const newIngestKey = (): string => `playbug_ingest_${randomBytes(24).toString('base64url')}`

const same = (a: Buffer, b: Buffer): boolean => a.length === b.length && timingSafeEqual(a, b)

/** One key per purpose out of one secret, so a signature can never double as a cipher key. */
const subkey = (secret: string, purpose: string): Buffer =>
  Buffer.from(hkdfSync('sha256', secret, 'playbug', purpose, 32))

/** AES-256-GCM. `context` is authenticated: a sealed value copied onto another row does not open. */
export function seal(secret: string, context: string, value: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', subkey(secret, 'secrets'), iv)
  cipher.setAAD(Buffer.from(context))
  const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return ['v1', iv, cipher.getAuthTag(), body]
    .map(part => (typeof part === 'string' ? part : part.toString('base64url')))
    .join('.')
}

/** Throws when the key is not the one it was sealed with, or the value was tampered with. */
export function unseal(secret: string, context: string, sealed: string): string {
  const [version, iv, tag, body] = sealed.split('.')
  if (version !== 'v1' || !iv || !tag || body === undefined) throw new Error('Not a sealed value')
  const cipher = createDecipheriv('aes-256-gcm', subkey(secret, 'secrets'), Buffer.from(iv, 'base64url'))
  cipher.setAAD(Buffer.from(context))
  cipher.setAuthTag(Buffer.from(tag, 'base64url'))
  return Buffer.concat([cipher.update(Buffer.from(body, 'base64url')), cipher.final()]).toString('utf8')
}

export interface ReplayGrant {
  capsuleId: string
  linkId: string
  expiresAt: number
}

const mac = (secret: string, claim: string): Buffer =>
  createHmac('sha256', subkey(secret, 'replay')).update(claim).digest()

/** A link that opens one recording, read-only, until it expires. */
export function signReplay(secret: string, { capsuleId, linkId, expiresAt }: ReplayGrant): string {
  const claim = `${capsuleId}.${linkId}.${Math.floor(expiresAt / 1000).toString(36)}`
  return `${claim}.${mac(secret, claim).toString('base64url')}`
}

/** Null for anything not signed here or past its date. Whether it was revoked is the caller's to ask. */
export function readReplay(secret: string, token: string, now = Date.now()): ReplayGrant | null {
  const at = token.lastIndexOf('.')
  if (at < 0) return null
  const claim = token.slice(0, at)
  if (!same(mac(secret, claim), Buffer.from(token.slice(at + 1), 'base64url'))) return null
  const [capsuleId = '', linkId = '', seconds = ''] = claim.split('.')
  const expiresAt = Number.parseInt(seconds, 36) * 1000
  return expiresAt > now ? { capsuleId, linkId, expiresAt } : null
}
