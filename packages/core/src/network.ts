import { isAsset } from './assets.js'
import type { Exchange } from './capsule.js'
import { parseJson } from './json.js'
import { normalisePath } from './signature.js'

/**
 * `c_1180`, `cus_Nf12a`, `ORD-20431`. Apart from `normalisePath`, because that one is written
 * into every stored signature, and an id it starts to see would split a bug from its history.
 */
const PREFIXED_ID = /^(?:[a-z]{1,12}_(?=[a-z]*\d)[a-z0-9]+|[a-z]{1,12}-\d{3,}|[0-9a-hjkmnp-tv-z]{26})$/i

/** One route of an API, whichever id was in it: `GET /orders/:id`. */
export const endpointOf = (exchange: Pick<Exchange, 'method' | 'url'>): string =>
  `${exchange.method.toUpperCase()} ${normalisePath(exchange.url)
    .split('/')
    .map(part => (PREFIXED_ID.test(part) ? ':id' : part))
    .join('/')}`

export const broke = (exchange: Pick<Exchange, 'failed' | 'status'>): boolean =>
  Boolean(exchange.failed) || exchange.status >= 400

const header = (headers: Record<string, string>, name: string): string =>
  Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1] ?? ''

/** The body's own size, not the characters in it. */
export const bodySize = (body: string | undefined): number => (body ? new TextEncoder().encode(body).length : 0)

/** `undefined` in an address or a body: the page built a request from something it did not have. */
const EMPTY_VALUE = /(?:^|[/=,:"])(undefined|NaN|\[object Object\])(?=$|[/&?#,"])/

/** `Map.groupBy`, which browsers still in use do not have. */
export function groupBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const name = key(item)
    const group = groups.get(name)
    if (group) group.push(item)
    else groups.set(name, [item])
  }
  return groups
}

/** What a request says it was built from, when that was nothing. */
export function emptyValueIn(exchange: Exchange): { where: 'address' | 'body'; value: string } | null {
  let url = exchange.url
  try {
    const { pathname, search } = new URL(exchange.url)
    url = decodeURIComponent(pathname + search)
  } catch {
    // Read as recorded.
  }
  const address = EMPTY_VALUE.exec(url)?.[1] ?? /[/=](null)(?=$|[/&])/.exec(url)?.[1]
  if (address) return { where: 'address', value: address }
  const body = EMPTY_VALUE.exec(exchange.reqBody ?? '')?.[1]
  return body ? { where: 'body', value: body } : null
}

/** An answer that is a web page where the app asked for data: a proxy or a login wall spoke instead. */
export function htmlInsteadOfData(exchange: Exchange): boolean {
  if (exchange.failed || !exchange.resBody || isAsset(exchange)) return false
  const wantsHtml = /text\/html/.test(header(exchange.reqHeaders, 'accept'))
  return !wantsHtml && /^\s*<(!doctype|html)/i.test(exchange.resBody)
}

export interface Finding {
  kind: 'repeated' | 'one-by-one' | 'slow' | 'large' | 'html' | 'empty-value'
  /** One sentence, for somebody who has not looked yet. */
  text: string
  /** The requests it is about, in order. */
  ids: string[]
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}
const seconds = (ms: number): string => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`)

/**
 * What is odd about a session's traffic that nobody asked about. Each is something a
 * developer would have to notice by reading every row, and each names the rows.
 */
export function findingsIn(exchanges: Exchange[]): Finding[] {
  const calls = exchanges.filter(exchange => !isAsset(exchange)).sort((a, b) => a.t - b.t)
  const findings: Finding[] = []

  for (const exchange of calls) {
    const empty = emptyValueIn(exchange)
    if (empty) {
      findings.push({
        kind: 'empty-value',
        text: `${endpointOf(exchange)} was sent with “${empty.value}” in its ${empty.where}`,
        ids: [exchange.id],
      })
    }
    if (htmlInsteadOfData(exchange)) {
      findings.push({
        kind: 'html',
        text: `${endpointOf(exchange)} answered with a web page instead of data`,
        ids: [exchange.id],
      })
    }
  }

  const same = groupBy(calls, call => `${call.method} ${call.url} ${call.reqBody ?? ''}`)
  for (const group of same.values()) {
    // A poll is the same request too, on purpose. These came on top of one another.
    const burst = group.filter((call, i) => {
      const [before, after] = [group[i - 1], group[i + 1]]
      return (before && call.t - before.t < 1000) || (after && after.t - call.t < 1000)
    })
    if (burst.length >= 3 || (burst.length === 2 && burst[0]?.method !== 'GET')) {
      findings.push({
        kind: 'repeated',
        text: `${endpointOf(burst[0] as Exchange)} was sent ${burst.length} times, exactly the same each time`,
        ids: burst.map(call => call.id),
      })
    }
  }

  const routes = groupBy(calls, endpointOf)
  for (const [route, group] of routes) {
    const different = new Set(group.map(call => call.url)).size
    const first = group[0] as Exchange
    const last = group.at(-1) as Exchange
    if (route.includes(':id') && different >= 5 && last.t - first.t < 3000) {
      findings.push({
        kind: 'one-by-one',
        text: `${route} was asked for ${different} items one at a time`,
        ids: group.map(call => call.id),
      })
    }
  }

  const usual = median(calls.filter(call => !call.failed).map(call => call.duration))
  const slow = calls.filter(call => call.duration >= 1000 && call.duration > usual * 3)
  if (slow.length) {
    const worst = slow.reduce((a, b) => (b.duration > a.duration ? b : a))
    findings.push({
      kind: 'slow',
      text: `${endpointOf(worst)} took ${seconds(worst.duration)}, where most calls took ${seconds(usual)}`,
      ids: slow.map(call => call.id),
    })
  }
  const large = calls.filter(call => bodySize(call.resBody) >= 500_000)
  if (large.length) {
    findings.push({
      kind: 'large',
      text:
        large.length === 1
          ? `${endpointOf(large[0] as Exchange)} answered with more than half a megabyte`
          : `${large.length} answers were more than half a megabyte each`,
      ids: large.map(call => call.id),
    })
  }
  return findings
}

/** Every answer this endpoint gave that can be read, for a type that covers all of them. */
export const answersFrom = (exchanges: Exchange[], endpoint: string) =>
  exchanges
    .filter(exchange => endpointOf(exchange) === endpoint && !broke(exchange))
    .map(exchange => parseJson(exchange.resBody))
    .filter(value => value !== undefined)
