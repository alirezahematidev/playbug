import { describe, expect, it } from 'vitest'
import { isAsset, unrecordedCalls } from './assets.js'

/**
 * This filter used to be `entry.t < 0`, which showed the calls from before Record
 * and silently dropped the ones the interceptor missed *during* a recording —
 * exactly the case someone opens the network tab to investigate.
 */
describe('unrecordedCalls', () => {
  const observed = [
    { url: 'https://x.test/api/product/1', t: -4200 },
    { url: 'https://x.test/api/product/2', t: 900 },
    { url: 'https://x.test/api/cart', t: 1200 },
  ]

  it('keeps a call the interceptor missed mid-recording', () => {
    const kept = unrecordedCalls(observed, [{ url: 'https://x.test/api/cart' }])
    expect(kept.map(entry => entry.t)).toEqual([-4200, 900])
  })

  it('drops the ones that were recorded with bodies', () => {
    expect(unrecordedCalls(observed, observed)).toEqual([])
  })

  it('keeps everything when nothing was recorded at all', () => {
    expect(unrecordedCalls(observed, [])).toHaveLength(3)
  })
})

/**
 * The recorder narrows the panel's "Force a state" list with this, and it is
 * handed a `requestKey` path rather than a full URL — no origin, no headers.
 */
describe('isAsset on a request path', () => {
  it('leaves an API route alone, extension or not', () => {
    for (const path of ['/api/v1/product/12345/', '/api/v1/basket', '/graphql', '/api/config.json'])
      expect(isAsset({ url: path })).toBe(false)
  })

  it('calls a chunk, a style and an image what they are', () => {
    for (const path of ['/_next/static/chunks/main-abc123.js', '/assets/index-9f2.css', '/media/hero.webp?v=2'])
      expect(isAsset({ url: path })).toBe(true)
  })
})
