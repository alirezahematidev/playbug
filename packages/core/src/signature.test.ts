import { describe, expect, it } from 'vitest'
import type { Exchange, LogEntry } from './capsule.js'
import { failureSignature, normaliseError, normalisePath } from './signature.js'

const exchange = (patch: Partial<Exchange>): Exchange => ({
  id: '1',
  t: 0,
  method: 'GET',
  url: 'https://app.test/api/things',
  status: 200,
  reqHeaders: {},
  resHeaders: {},
  duration: 10,
  initiator: 'fetch',
  ...patch,
})

const log = (patch: Partial<LogEntry>): LogEntry => ({ t: 0, level: 'error', text: 'boom', ...patch })

describe('normalisePath', () => {
  it('drops the origin and the query, which never match between sessions', () => {
    expect(normalisePath('https://app.test/api/orders?page=2&t=99')).toBe('/api/orders')
  })

  it('collapses ids so two reports of one bug land together', () => {
    expect(normalisePath('/api/orders/8123/items')).toBe('/api/orders/:id/items')
    expect(normalisePath('/api/orders/9002/items')).toBe('/api/orders/:id/items')
    expect(normalisePath('/u/3fa85f64-5717-4562-b3fc-2c963f66afa6')).toBe('/u/:id')
  })

  it('leaves words alone, however long', () => {
    expect(normalisePath('/api/subscriptions/cancel')).toBe('/api/subscriptions/cancel')
  })
})

describe('normaliseError', () => {
  it('keeps the sentence and drops what varies', () => {
    expect(normaliseError('Failed to load https://app.test/x?id=99 after 3 retries')).toBe(
      'Failed to load <url> after <n> retries',
    )
  })

  it('uses the first line, not the stack under it', () => {
    expect(normaliseError('TypeError: x is undefined\n    at foo (bundle.js:1:2)')).toBe('TypeError: x is undefined')
  })
})

describe('failureSignature', () => {
  it('is null when nothing failed — a quiet session is not a cluster', () => {
    expect(failureSignature({ exchanges: [exchange({})], logs: [log({ level: 'info' })] })).toBeNull()
  })

  it('groups two sessions that hit the same endpoint the same way', () => {
    const first = failureSignature({
      exchanges: [exchange({ url: 'https://app.test/api/orders/1/pay', status: 500 })],
      logs: [log({ text: 'Payment failed for order 1' })],
    })
    const second = failureSignature({
      exchanges: [exchange({ url: 'https://app.test/api/orders/77/pay', status: 500 })],
      logs: [log({ text: 'Payment failed for order 77' })],
    })
    expect(first).toBe(second)
    expect(first).toBe('GET /api/orders/:id/pay → 500 | Payment failed for order <n>')
  })

  it('separates a different status on the same endpoint', () => {
    const server = failureSignature({ exchanges: [exchange({ status: 500 })], logs: [] })
    const notFound = failureSignature({ exchanges: [exchange({ status: 404 })], logs: [] })
    expect(server).not.toBe(notFound)
  })

  it('says "failed" for a network-level death rather than a status of 0', () => {
    expect(failureSignature({ exchanges: [exchange({ status: 0, failed: true })], logs: [] })).toBe(
      'GET /api/things → failed',
    )
  })

  it('clusters on the console error alone when no request failed', () => {
    expect(failureSignature({ exchanges: [exchange({})], logs: [log({ text: 'Cannot read x of undefined' })] })).toBe(
      'Cannot read x of undefined',
    )
  })
})

describe('what QA pointed at', () => {
  const exchange = (id: string, url: string, status: number) => ({
    id,
    t: 0,
    method: 'GET',
    url,
    status,
    reqHeaders: {},
    resHeaders: {},
    duration: 1,
    initiator: 'fetch' as const,
  })
  const exchanges = [exchange('a', 'https://x.test/ads', 404), exchange('b', 'https://x.test/checkout', 500)]
  const logs = [{ t: 0, level: 'error' as const, text: 'Unrelated widget failed' }]

  it('decides the group, and nothing around it does', () => {
    const culprit = { kind: 'request' as const, ref: 'b', label: '' }
    expect(failureSignature({ exchanges, logs, culprit })).toBe('GET /checkout → 500')
    expect(failureSignature({ exchanges, logs: [], culprit })).toBe('GET /checkout → 500')
  })

  it('falls back to the first failure when what it names is not in the recording', () => {
    const culprit = { kind: 'request' as const, ref: 'gone', label: '' }
    expect(failureSignature({ exchanges, logs, culprit })).toContain('/ads')
  })
})
