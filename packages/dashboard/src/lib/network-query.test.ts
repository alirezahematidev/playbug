import type { Exchange } from '@playbug/core'
import { describe, expect, it } from 'vitest'
import { excerpt, filterExchanges, kindOf, parseQuery, sortExchanges, whereFound } from './network-query'

const call = (id: string, patch: Partial<Exchange> = {}): Exchange => ({
  id,
  t: 0,
  method: 'GET',
  url: `https://api.shop.test/${id}`,
  status: 200,
  reqHeaders: {},
  resHeaders: { 'content-type': 'application/json' },
  duration: 50,
  initiator: 'fetch',
  ...patch,
})
const calls = [
  call('cart', { resBody: '{"total":84}' }),
  call('checkout', { method: 'POST', status: 500, t: 10, duration: 1200, reqBody: '{"cart":"c_1180"}' }),
  call('me', { status: 204, t: 20, url: 'https://auth.shop.test/me' }),
  call('ads', { failed: true, status: 0, t: 30 }),
]
const found = (text: string) => filterExchanges(calls, parseQuery(text)).map(exchange => exchange.id)

describe('the search over a session’s requests', () => {
  it('reads words, names and minuses', () => {
    expect(found('')).toHaveLength(4)
    expect(found('checkout')).toEqual(['checkout'])
    expect(found('status:5xx')).toEqual(['checkout'])
    expect(found('status:2xx host:auth')).toEqual(['me'])
    expect(found('is:failed')).toEqual(['checkout', 'ads'])
    expect(found('-is:failed method:get')).toEqual(['cart', 'me'])
    expect(found('is:slow')).toEqual(['checkout'])
    expect(found('is:nonsense')).toEqual([])
  })

  it('takes an address as text, colon and all', () => {
    expect(parseQuery('https://api.shop.test/cart')).toEqual([
      { field: 'text', value: 'https://api.shop.test/cart', not: false },
    ])
    expect(found('https://api.shop.test/cart')).toEqual(['cart'])
    expect(parseQuery('"two words" -me')).toMatchObject([{ value: 'two words' }, { value: 'me', not: true }])
  })

  it('looks in bodies, and says where a word was', () => {
    expect(found('c_1180')).toEqual(['checkout'])
    expect(whereFound(calls[0] as Exchange, '84')).toBe('response')
    expect(whereFound(calls[1] as Exchange, 'c_1180')).toBe('request')
    expect(whereFound(calls[1] as Exchange, '500')).toBe('status')
    expect(excerpt('{"error":"total is null"}', 'null', 6)).toEqual({ before: '…al is ', hit: 'null', after: '"}' })
  })

  it('finds a Persian word in an encoded address', () => {
    const persian = call('q', { url: 'https://api.shop.test/search?q=%D9%BE%DB%8C%D8%B1%D8%A7%D9%87%D9%86' })
    expect(filterExchanges([persian], parseQuery('پیراهن'))).toHaveLength(1)
  })

  it('sorts, with ties in the order they happened', () => {
    const order = (...args: [Parameters<typeof sortExchanges>[1], boolean]) =>
      sortExchanges(calls, ...args).map(exchange => exchange.id)
    expect(order('duration', true)[0]).toBe('checkout')
    expect(order('status', true)).toEqual(['ads', 'checkout', 'me', 'cart'])
    expect(order('duration', false)).toEqual(['cart', 'me', 'ads', 'checkout'])
  })

  it('names what came back', () => {
    expect(kindOf(call('x', { resHeaders: { 'Content-Type': 'application/problem+json' } }))).toBe('json')
    expect(kindOf(call('x', { resHeaders: {}, resBody: '[1]' }))).toBe('json')
    expect(kindOf(call('x', { resHeaders: { 'content-type': 'image/webp' } }))).toBe('image')
  })
})
