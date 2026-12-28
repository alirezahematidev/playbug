import { describe, expect, it } from 'vitest'
import type { Capsule, Exchange } from './capsule.js'
import { fieldsOf, type Learned, learnedType, lessonsIn, saySurprise, surprisesIn } from './shape.js'
import { judgeStorm, stormRuns, withNull } from './storm.js'
import { emptyFields, saysNothing, saysValue, traceText } from './trace.js'
import { judgeWalk, sayStep, walkPlan, type WalkSeen } from './walk.js'

const call = (id: string, url: string, body: unknown, over: Partial<Exchange> = {}): Exchange => ({
  id,
  t: 100,
  method: 'GET',
  url: `https://shop.test${url}`,
  status: 200,
  reqHeaders: {},
  resHeaders: { 'content-type': 'application/json' },
  resBody: JSON.stringify(body),
  duration: 50,
  initiator: 'fetch',
  ...over,
})
const environment: Capsule['environment'] = {
  url: 'https://shop.test/done',
  route: '/done',
  viewport: { w: 1200, h: 800, dpr: 1 },
  userAgent: 'x',
}

describe('where the words on the screen came from', () => {
  const products = call('p', '/api/products', {
    products: [
      { id: 1, name: 'Widget A', price: 1200, seller: { city: 'تهران' } },
      { id: 2, name: 'Gadget C', price: 48213.5, listed: '2026-03-09T10:00:00Z' },
    ],
    page: 12,
  })
  const first = (text: string) => traceText(text, [products])[0]

  it('finds a value that is there as it is', () => {
    expect(first('Widget A')).toMatchObject({ path: 'products[0].name', how: 'same', score: 100 })
    expect(first('  تهران ')).toMatchObject({ path: 'products[0].seller.city', how: 'same' })
  })
  it('finds a number however it was written for a person', () => {
    expect(first('$48,213.50')).toMatchObject({ path: 'products[1].price', how: 'number' })
    expect(first('۴۸٬۲۱۳٫۵ تومان')).toMatchObject({ path: 'products[1].price', how: 'number' })
    expect(first('48.213,50 €')).toMatchObject({ path: 'products[1].price' })
  })
  it('knows money that was divided, and says so', () => {
    expect(first('$12.00')).toMatchObject({ path: 'products[0].price', how: 'scaled' })
  })
  it('believes two fields of one row over a stray number that is equal', () => {
    const paths = traceText('Widget A — $12.00', [products]).map(origin => origin.path)
    expect(paths.slice(0, 2).sort()).toEqual(['products[0].name', 'products[0].price'])
  })
  it('reads a date as a day', () => {
    expect(first('Listed on 9 Mar 2026')).toMatchObject({ path: 'products[1].listed', how: 'date' })
  })
  it('looks only at what had arrived by then', () => {
    expect(traceText('Widget A', [products], 20)).toEqual([])
  })
  it('has no answer for words the app wrote itself', () => {
    expect(traceText('Add to basket', [products])).toEqual([])
    expect(traceText('', [products])).toEqual([])
  })
  it('knows what a page prints when it had nothing', () => {
    expect(['NaN', 'Total: undefined', '[object Object]'].every(saysNothing)).toBe(true)
    expect(saysNothing('Nullable types')).toBe(false)
    expect(emptyFields([call('c', '/api/cart', { total: null, items: [] })])[0]).toMatchObject({ path: 'total' })
  })
  it('answers the same from the other end', () => {
    expect(saysValue('Total $12.00', 1200)).toBeGreaterThan(40)
    expect(saysValue('Total $13.00', 1200)).toBe(0)
  })
})

describe('a replay that walks itself', () => {
  const action = (t: number, kind: Capsule['actions'][number]['kind'], target: string, detail?: string) => ({
    t,
    kind,
    target,
    detail,
  })
  const plan = walkPlan({
    environment,
    pointed: [{ t: 5, selector: '#total', text: 'NaN', shouldBe: '$12.00', box: { x: 0, y: 0, w: 1, h: 1 } }],
    logs: [{ t: 9, level: 'error', text: "TypeError: Cannot read properties of null (reading 'total')\n at x" }],
    actions: [
      action(-50, 'click', 'button "Before"'),
      action(0, 'route', 'https://shop.test/cart?a=1', 'recording started'),
      action(1, 'input', 'input "Name"', 'S'),
      action(2, 'input', 'input "Name"', 'Sara'),
      action(3, 'click', 'button "Pay"'),
      action(10, 'submit', 'form'),
      action(20, 'route', 'https://shop.test/old'),
      action(21, 'route', 'https://shop.test/done'),
      action(30, 'note', 'here'),
      action(900, 'submit', '#search'),
    ],
  })
  const seen: WalkSeen = { thrown: [], logged: [], steps: 5, missed: [], served: 3, pointed: ['$12.00'], words: 200 }

  it('begins where the recording did, and does what somebody did', () => {
    expect(plan.start).toBe('/cart?a=1')
    expect(plan.steps.map(sayStep)).toEqual(['Type “Sara” in Name', 'Click Pay', 'Go to /done', 'Send the form'])
  })
  it('says it is still there when the error comes back', () => {
    const logged = ["TypeError: Cannot read properties of null (reading 'total')"]
    expect(judgeWalk(plan, { ...seen, logged }).verdict).toBe('broken')
  })
  it('says it is still there when what was pointed at is still wrong', () => {
    expect(judgeWalk(plan, { ...seen, pointed: ['NaN'] })).toMatchObject({ verdict: 'broken' })
  })
  it('says it is gone only when it went all the way', () => {
    expect(judgeWalk(plan, seen).verdict).toBe('fixed')
    expect(judgeWalk(plan, { ...seen, missed: ['Click Pay'] }).verdict).toBe('unsure')
    expect(judgeWalk(plan, { ...seen, served: 0 }).verdict).toBe('unsure')
    expect(judgeWalk(plan, { ...seen, pointed: [null] }).verdict).toBe('unsure')
  })
  it('never calls it fixed with nothing to go by', () => {
    expect(judgeWalk({ errors: [], pointed: [] }, seen).verdict).toBe('unsure')
  })
})

