import { bodySize, broke, type Exchange, endpointOf, isAsset } from '@playbug/core'

/**
 * What somebody types over the request list.
 *
 * Plain words match the address and also the bodies, because "where did this price come
 * from" is asked with the price. `name:value` narrows by one thing, the way every tool a
 * developer already uses does it, and a leading minus leaves things out.
 */
export interface Term {
  field: 'text' | 'status' | 'method' | 'host' | 'type' | 'is'
  value: string
  not: boolean
}

const FIELDS = new Set(['status', 'method', 'host', 'type', 'is'])

export function parseQuery(text: string): Term[] {
  const terms: Term[] = []
  for (const [, minus, field, quoted, word] of text.matchAll(/(-?)(?:([a-z]+):)?(?:"([^"]*)"|(\S+))/gi)) {
    const value = quoted ?? word ?? ''
    if (!value) continue
    const known = field && FIELDS.has(field.toLowerCase())
    terms.push({
      field: known ? (field.toLowerCase() as Term['field']) : 'text',
      // `http://…` has a colon in it too, and is only text.
      value: (known || !field ? value : `${field}:${value}`).toLowerCase(),
      not: Boolean(minus),
    })
  }
  return terms
}

/** Percent-encoded words are words nobody typed that way. */
export const readable = (url: string): string => {
  try {
    return decodeURI(url)
  } catch {
    return url
  }
}

export const hostOf = (url: string): string => {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

const header = (headers: Record<string, string>, name: string): string =>
  Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1] ?? ''

/** `application/problem+json; charset=utf-8` is JSON to everybody but a parser. */
export function kindOf(exchange: Exchange): string {
  const type = header(exchange.resHeaders, 'content-type').toLowerCase()
  if (type.includes('json')) return 'json'
  if (type.includes('html')) return 'html'
  if (type.includes('javascript')) return 'js'
  if (type.includes('css')) return 'css'
  if (type.startsWith('image/')) return 'image'
  if (type.includes('font')) return 'font'
  return type.split(/[;/]/)[1]?.trim() || (exchange.resBody && /^\s*[[{]/.test(exchange.resBody) ? 'json' : '')
}

function matches(exchange: Exchange, { field, value }: Term, slowFrom: number): boolean {
  switch (field) {
    case 'method':
      return exchange.method.toLowerCase() === value
    case 'host':
      return hostOf(exchange.url).includes(value)
    case 'type':
      return kindOf(exchange) === value
    case 'status':
      return value === 'failed'
        ? broke(exchange)
        : !exchange.failed && String(exchange.status).startsWith(value.replace(/x+$/, ''))
    case 'is':
      if (value === 'failed') return broke(exchange)
      if (value === 'slow') return exchange.duration >= slowFrom
      if (value === 'asset') return isAsset(exchange)
      if (value === 'large') return bodySize(exchange.resBody) >= 500_000
      return false
    default:
      return whereFound(exchange, value) !== null
  }
}

export type Found = 'address' | 'response' | 'request' | 'status'

/** Where a word is. The address first: it is the part already on screen. */
export function whereFound(exchange: Exchange, needle: string): Found | null {
  if (`${exchange.method} ${readable(exchange.url)}`.toLowerCase().includes(needle)) return 'address'
  if (String(exchange.failed ? 'failed' : exchange.status) === needle) return 'status'
  if (exchange.resBody?.toLowerCase().includes(needle)) return 'response'
  return exchange.reqBody?.toLowerCase().includes(needle) ? 'request' : null
}

export function filterExchanges(exchanges: Exchange[], terms: Term[], slowFrom = 1000): Exchange[] {
  if (!terms.length) return exchanges
  return exchanges.filter(exchange => terms.every(term => matches(exchange, term, slowFrom) !== term.not))
}

/** The line a word was found on, for a match the address does not show. */
export function excerpt(body: string, needle: string, around = 28): { before: string; hit: string; after: string } {
  const at = body.toLowerCase().indexOf(needle)
  const flat = (text: string) => text.replace(/\s+/g, ' ')
  return {
    before: `${at > around ? '…' : ''}${flat(body.slice(Math.max(0, at - around), at))}`,
    hit: body.slice(at, at + needle.length),
    after: `${flat(body.slice(at + needle.length, at + needle.length + around))}${body.length > at + needle.length + around ? '…' : ''}`,
  }
}

export type SortKey = 'time' | 'duration' | 'size' | 'status' | 'path'

export function sortExchanges(exchanges: Exchange[], key: SortKey, descending: boolean): Exchange[] {
  const value: Record<SortKey, (exchange: Exchange) => number | string> = {
    time: exchange => exchange.t,
    duration: exchange => exchange.duration,
    size: exchange => bodySize(exchange.resBody),
    // Nothing coming back is worse than any status that did.
    status: exchange => (exchange.failed ? 1000 : exchange.status),
    path: exchange => endpointOf(exchange).replace(/^\S+ /, ''),
  }
  const read = value[key]
  // Read once each: a size is counted by encoding the whole body.
  return exchanges
    .map(exchange => ({ exchange, by: read(exchange) }))
    .sort((a, b) => {
      const order =
        typeof a.by === 'string' ? a.by.localeCompare(String(b.by)) : a.by - Number(b.by) || a.exchange.t - b.exchange.t
      return descending ? -order : order
    })
    .map(entry => entry.exchange)
}
