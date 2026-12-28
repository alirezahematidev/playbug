import { isAsset } from './assets.js'
import type { AnswerChange, Capsule, Exchange } from './capsule.js'
import { childPath, type Json, jsonType, parseJson } from './json.js'
import { broke, endpointOf, groupBy } from './network.js'
import { normaliseError } from './signature.js'
import type { WalkSeen } from './walk.js'

/**
 * Breaking an app on purpose, from one recording of it working.
 *
 * Everybody tests the page with the data it should get. What takes it down in production is
 * the null, the empty list and the 500 that nobody thought to try, one endpoint at a time. A
 * recording is the page's whole conversation with its servers, so every one of those can be
 * made from it, and a page that walks itself can be put through all of them while somebody
 * gets a coffee.
 */
export type StormKind = 'calm' | 'gone' | 'error' | 'empty' | 'null'

export interface StormRun {
  kind: StormKind
  /** `GET /api/cart`. Empty for the first run, where nothing is changed. */
  endpoint: string
  /** The field that is made null. */
  path?: string
  changes: AnswerChange[]
}

export const stormLabels: Record<StormKind, string> = {
  calm: 'As recorded',
  gone: 'No answer',
  error: 'Error 500',
  empty: 'Nothing in it',
  null: 'A field is null',
}

/** What one run does, for the page it is done to. */
export const sayRun = ({ kind, endpoint, path }: Pick<StormRun, 'kind' | 'endpoint' | 'path'>): string =>
  kind === 'calm' ? 'First, with nothing changed' : `${path ? `${path} is null` : stormLabels[kind]}, ${endpoint}`

/** Twenty-odd runs of a few seconds each: about as long as somebody will leave a tab alone. */
export const MAX_STORM_RUNS = 26
const MAX_FIELDS = 5

/** The same answer with every list emptied, or nothing when it has no list. */
function emptied(value: Json): Json | undefined {
  if (Array.isArray(value)) return value.length ? [] : undefined
  if (jsonType(value) !== 'object') return undefined
  let changed = false
  const next = Object.fromEntries(
    Object.entries(value as Record<string, Json>).map(([key, item]) => {
      if (!Array.isArray(item) || !item.length) return [key, item]
      changed = true
      return [key, []]
    }),
  )
  return changed ? next : undefined
}

/**
 * The fields worth losing: near the top, and in the first row of a list, where the page reads
 * them. What holds something is first, because reading into nothing is what throws.
 */
function fieldsToLose(body: Json): string[] {
  const found: { path: string; weight: number }[] = []
  const look = (value: Json, path: string, depth: number) => {
    if (Array.isArray(value)) {
      if (depth < 3 && value.length) look(value[0] as Json, childPath(path, 0), depth + 1)
      return
    }
    if (jsonType(value) !== 'object') return
    for (const [key, item] of Object.entries(value as Record<string, Json>)) {
      const type = jsonType(item)
      const at = childPath(path, key)
      if (type !== 'null' && type !== 'boolean') {
        found.push({ path: at, weight: (type === 'array' ? 0 : type === 'object' ? 1 : 3) + depth })
      }
      if (depth < 3) look(item, at, depth + 1)
    }
  }
  look(body, '', 0)
  return found
    .sort((a, b) => a.weight - b.weight)
    .slice(0, MAX_FIELDS)
    .map(({ path }) => path)
}

/** The same body with one field null, by the path `childPath` writes. */
export function withNull(body: Json, path: string): Json {
  const steps = [...path.matchAll(/\[(\d+)\]|\["((?:[^"\\]|\\.)*)"\]|([A-Za-z_$][\w$]*)/g)].map(
    ([, index, odd, name]) =>
      index === undefined ? (odd === undefined ? (name as string) : (JSON.parse(`"${odd}"`) as string)) : Number(index),
  )
  const copy = structuredClone(body)
  let at: Json | undefined = copy
  for (const step of steps.slice(0, -1)) {
    if (at === null || typeof at !== 'object') return copy
    at = (at as Record<string | number, Json>)[step]
  }
  const last = steps.at(-1)
  if (last !== undefined && at !== null && typeof at === 'object') (at as Record<string | number, Json>)[last] = null
  return copy
}

