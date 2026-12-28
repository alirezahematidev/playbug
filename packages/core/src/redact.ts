/**
 * Credential stripping. Runs in the browser, before a capsule is ever uploaded.
 *
 * Deliberately over-broad: redacting a harmless field costs nothing, letting a
 * token or PAN cross machines costs a lot.
 */

export const SECRET_HEADERS = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
  'x-csrf-token',
  'x-xsrf-token',
])

export const SECRET_KEY_PATTERN =
  /^(password|passwd|pwd|pin|otp|mfa|token|access_?token|refresh_?token|id_?token|secret|client_?secret|private_?key|api_?key|apikey|authorization|auth|bearer|session|cookie|card|card_?number|credit_?card|pan|cvv2?|cvc|iban|sort_?code|account_?number|ssn|tax_?id)$/i

export interface RedactionOptions {
  /** Extra key names to strip, from user settings. */
  extraKeys?: string[]
  /** Header names to strip in addition to the defaults. */
  extraHeaders?: string[]
}

const REDACTED = '«redacted»'

function keyMatcher(extra: string[] = []): (key: string) => boolean {
  const extras = new Set(extra.map(k => k.toLowerCase().trim()).filter(Boolean))
  return key => SECRET_KEY_PATTERN.test(key) || extras.has(key.toLowerCase())
}

export function redactHeaders(
  headers: Record<string, string>,
  hit: Set<string>,
  options: RedactionOptions = {},
): Record<string, string> {
  const extra = new Set((options.extraHeaders ?? []).map(h => h.toLowerCase().trim()))
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.toLowerCase()
    if (SECRET_HEADERS.has(lower) || extra.has(lower)) {
      out[k] = REDACTED
      hit.add(lower)
    } else {
      out[k] = v
    }
  }
  return out
}

export function redactBody(
  body: string | undefined,
  hit: Set<string>,
  options: RedactionOptions = {},
): string | undefined {
  if (!body) return body
  const isSecret = keyMatcher(options.extraKeys)
  try {
    const parsed: unknown = JSON.parse(body)
    const walk = (node: unknown): unknown => {
      if (Array.isArray(node)) return node.map(walk)
      if (node && typeof node === 'object') {
        const out: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(node)) {
          if (isSecret(k)) {
            out[k] = REDACTED
            hit.add(k)
          } else {
            out[k] = walk(v)
          }
        }
        return out
      }
      return node
    }
    return JSON.stringify(walk(parsed))
  } catch {
    // Not JSON — cover form-encoded and query-string shaped bodies.
    return body.replace(/([^=&\s]+)=([^&\s]*)/g, (match, key: string) => {
      if (!isSecret(key)) return match
      hit.add(key)
      return `${key}=${REDACTED}`
    })
  }
}

/** Secrets hide in query strings too — `?token=…` must not survive either. */
export function redactUrl(url: string, hit: Set<string>, options: RedactionOptions = {}): string {
  const isSecret = keyMatcher(options.extraKeys)
  try {
    const parsed = new URL(url)
    let touched = false
    // A copy, because `set` below drops a repeated key's other entries. Walking the
    // live iterator while it does skips whatever came next, and that can be a secret.
    // oxlint-disable-next-line unicorn/no-useless-spread -- the copy is what makes this safe.
    for (const key of [...parsed.searchParams.keys()]) {
      if (!isSecret(key)) continue
      parsed.searchParams.set(key, REDACTED)
      hit.add(key)
      touched = true
    }
    return touched ? parsed.toString() : url
  } catch {
    return url
  }
}

/** `GET /api/users?page=1` — the key both recording and replay match on. */
export function requestKey(method: string, url: string, base = 'http://localhost'): string {
  let path = url
  try {
    const parsed = new URL(url, base)
    path = parsed.pathname + parsed.search
  } catch {
    /* keep the raw string */
  }
  return `${method.toUpperCase()} ${path}`
}

/**
 * Two POSTs to the same path are the same request under `requestKey`, which is
 * how a GraphQL endpoint replays every operation as whichever one ran first.
 * The body separates them.
 *
 * Not a checksum and not a security boundary — djb2 over the body, base36. It
 * only has to tell two payloads apart, and it has to agree across machines, so
 * it runs on the *redacted* body: that is the only version both the recording
 * and the replay can compute the same way.
 */
export function bodyHash(body: string): string {
  let hash = 5381
  for (let i = 0; i < body.length; i++) hash = ((hash << 5) + hash + body.charCodeAt(i)) | 0
  return (hash >>> 0).toString(36)
}

/** `requestKey`, narrowed by the request body when there is one. */
export function replayKey(method: string, url: string, body: string | undefined, base?: string): string {
  const key = requestKey(method, url, base)
  return body ? `${key} #${bodyHash(body)}` : key
}

/** A selector a human can read in a bug report, not a brittle CSS path. */
export function describeElement(el: Element | null): string {
  if (!el?.tagName) return '(unknown)'
  const testid = el.getAttribute?.('data-testid') ?? el.getAttribute?.('data-test') ?? el.getAttribute?.('data-cy')
  if (testid) return `[${testid}]`
  if (el.id) return `#${el.id}`
  const label = (el.getAttribute?.('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40)
  const tag = el.tagName.toLowerCase()
  return label ? `${tag} "${label}"` : tag
}
