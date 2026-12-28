import type { Exchange } from '@playbug/core'
import { describe, expect, it } from 'vitest'
import { consoleFailure, newestFirst, observedFailure, requestFailure } from './failures.js'

const exchange = (over: Partial<Exchange>): Exchange => ({
  id: 'e1',
  t: 100,
  method: 'POST',
  url: 'https://shop.test/api/orders/confirm?step=2',
  status: 500,
  statusText: '',
  reqHeaders: {},
  resHeaders: {},
  duration: 12,
  failed: false,
  initiator: 'fetch',
  ...over,
})

describe('failures', () => {
  it('names a failed request by its path, and one nothing answered as status 0', () => {
    expect(requestFailure(exchange({}))).toMatchObject({
      kind: 'request',
      ref: 'e1',
      label: '/api/orders/confirm',
      status: 500,
    })
    expect(requestFailure(exchange({ status: 0, failed: true }))?.status).toBe(0)
    expect(requestFailure(exchange({ status: 204 }))).toBeNull()
  })

  it('takes the first line of an error and leaves warnings alone', () => {
    expect(consoleFailure({ t: 5, level: 'error', text: 'Uncaught TypeError: x is null\n at a.js' })?.label).toBe(
      'TypeError: x is null',
    )
    expect(consoleFailure({ t: 5, level: 'warn', text: 'careful' })).toBeNull()
  })

  it('has no method for a request only the browser saw', () => {
    const seen = observedFailure({ t: 1, url: 'https://shop.test/api/a', status: 404, duration: 1, initiator: 'fetch' })
    expect(seen).toMatchObject({ label: '/api/a', status: 404 })
    expect(seen?.method).toBeUndefined()
  })

  it('puts the newest first', () => {
    const [first] = newestFirst([
      requestFailure(exchange({ t: 1 })),
      null,
      requestFailure(exchange({ t: 9, id: 'e2' })),
    ])
    expect(first?.ref).toBe('e2')
  })
})
