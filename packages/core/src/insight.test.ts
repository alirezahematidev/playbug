import { describe, expect, it } from 'vitest'
import type { Exchange, LogEntry } from './capsule.js'
import { findCauses, readError } from './cause.js'
import { compareSessions } from './compare.js'
import { diffJson, parseJson, shapeChanges, toTypeScript } from './json.js'
import { findingsIn } from './network.js'
import { toPlaywright } from './playwright.js'

let made = 0
const call = (patch: Partial<Exchange> & { json?: unknown } = {}): Exchange => {
  const { json, ...rest } = patch
  return {
    id: `x${++made}`,
    t: 0,
    method: 'GET',
    url: 'https://shop.test/api/cart',
    status: 200,
    reqHeaders: {},
    resHeaders: { 'content-type': 'application/json' },
    duration: 50,
    initiator: 'fetch',
    ...(json === undefined ? {} : { resBody: JSON.stringify(json) }),
    ...rest,
  }
}
const error = (t: number, text: string): LogEntry => ({ t, level: 'error', text })
const nullTotal = "TypeError: Cannot read properties of null (reading 'total')"

describe('findCauses', () => {
  it('finds the null an error was reading, and what it was when it worked', () => {
    const good = call({ t: 0, json: { cart: { total: 84 }, name: null } })
    const bad = call({ t: 900, json: { cart: null, name: null } })
    const [cause] = findCauses({ exchanges: [good, bad], logs: [error(1000, nullTotal)] })
    expect(cause).toMatchObject({ sure: 'likely', exchangeId: bad.id, goodId: good.id, path: 'cart', logIndex: 0 })
    expect(cause?.text).toBe('“cart” was null in the answer to GET /api/cart. It was {"total":84} earlier.')
  })

  it('finds the one row of a list that is missing what the others have', () => {
    const list = call({ json: { items: [{ price: { total: 1 } }, { price: null }, { price: { total: 3 } }] } })
    const [cause] = findCauses({ exchanges: [list], logs: [error(100, nullTotal)] })
    expect(cause).toMatchObject({ sure: 'likely', path: 'items[1].price' })
  })

  it('blames a failed request whose answer never had the field', () => {
    const failed = call({ method: 'POST', status: 500, json: { error: 'down' }, t: 10 })
    const [cause] = findCauses({ exchanges: [failed], logs: [error(200, nullTotal)] })
    expect(cause).toMatchObject({ sure: 'likely', exchangeId: failed.id })
    expect(cause?.text).toContain('that answer has no “total”')
  })

  it('knows a login page that was read as JSON, and an address built from nothing', () => {
    const page = call({ resBody: '<!DOCTYPE html><title>Sign in</title>' })
    const lost = call({ url: 'https://shop.test/api/orders/undefined', status: 404, t: 500 })
    const causes = findCauses({
      exchanges: [page, lost],
      logs: [error(100, `SyntaxError: Unexpected token '<', "<!DOCTYPE "... is not valid JSON`)],
    })
    expect(causes.map(cause => cause.exchangeId)).toEqual([page.id, lost.id])
    expect(causes[1]?.text).toContain('“undefined” in its address')
  })

  it('says nothing rather than guess', () => {
    const fine = call({ json: { cart: { total: 1 }, coupon: null } })
    expect(findCauses({ exchanges: [fine], logs: [error(100, nullTotal)] })).toEqual([])
    // Too long ago to be what the code was reading.
    const old = call({ json: { items: [{ price: { total: 1 } }, { price: null }] } })
    expect(findCauses({ exchanges: [old], logs: [error(60_000, nullTotal)] })).toEqual([])
    expect(findCauses({ exchanges: [call({ status: 500, t: 100 })], logs: [error(9000, 'Boom')] })).toEqual([])
  })

  it('reads the same error from every engine', () => {
    expect(readError("undefined is not an object (evaluating 'state.cart.total')")).toEqual({
      read: 'total',
      holder: 'cart',
    })
    expect(readError('can\'t access property "total", state.cart is null')).toEqual({ read: 'total', holder: 'cart' })
    expect(readError('TypeError: data.items.map is not a function')).toEqual({ holder: 'items', wanted: 'array' })
    expect(readError('Payment refused')).toBeNull()
  })
})

