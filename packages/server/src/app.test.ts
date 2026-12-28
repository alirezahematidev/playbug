import { describe, expect, it } from 'vitest'
import { once } from './once.js'
import { decodeJson, pageSchema } from './routes/capsules.js'

/** Exactly what the clients do in a browser — node has the same stream. */
async function browserGzip(payload: string): Promise<Uint8Array> {
  const stream = new Response(payload).body!.pipeThrough(new CompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

describe('upload body', () => {
  const capsule = { id: 'abc', domEvents: [{ type: 3, data: '<div>x</div>'.repeat(500) }] }

  it('reads a capsule the client gzipped', async () => {
    const bytes = await browserGzip(JSON.stringify(capsule))
    // The whole point: a proxy measures these bytes, not the JSON.
    expect(bytes.byteLength).toBeLessThan(JSON.stringify(capsule).length / 5)
    expect(decodeJson(bytes, 'gzip')).toEqual(capsule)
  })

  it('still reads plain JSON, from a client older than this server', () => {
    expect(decodeJson(new TextEncoder().encode(JSON.stringify(capsule)))).toEqual(capsule)
  })
})

/**
 * One bug, one ticket. Two panels open on the same session ask at the same
 * instant, and the answer either way has to be the same ticket — a second one is
 * a duplicate in somebody's backlog that nothing here can clean up.
 */
describe('once', () => {
  it('runs the work once for callers that overlap, and answers them all', async () => {
    const inflight = new Map<string, Promise<string>>()
    let calls = 0
    const work = () => {
      calls++
      return new Promise<string>(resolve => setTimeout(() => resolve('WEB-1'), 5))
    }

    const answers = await Promise.all([once(inflight, 'a', work), once(inflight, 'a', work), once(inflight, 'b', work)])
    expect(calls).toBe(2)
    expect(answers).toEqual(['WEB-1', 'WEB-1', 'WEB-1'])
    // Nothing left behind, or the next report on this session would be answered
    // with a ticket that was filed hours ago.
    expect(inflight.size).toBe(0)
  })

  it('lets the next caller try again after a failure', async () => {
    const inflight = new Map<string, Promise<string>>()
    await expect(once(inflight, 'a', () => Promise.reject(new Error('jira is down')))).rejects.toThrow('jira is down')
    await expect(once(inflight, 'a', () => Promise.resolve('WEB-2'))).resolves.toBe('WEB-2')
  })
})

/**
 * A page size is a number from a query string that ends up in a SQL `LIMIT`. The
 * interesting cases are not the large ones the cap was written for: they are the ones
 * that would skip it, or make Postgres refuse the query.
 */
describe('page size and offset from a query string', () => {
  const limit = (value?: string) => pageSchema.parse({ limit: value }).limit
  const offset = (value?: string) => pageSchema.parse({ offset: value }).offset

  it('caps a large page and keeps a reasonable one', () => {
    expect(limit('1000')).toBe(500)
    expect(limit('120')).toBe(120)
    expect(limit('12.9')).toBe(12)
  })

  it('falls back on anything that is not a usable number', () => {
    for (const bad of [undefined, '', 'abc', 'Infinity', '-1', '0', 'NaN']) expect(limit(bad), String(bad)).toBe(50)
  })

  it('never offsets backwards, or past what a bigint holds', () => {
    expect(offset('100')).toBe(100)
    expect(offset('-100')).toBe(0)
    expect(offset(undefined)).toBe(0)
    expect(offset('NaN')).toBe(0)
    expect(offset('1e30')).toBe(1_000_000)
  })
})
