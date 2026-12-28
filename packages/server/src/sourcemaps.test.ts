import { describe, expect, it } from 'vitest'
import { isBuildId, parseFrame } from './sourcemaps.js'

/**
 * Only the parsing is covered here. Resolution is `@jridgewell/trace-mapping`
 * doing its job against a real map; the part that breaks is this regex meeting a
 * stack shape from a browser nobody tested on.
 */
describe('parseFrame', () => {
  it('reads the V8 shape, with a function name', () => {
    expect(parseFrame('    at authorise (https://app.test/assets/index-B4f2.js:1:48213)')).toMatchObject({
      fn: 'authorise',
      file: 'https://app.test/assets/index-B4f2.js',
      line: 1,
      column: 48213,
    })
  })

  it('reads the V8 shape without one', () => {
    expect(parseFrame('    at https://app.test/assets/index.js:9:14')).toMatchObject({
      fn: '',
      file: 'https://app.test/assets/index.js',
      line: 9,
      column: 14,
    })
  })

  it('reads a method on an object', () => {
    expect(parseFrame('    at HTMLButtonElement.<anonymous> (/assets/index.js:2:3)')).toMatchObject({
      fn: 'HTMLButtonElement.<anonymous>',
      file: '/assets/index.js',
    })
  })

  it('keeps the indentation, so a rewritten stack still reads like a stack', () => {
    expect(parseFrame('        at x (/a.js:1:2)')?.indent).toBe('        ')
  })

  it('ignores the message line and anything else that is not a frame', () => {
    expect(parseFrame('TypeError: gateway.charge is not a function')).toBeNull()
    expect(parseFrame('')).toBeNull()
    expect(parseFrame('    at <anonymous>')).toBeNull()
  })
})

describe('isBuildId', () => {
  it('accepts what people actually tag builds with', () => {
    for (const build of ['web-2.14.1', 'a1b2c3d', 'v1.0.0+build.5', 'main@2026-08-30']) {
      expect(isBuildId(build)).toBe(true)
    }
  })

  it('rejects anything that could climb out of the store directory', () => {
    for (const build of ['../etc', 'a/b', '', 'x'.repeat(81), 'we b']) expect(isBuildId(build)).toBe(false)
  })
})
