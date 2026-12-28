import { isAsset } from './assets.js'
import type { Capsule, Exchange } from './capsule.js'
import { diffJson, type JsonChange, parseJson, shapeChanges } from './json.js'
import { broke, endpointOf, groupBy } from './network.js'

/** One endpoint, in a session that broke and in one that did not. */
export interface Compared {
  endpoint: string
  difference: 'outcome' | 'shape' | 'only-here' | 'only-there' | 'values' | 'none'
  here?: Exchange
  there?: Exchange
  changes: JsonChange[]
}

const ORDER: Compared['difference'][] = ['outcome', 'shape', 'only-here', 'only-there', 'values', 'none']

/** The answer that says most about an endpoint: the one that failed, or else the last. */
const telling = (group: Exchange[]): Exchange | undefined => group.find(broke) ?? group.at(-1)

/**
 * What a broken session's API said that a working one's did not. Read by endpoint and not
 * by time, because two people never click at the same speed.
 */
export function compareSessions(here: Pick<Capsule, 'exchanges'>, there: Pick<Capsule, 'exchanges'>): Compared[] {
  const group = (capsule: Pick<Capsule, 'exchanges'>) =>
    groupBy(
      capsule.exchanges.filter(exchange => !isAsset(exchange)),
      endpointOf,
    )
  const [ours, theirs] = [group(here), group(there)]
  const rows = [...new Set([...ours.keys(), ...theirs.keys()])].map((endpoint): Compared => {
    const a = telling(ours.get(endpoint) ?? [])
    const b = telling(theirs.get(endpoint) ?? [])
    if (!a) return { endpoint, difference: 'only-there', there: b, changes: [] }
    if (!b) return { endpoint, difference: 'only-here', here: a, changes: [] }
    const [bodyHere, bodyThere] = [parseJson(a.resBody), parseJson(b.resBody)]
    const changes = bodyHere !== undefined && bodyThere !== undefined ? diffJson(bodyThere, bodyHere) : []
    const difference =
      broke(a) !== broke(b) || (broke(a) && a.status !== b.status)
        ? 'outcome'
        : shapeChanges(changes).length
          ? 'shape'
          : changes.length
            ? 'values'
            : 'none'
    return { endpoint, difference, here: a, there: b, changes }
  })
  return rows.sort(
    (a, b) => ORDER.indexOf(a.difference) - ORDER.indexOf(b.difference) || (a.here?.t ?? 0) - (b.here?.t ?? 0),
  )
}
