import { describe, expect, it } from 'vitest'
import { endpointOf } from './network.js'
import { sayFailed, sayOutcome, thingIn } from './plain.js'

describe('a failure, said to somebody who tests', () => {
  it('names what the app was doing', () => {
    const request = (method: string, label: string) => sayFailed({ kind: 'request', method, label })
    expect(request('GET', '/api/v2/products?page=2')).toBe('Loading products')
    expect(request('POST', '/api/checkout')).toBe('Sending checkout')
    expect(request('PATCH', '/api/cart-items/8123')).toBe('Saving cart items')
    expect(request('DELETE', '/api/carts/c_1180')).toBe('Removing carts')
    expect(request('GET', 'https://shop.test/api/userProfile')).toBe('Loading user profile')
    expect(sayFailed({ kind: 'console', label: 'TypeError: x is null' })).toBe('TypeError: x is null')
  })

  it('does not make a name up when the address has none', () => {
    expect(thingIn('/api/graphql')).toBeNull()
    expect(sayFailed({ kind: 'request', method: 'POST', label: '/graphql' })).toBe('Sending something to the server')
  })

  it('says how it failed without a number', () => {
    const says = (status?: number) => sayOutcome({ kind: 'request', status })
    expect([500, 503, 504, 401, 403, 404, 422, 429, 0, undefined].map(says)).toEqual([
      'server error',
      'server is down',
      'took too long',
      'not signed in',
      'not allowed',
      'not found',
      'refused',
      'too many tries',
      'no answer',
      'no answer',
    ])
  })
})

describe('an id with a prefix', () => {
  const at = (path: string) => endpointOf({ method: 'get', url: `https://shop.test${path}` })
  it('is still an id', () => {
    expect(at('/api/carts/c_1180')).toBe('GET /api/carts/:id')
    expect(at('/v1/customers/cus_Nf12aB')).toBe('GET /v1/customers/:id')
    expect(at('/orders/ORD-20431/items')).toBe('GET /orders/:id/items')
  })
  it('is not every word with a line in it', () => {
    expect(at('/api/cart_items')).toBe('GET /api/cart_items')
    expect(at('/api/step-2/oauth-callback')).toBe('GET /api/step-2/oauth-callback')
  })
})