describe('breaking it on purpose', () => {
  const cart = call('a', '/api/cart', {
    items: [{ name: 'A', price: 3, 'odd key': 1 }],
    owner: { name: 'S' },
    total: 3,
  })
  const runs = stormRuns({
    exchanges: [cart, { ...cart, id: 'b', t: 500 }, call('x', '/api/broken', {}, { status: 500 })],
  })

  it('starts calm, and then takes each endpoint through every kind', () => {
    expect(runs[0]).toMatchObject({ kind: 'calm', changes: [] })
    expect(new Set(runs.map(run => run.kind))).toEqual(new Set(['calm', 'error', 'empty', 'null', 'gone']))
    expect(runs.some(run => run.endpoint.includes('broken'))).toBe(false)
  })
  it('changes every answer from that endpoint', () => {
    expect(runs.slice(1).every(run => run.changes.length === 2)).toBe(true)
  })
  it('takes away what holds something first', () => {
    const lost = runs.filter(run => run.kind === 'null').map(run => run.path)
    expect(lost.slice(0, 2)).toEqual(['items', 'owner'])
    expect(JSON.parse(runs.find(run => run.path === 'items')?.changes[0]?.body ?? '')).toMatchObject({ items: null })
  })
  it('nulls exactly the field it says', () => {
    expect(withNull({ items: [{ 'odd key': 1, b: 2 }] }, 'items[0]["odd key"]')).toEqual({
      items: [{ 'odd key': null, b: 2 }],
    })
    expect(withNull({ a: 1 }, 'b.c')).toEqual({ a: 1 })
  })

  const calm: WalkSeen = { thrown: ['Known 1'], logged: [], steps: 2, missed: [], served: 2, pointed: [], words: 400 }
  it('tells an error it caused from one that is always there', () => {
    expect(judgeStorm(calm, { ...calm, logged: ['could not load'] }).verdict).toBe('held')
    expect(judgeStorm(calm, { ...calm, thrown: ['Known 2', 'x is null'] })).toEqual({
      verdict: 'broke',
      why: 'x is null',
    })
    expect(judgeStorm(calm, { ...calm, words: 0 }).verdict).toBe('blank')
    expect(judgeStorm(calm, { ...calm, missed: ['Click Pay'] }).verdict).toBe('stuck')
  })
})

describe('what the API usually says', () => {
  const order = (over: object = {}) =>
    call('o', '/api/orders/8123', { id: 8123, total: 10, items: [{ price: 3 }], by: { 'a@b.test': 1 }, ...over })
  const learn = (sessions: Exchange[]): Learned[] => {
    const rows = new Map<string, Learned>()
    for (const [i, exchange] of sessions.entries()) {
      for (const lesson of lessonsIn({ exchanges: [exchange] })) {
        const key = Object.values(lesson).join(' ')
        const row = rows.get(key) ?? { ...lesson, sessions: 0, first: { id: `s${i}`, at: i, build: null } }
        row.sessions++
        rows.set(key, row)
      }
    }
    return [...rows.values()]
  }

  it('keeps names and types, and no value and no key that is one', () => {
    const fields = JSON.stringify(fieldsOf(JSON.parse(order().resBody ?? '')))
    expect(fields).not.toContain('a@b.test')
    expect(fields).toContain('by{}')
    expect(fields).toContain('items[].price')
  })
  it('points at a null that was never one, and where it is', () => {
    const broken = order({ items: [{ price: 3 }, { price: null }] })
    const [surprise] = surprisesIn({ exchanges: [broken] }, learn([order(), order(), order(), broken]), true)
    expect(surprise).toMatchObject({ kind: 'null', path: 'items[].price', at: 'items[1].price', others: 3, alike: 0 })
    expect(surprise && saySurprise(surprise)).toContain('None of 3 other sessions had that.')
  })
  it('points at a field that is gone', () => {
    const { total: _, ...rest } = JSON.parse(order().resBody ?? '') as Record<string, unknown>
    const broken = call('o', '/api/orders/1', rest)
    expect(surprisesIn({ exchanges: [broken] }, learn([order(), order(), order(), broken]), true)).toMatchObject([
      { kind: 'missing', path: 'total', others: 3 },
    ])
  })
  it('stays quiet about an ordinary answer, and until it has seen enough', () => {
    expect(surprisesIn({ exchanges: [order()] }, learn([order(), order(), order(), order()]), true)).toEqual([])
    const broken = order({ total: null })
    expect(surprisesIn({ exchanges: [broken] }, learn([order(), order(), broken]), true)).toEqual([])
  })
  it('stays quiet about a field that is often null', () => {
    const none = order({ total: null })
    expect(surprisesIn({ exchanges: [none] }, learn([order(), order(), order(), none, none]), true)).toEqual([])
  })
  it('writes the type of all of them', () => {
    const type = learnedType(learn([order(), order({ total: null, note: 'x' })]), 'Order')
    expect(type).toContain('total: number | null')
    expect(type).toContain('note?: string')
    expect(type).toContain('items: ({\n    price: number\n  })[]')
    expect(type).toContain('by: Record<string, number>')
  })
})
