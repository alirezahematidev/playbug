import { describe, expect, it } from 'vitest'
import { trimDomEvents } from './trim.js'

/**
 * The failure this guards is silent: a stream cut in the wrong place uploads and
 * stores perfectly happily, and renders a blank player.
 */
const meta = (t: number) => ({ type: 4, timestamp: t, data: { href: '/', width: 800, height: 600 } })
const snapshot = (t: number) => ({ type: 2, timestamp: t, data: { node: 'x'.repeat(200) } })
const mutation = (t: number) => ({ type: 3, timestamp: t, data: { source: 0, texts: 'y'.repeat(100) } })

/** Three checkouts, each followed by two mutations. */
const stream = [
  meta(0),
  snapshot(1),
  mutation(2),
  mutation(3),
  meta(10),
  snapshot(11),
  mutation(12),
  mutation(13),
  meta(20),
  snapshot(21),
  mutation(22),
  mutation(23),
]

const size = (events: unknown[]) => JSON.stringify(events).length

describe('trimDomEvents', () => {
  it('keeps everything when it already fits', () => {
    expect(trimDomEvents(stream, size(stream))).toEqual(stream)
  })

  it('drops the oldest window and starts the survivor at a full snapshot', () => {
    const kept = trimDomEvents(stream, size(stream.slice(4)))
    expect(kept).toEqual(stream.slice(4))
    expect((kept[0] as { type: number }).type).toBe(4)
    expect((kept[1] as { type: number }).type).toBe(2)
  })

  it('keeps the end of the session, not the beginning', () => {
    const kept = trimDomEvents(stream, size(stream.slice(8)))
    expect(kept).toEqual(stream.slice(8))
  })

  it('gives up rather than returning a stream with no snapshot to replay from', () => {
    expect(trimDomEvents(stream, 10)).toEqual([])
    expect(trimDomEvents(stream, 0)).toEqual([])
  })

  it('returns nothing when the recording never checked out — there is no legal cut', () => {
    const single = [meta(0), snapshot(1), ...Array.from({ length: 20 }, (_, i) => mutation(i + 2))]
    expect(trimDomEvents(single, size(single) - 50)).toEqual([])
    expect(trimDomEvents(single, size(single))).toEqual(single)
  })
})
