import type { Failure } from './bridge.js'

/**
 * What went wrong, for somebody who tests and does not read status codes.
 *
 * The panel says this first and the request itself after it, smaller: a tester has to
 * recognise the thing that broke, and a developer they show it to still gets the address.
 */
const DOING: Record<string, string> = {
  GET: 'Loading',
  HEAD: 'Loading',
  POST: 'Sending',
  PUT: 'Saving',
  PATCH: 'Saving',
  DELETE: 'Removing',
}

/** Parts of an address that say how it is served and not what it is about. */
const PLUMBING = /^(api|apis|rest|graphql|gql|rpc|trpc|v\d+|public|internal|index|data)$/i

/** `/api/cart-items/8123` is about cart items. */
export function thingIn(address: string): string | null {
  const path = address.replace(/^[a-z]+:\/\/[^/]*/i, '').replace(/[?#].*$/s, '')
  const word = path
    .split('/')
    .map(part => part.replace(/\.[a-z]{2,5}$/i, ''))
    .filter(part => /^[a-z][a-z_.-]+$/i.test(part) && !PLUMBING.test(part))
    .at(-1)
  return word
    ? word
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/[-_.]+/g, ' ')
        .trim()
        .toLowerCase()
    : null
}

export function sayOutcome({ kind, status }: Pick<Failure, 'kind' | 'status'>): string {
  if (kind === 'console') return 'page error'
  if (!status) return 'no answer'
  if (status === 401) return 'not signed in'
  if (status === 403) return 'not allowed'
  if (status === 404 || status === 410) return 'not found'
  if (status === 408 || status === 504) return 'took too long'
  if (status === 429) return 'too many tries'
  if (status === 502 || status === 503) return 'server is down'
  return status >= 500 ? 'server error' : 'refused'
}

/** What the app was doing when it failed: "Loading products". A page error has only its own words. */
export function sayFailed({ kind, method, label }: Pick<Failure, 'kind' | 'method' | 'label'>): string {
  if (kind === 'console') return label
  const doing = DOING[(method ?? 'GET').toUpperCase()] ?? 'Asking for'
  return `${doing} ${thingIn(label) ?? (doing === 'Loading' ? 'something from the server' : 'something to the server')}`
}