/** What to put the page through, most telling first and spread over its endpoints. */
export function stormRuns(capsule: Pick<Capsule, 'exchanges'>): StormRun[] {
  const calls = capsule.exchanges.filter(exchange => !isAsset(exchange)).sort((a, b) => a.t - b.t)
  const perEndpoint = [...groupBy(calls, endpointOf)].flatMap(([endpoint, group]): StormRun[][] => {
    const worked = group.filter(exchange => !broke(exchange))
    // One that already failed in the recording has had its turn.
    if (!worked.length) return []
    /** Every time it is asked, or the second answer would undo what the first one did. */
    const all = (
      change: (exchange: Exchange, body: Json | undefined) => Omit<AnswerChange, 'exchangeId'> | undefined,
    ) =>
      worked.flatMap(exchange => {
        const next = change(exchange, parseJson(exchange.resBody))
        return next ? [{ exchangeId: exchange.id, ...next }] : []
      })
    const run = (kind: StormKind, changes: AnswerChange[], path?: string): StormRun[] =>
      changes.length ? [{ kind, endpoint, changes, ...(path ? { path } : {}) }] : []
    const body = worked.map(exchange => parseJson(exchange.resBody)).find(value => value !== undefined)
    return [
      [
        ...run(
          'error',
          all(() => ({ status: 500, body: '{"error":"Internal server error"}' })),
        ),
        ...run(
          'empty',
          all((_, value) => {
            const next = value === undefined ? undefined : emptied(value)
            return next === undefined ? undefined : { body: JSON.stringify(next) }
          }),
        ),
        ...(body === undefined ? [] : fieldsToLose(body)).flatMap(path =>
          run(
            'null',
            all((_, value) => (value === undefined ? undefined : { body: JSON.stringify(withNull(value, path)) })),
            path,
          ),
        ),
        ...run(
          'gone',
          all(() => ({ failed: true })),
        ),
      ],
    ]
  })
  // One from each endpoint in turn, so a page with thirty of them is not all about the first.
  const runs: StormRun[] = [{ kind: 'calm', endpoint: '', changes: [] }]
  for (let i = 0; runs.length < MAX_STORM_RUNS && perEndpoint.some(list => i < list.length); i++) {
    for (const list of perEndpoint) if (list[i] && runs.length < MAX_STORM_RUNS) runs.push(list[i] as StormRun)
  }
  return runs
}

export type StormVerdict = 'held' | 'broke' | 'blank' | 'stuck'
export const stormVerdicts: Record<StormVerdict, string> = {
  held: 'Held up',
  broke: 'Threw an error',
  blank: 'Went blank',
  stuck: 'Could not go on',
}

/**
 * How the page took it, next to how it does with nothing changed. An app that throws on a
 * good day is not broken by the storm, and one that says "could not load" has held up.
 */
export function judgeStorm(calm: WalkSeen, seen: WalkSeen): { verdict: StormVerdict; why: string } {
  const usual = new Set(calm.thrown.map(normaliseError))
  const thrown = seen.thrown.find(error => !usual.has(normaliseError(error)))
  // Blank before thrown: it is the same crash, and this is the half somebody sees.
  if (calm.words >= 40 && seen.words < Math.min(20, calm.words * 0.2)) {
    return { verdict: 'blank', why: thrown ?? 'Nothing was left on the page, and nothing said why.' }
  }
  if (thrown) return { verdict: 'broke', why: thrown }
  const missed = seen.missed.find(step => !calm.missed.includes(step))
  if (missed) return { verdict: 'stuck', why: `${missed} was not there to use, so the steps could not be finished.` }
  return { verdict: 'held', why: 'The page went on working.' }
}
