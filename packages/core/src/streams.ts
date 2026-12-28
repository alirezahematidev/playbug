import type { StreamFrame } from './capsule.js'
import { requestKey } from './redact.js'

/**
 * Streams match on path, not origin: a session recorded against
 * `wss://api.staging.acme.com/live` has to replay against
 * `ws://localhost:3000/live`. Same reasoning as `requestKey` for fetch — the
 * host is the one part guaranteed to differ between the machine that recorded
 * and the machine replaying.
 */
export const streamKey = (transport: StreamFrame['transport'], url: string, base?: string): string =>
  requestKey(transport === 'websocket' ? 'WS' : 'SSE', url, base)

/**
 * Frames in capsule order, split into the connections they arrived on and kept
 * in the order those connections opened. Replay hands out one group per
 * `new WebSocket(...)`, so a page that opens two sockets to the same endpoint
 * gets each one's own traffic rather than both interleaved.
 */
export function streamConnections(frames: StreamFrame[]): StreamFrame[][] {
  const byConnection = new Map<string, StreamFrame[]>()
  for (const frame of frames) {
    const group = byConnection.get(frame.c)
    if (group) group.push(frame)
    else byConnection.set(frame.c, [frame])
  }
  return [...byConnection.values()]
}

/** Connections grouped by the key replay looks them up under, order preserved. */
export function streamsByKey(frames: StreamFrame[], base?: string): Map<string, StreamFrame[][]> {
  const byKey = new Map<string, StreamFrame[][]>()
  for (const group of streamConnections(frames)) {
    const [first] = group
    if (!first) continue
    const key = streamKey(first.transport, first.url, base)
    const existing = byKey.get(key)
    if (existing) existing.push(group)
    else byKey.set(key, [group])
  }
  return byKey
}
