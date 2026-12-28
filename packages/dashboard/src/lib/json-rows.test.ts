import type { Json } from '@playbug/core'
import { describe, expect, it } from 'vitest'
import { openAtFirst, openTo, PAGE, rowsOf, searchJson } from './json-rows'

const cart: Json = { id: 'c_1', items: [{ price: 4 }, { price: null }], 'odd key': { a: 1 }, empty: {} }

describe('a JSON tree as rows', () => {
  it('shows what is open and counts what is not', () => {
    const rows = rowsOf(cart, new Set(['', 'items']), new Map())
    expect(rows.map(row => row.path)).toEqual(['', 'id', 'items', 'items[0]', 'items[1]', '["odd key"]', 'empty'])
    expect(rows[3]).toMatchObject({ depth: 2, children: 1, open: false })
    // Nothing in it is nothing to open.
    expect(rows[6]?.children).toBeUndefined()
  })

  it('draws a long list a page at a time', () => {
    const long = Array.from({ length: 1000 }, (_, i) => i)
    expect(rowsOf(long, new Set(['']), new Map()).at(-1)).toMatchObject({ hidden: 1000 - PAGE })
    expect(rowsOf(long, new Set(['']), new Map([['', 1000]]))).toHaveLength(1001)
  })

  it('opens the outside first and stops when there is enough to read', () => {
    expect(openAtFirst(cart)).toEqual(new Set(['', 'items', '["odd key"]', 'items[0]', 'items[1]']))
    const rows = Array.from({ length: 50 }, () => ({ a: 1, b: 2, c: 3 }))
    expect(rowsOf(rows, openAtFirst(rows, 80), new Map()).length).toBeLessThanOrEqual(80)
  })

  it('finds its way to a place, past the end of a page too', () => {
    expect(openTo(cart, 'items[1].price')?.open).toEqual(['', 'items', 'items[1]'])
    expect(openTo(cart, '["odd key"].a')?.open).toEqual(['', '["odd key"]'])
    expect(openTo(cart, 'items[7]')).toBeNull()
    // `item` is the start of `items` and not a way to it.
    expect(openTo({ item: 1, items: { x: 2 } }, 'items.x')?.open).toEqual(['', 'items'])
    const long = Array.from({ length: 300 }, (_, i) => ({ i }))
    expect(openTo(long, '[250].i')?.shown.get('')).toBeGreaterThan(250)
  })

  it('searches names and values', () => {
    expect(searchJson(cart, 'price')).toEqual(['items[0].price', 'items[1].price'])
    expect(searchJson(cart, 'null')).toEqual(['items[1].price'])
    expect(searchJson(cart, 'C_1')).toEqual(['id'])
  })
})
