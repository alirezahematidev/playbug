import { describe, expect, it } from 'vitest'
import type { StreamFrame } from './capsule.js'
import { streamKey, streamsByKey } from './streams.js'

const frame = (patch: Partial<StreamFrame>): StreamFrame => ({
  t: 0,
  c: 'a',
  transport: 'websocket',
  url: 'wss://api.staging.acme.com/live',
  kind: 'in',
  ...patch,
})

describe('streamKey', () => {
  it('ignores the origin, which differs between recording and replay', () => {
    expect(streamKey('websocket', 'wss://api.staging.acme.com/live?room=7')).toBe(
      streamKey('websocket', 'ws://localhost:3000/live?room=7'),
    )
  })

  it('does not confuse a socket with an SSE stream on the same path', () => {
    expect(streamKey('websocket', 'ws://x/live')).not.toBe(streamKey('eventsource', 'http://x/live'))
  })
})

describe('streamsByKey', () => {
  it('splits frames by connection and keeps both orders', () => {
    const byKey = streamsByKey([
      frame({ c: 'a', kind: 'open' }),
      frame({ c: 'b', kind: 'open' }),
      frame({ c: 'a', data: 'first' }),
      frame({ c: 'b', data: 'second' }),
      frame({ c: 'a', kind: 'close', code: 1006 }),
    ])
    const groups = byKey.get(streamKey('websocket', 'wss://api.staging.acme.com/live'))
    expect(groups?.map(group => group.map(f => f.kind))).toEqual([
      ['open', 'in', 'close'],
      ['open', 'in'],
    ])
    expect(groups?.[0]?.[1]?.data).toBe('first')
  })

  it('keys two endpoints apart', () => {
    const byKey = streamsByKey([
      frame({ c: 'a' }),
      frame({ c: 'b', transport: 'eventsource', url: 'https://acme.test/events' }),
    ])
    expect([...byKey.keys()]).toEqual(['WS /live', 'SSE /events'])
  })
})
