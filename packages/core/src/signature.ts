import type { Capsule } from './capsule.js'

/**
 * What makes two sessions the same bug.
 *
 * QA files the same failure three times and a developer fixes it once; the
 * signature is what lets the inbox say so. It is deliberately coarse — the point
 * is to group, not to identify — and deliberately built from what is already in
 * every capsule: the first request that failed, and the first error logged.
 */

/** Segments that are plainly an identity, so /orders/8123 and /orders/9002 group. */
const IDENTITY = /^(\d+|[0-9a-f]{8,}|[0-9a-f]{8}-[0-9a-f-]{20,})$/i

/** Path only, with ids collapsed. Query strings differ per session and never help. */
export function normalisePath(url: string): string {
  let path = url
  try {
    path = new URL(url, 'http://x').pathname
  } catch {
    path = url.split('?')[0] ?? url
  }
  return (
    path
      .split('/')
      .map(segment => (IDENTITY.test(segment) ? ':id' : segment))
      .join('/') || '/'
  )
}

/**
 * The stable half of an error message. Addresses, ids and quoted values differ
 * between two reports of one bug; the sentence around them does not.
 */
export function normaliseError(text: string): string {
  return (text.split('\n')[0] ?? '')
    .replace(/https?:\/\/\S+/g, '<url>')
    .replace(/\b[0-9a-f]{8,}\b/gi, '<id>')
    .replace(/\d+/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
}

/**
 * `null` when there is nothing to group on. A session that recorded no failure
 * and logged no error is not "the same as" every other quiet session — it is
 * simply not a cluster, and pretending otherwise would put every clean recording
 * in one enormous bucket.
 */
export function failureSignature(
  capsule: Pick<Capsule, 'exchanges' | 'logs'> & { culprit?: Capsule['culprit'] },
): string | null {
  // What QA pointed at beats what happened to fail first, which is often an
  // analytics call. It stands alone: the first unrelated error beside it would put
  // two reports of one bug in two groups.
  const { culprit } = capsule
  const chosenRequest = culprit?.kind === 'request' ? capsule.exchanges.find(e => e.id === culprit.ref) : undefined
  const chosenLog = culprit?.kind === 'console' ? capsule.logs[Number(culprit.ref)] : undefined
  const chosen = chosenRequest || chosenLog
  const failed = chosen ? chosenRequest : capsule.exchanges.find(exchange => exchange.failed || exchange.status >= 400)
  const error = chosen ? chosenLog : capsule.logs.find(entry => entry.level === 'error')
  if (!failed && !error) return null

  const parts: string[] = []
  if (failed) {
    parts.push(
      `${failed.method.toUpperCase()} ${normalisePath(failed.url)} → ${failed.failed ? 'failed' : failed.status}`,
    )
  }
  if (error) parts.push(normaliseError(error.text))
  return parts.join(' | ')
}