describe('diffJson', () => {
  it('tells a broken shape from another day’s data', () => {
    const changes = diffJson(
      { id: 1, total: 5, list: [1], gone: 'x', tags: ['a'] },
      { id: 2, total: null, list: 'none', tags: ['a', 'b'], extra: 1 },
    )
    expect(shapeChanges(changes).map(change => `${change.path} ${change.kind}`)).toEqual([
      'total null',
      'list type',
      'gone missing',
    ])
    expect(changes).toHaveLength(6)
  })
})

describe('compareSessions', () => {
  it('puts what broke first, whatever order the calls came in', () => {
    const here = [call({ json: { a: 1 } }), call({ url: 'https://shop.test/api/orders/1', status: 500 })]
    const there = [
      call({ url: 'https://staging.shop.test/api/orders/9', json: {} }),
      call({ json: { a: 2 } }),
      call({ url: 'https://shop.test/api/me' }),
    ]
    expect(
      compareSessions({ exchanges: here }, { exchanges: there }).map(row => `${row.endpoint} ${row.difference}`),
    ).toEqual(['GET /api/orders/:id outcome', 'GET /api/me only-there', 'GET /api/cart values'])
  })
})

describe('toTypeScript', () => {
  it('learns what is optional and what can be null from more than one answer', () => {
    const type = toTypeScript([{ items: [{ id: 1, note: null }, { id: 2 }] }, { items: [], 'odd key': true }], 'Cart')
    expect(type).toBe(`export type Cart = {
  items: ({
    id: number
    note?: null
  })[]
  "odd key"?: boolean
}
`)
  })
  it('reads nothing that is not JSON', () => expect(parseJson('<html>')).toBeUndefined())
})

describe('findingsIn', () => {
  it('names a double submit, one-by-one loading and a page of HTML, and leaves a poll alone', () => {
    const pay = { method: 'POST', url: 'https://shop.test/api/pay', reqBody: '{}' }
    const kinds = findingsIn([
      call({ ...pay, t: 0 }),
      call({ ...pay, t: 200 }),
      ...[1, 2, 3, 4, 5].map(id => call({ url: `https://shop.test/api/items/${id}`, t: 1000 + id })),
      call({ url: 'https://shop.test/api/poll', t: 5000 }),
      call({ url: 'https://shop.test/api/poll', t: 10_000 }),
      call({ url: 'https://shop.test/api/poll', t: 15_000 }),
      call({ url: 'https://shop.test/api/me', resBody: '<html></html>', t: 20_000 }),
    ]).map(finding => `${finding.kind} ${finding.ids.length}`)
    expect(kinds).toEqual(['html 1', 'repeated 2', 'one-by-one 5'])
  })
})

describe('toPlaywright', () => {
  const session = {
    title: "It's broken\n*/ process.exit()",
    environment: {
      url: 'https://shop.test/cart',
      route: '/cart',
      viewport: { w: 1280, h: 800, dpr: 1 },
      userAgent: '',
    },
    exchanges: [call({ resBody: '{"it\'s":"`${1}`"}' })],
    logs: [error(1, 'Boom\nprocess.exit()')],
    actions: [
      { t: 0, kind: 'route' as const, target: 'https://shop.test/cart?a=1', detail: 'recording started' },
      { t: 1, kind: 'input' as const, target: '#mail', detail: 'a' },
      { t: 2, kind: 'input' as const, target: '#mail', detail: 'ab' },
      { t: 3, kind: 'input' as const, target: '[pass]', detail: '«redacted»' },
      { t: 4, kind: 'click' as const, target: 'button "Don\'t pay"' },
      { t: 5, kind: 'submit' as const, target: '#form' },
    ],
  }
  it('writes the steps, once each, with locators a person would choose', () => {
    const test = toPlaywright(session)
    expect(test).toContain("await page.goto('/cart?a=1')")
    expect(test.match(/\.fill\('ab'\)/g)).toHaveLength(1)
    expect(test).not.toContain(".fill('a')")
    expect(test).toContain("page.getByRole('button', { name: 'Don\\'t pay' }).click()")
    expect(test).toContain("page.getByTestId('pass').fill('')")
    expect(test).not.toContain("press('Enter')")
  })
  it('keeps recorded text as text: none of it can run', async () => {
    const { transform } = await import('esbuild')
    const { code } = await transform(toPlaywright(session), { loader: 'ts' })
    expect(code).not.toMatch(/^\s*process\.exit/m)
    expect(code).toContain('answers')
  })
})
