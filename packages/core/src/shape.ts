import { isAsset } from './assets.js'
import type { Capsule } from './capsule.js'
import { type Json, jsonType, type JsonType, parseJson } from './json.js'
import { broke, endpointOf } from './network.js'

/**
 * What an API's answers look like, learned from the answers people recorded.
 *
 * Nobody has to write it down: every session is another set of examples, and after a few of
 * them "total is a number" is something the team's own traffic says. So a null where there has
 * never been one can be pointed at on the day it first arrives, by the build it arrived in.
 *
 * Only names and types are ever kept. A value never leaves the recording it is in.
 */
export interface Field {
  /** `items[].price`. The rows of a list are one thing, and so are the entries of a lookup: `byId{}.name`. */
  path: string
  type: JsonType
}

/** Past this an answer is a data dump, and its shape is not what anybody is asking about. */
const MAX_FIELDS = 300
const MAX_ROWS = 100
const MAX_DEPTH = 8

/** A name in the code, as opposed to an id, a date or somebody's address used as a key. */
const isName = (key: string): boolean => /^[A-Za-z_$][\w$-]{0,59}$/.test(key) && !/\d{4,}|^[0-9a-f-]{16,}$/i.test(key)

export function fieldsOf(body: Json): Field[] {
  const found = new Map<string, Field>()
  const look = (value: Json, path: string, depth: number) => {
    const type = jsonType(value)
    const key = `${path} ${type}`
    if (!found.has(key)) {
      if (found.size >= MAX_FIELDS) return
      found.set(key, { path, type })
    }
    if (depth >= MAX_DEPTH) return
    if (Array.isArray(value)) for (const item of value.slice(0, MAX_ROWS)) look(item, `${path}[]`, depth + 1)
    else if (value !== null && typeof value === 'object') {
      for (const [name, item] of Object.entries(value).slice(0, MAX_FIELDS)) {
        look(item, isName(name) ? (path ? `${path}.${name}` : name) : `${path}{}`, depth + 1)
      }
    }
  }
  look(body, '', 0)
  return [...found.values()]
}

/** The shape of every answer in a session that was one, by endpoint. */
export function shapesIn(capsule: Pick<Capsule, 'exchanges'>): Map<string, Field[]> {
  const shapes = new Map<string, Map<string, Field>>()
  for (const exchange of capsule.exchanges) {
    if (isAsset(exchange) || broke(exchange) || exchange.truncated) continue
    const body = parseJson(exchange.resBody)
    if (body === undefined) continue
    const known = shapes.get(endpointOf(exchange)) ?? new Map<string, Field>()
    for (const field of fieldsOf(body)) known.set(`${field.path} ${field.type}`, field)
    shapes.set(endpointOf(exchange), known)
  }
  return new Map([...shapes].map(([endpoint, fields]) => [endpoint, [...fields.values()]]))
}

/** What a session adds to what is known: every type it had, and every field once. */
export const lessonsIn = (capsule: Pick<Capsule, 'exchanges'>): Pick<Learned, 'endpoint' | 'path' | 'type'>[] =>
  [...shapesIn(capsule)].flatMap(([endpoint, fields]) => [
    ...fields.map(({ path, type }) => ({ endpoint, path, type })),
    ...[...new Set(fields.map(field => field.path))].map(path => ({ endpoint, path, type: 'any' as const })),
  ])

/**
 * One type of one field, and how many sessions it was seen in. `any` counts the sessions that
 * had the field at all: one that is a number in some and null in others would otherwise look
 * like it was often missing.
 */
export interface Learned {
  endpoint: string
  path: string
  type: JsonType | 'any'
  sessions: number
  first: { id: string; at: number; build: string | null }
}

export interface Surprise {
  endpoint: string
  path: string
  kind: 'null' | 'type' | 'missing'
  /** What it was here. */
  type?: JsonType
  /** What it is everywhere else. */
  usual: JsonType[]
  /** Of the other sessions that had this field, how many had it like this. */
  alike: number
  others: number
  exchangeId?: string
  /** Where in that answer, with the row it was in. */
  at?: string
}

/** Two sessions agreeing is a coincidence. */
const ENOUGH = 3

const parentOf = (path: string): string | null =>
  path === '' ? null : path.replace(/(\[\]|\{\}|\.[^.[\]{}]+|^[^.[\]{}]+)$/, '')

/** The first place in a body where a learned path has this type. */
function placeOf(body: Json, wanted: Field): string | undefined {
  let place: string | undefined
  const look = (value: Json, path: string, at: string): boolean => {
    if (path === wanted.path && jsonType(value) === wanted.type) {
      place = at
      return true
    }
    // Nothing under here can be it.
    if (path && !wanted.path.startsWith(path)) return false
    if (Array.isArray(value)) return value.slice(0, MAX_ROWS).some((item, i) => look(item, `${path}[]`, `${at}[${i}]`))
    if (value === null || typeof value !== 'object') return false
    return Object.entries(value).some(([name, item]) =>
      isName(name)
        ? look(
            item,
            path ? `${path}.${name}` : name,
            /^[\w$]+$/.test(name) ? (at ? `${at}.${name}` : name) : `${at}[${JSON.stringify(name)}]`,
          )
        : look(item, `${path}{}`, `${at}[${JSON.stringify(name)}]`),
    )
  }
  look(body, '', '')
  return place
}

/**
 * What this session's answers did that the others' did not. `learned` counts this session as
 * well, once it has been learned from: `counted` says whether it has.
 */
export function surprisesIn(
  capsule: Pick<Capsule, 'exchanges'>,
  learned: Learned[],
  counted: boolean,
  limit = 8,
): Surprise[] {
  const own = counted ? 1 : 0
  const surprises: Surprise[] = []
  for (const [endpoint, here] of shapesIn(capsule)) {
    const known = learned.filter(field => field.endpoint === endpoint)
    const at = (path: string) =>
      known.flatMap(field => (field.path === path && field.type !== 'any' ? [{ ...field, type: field.type }] : []))
    const has = new Set(here.map(field => field.path))
    /** The other sessions a field was in, whatever it was. */
    const seenIn = (path: string) =>
      (known.find(field => field.path === path && field.type === 'any')?.sessions ?? 0) - (has.has(path) ? own : 0)

    for (const field of here) {
      const others = seenIn(field.path)
      if (others < ENOUGH) continue
      const alike = (at(field.path).find(entry => entry.type === field.type)?.sessions ?? 0) - own
      // Once in ten is unusual. More often than that it is how this API is.
      if (alike > others * 0.1) continue
      // A list with something in it, and a value under an object: they are already said by their own parent.
      const usual = at(field.path)
        .filter(entry => entry.type !== field.type && entry.sessions > others * 0.1)
        .map(entry => entry.type)
      if (!usual.length) continue
      const call = capsule.exchanges.find(exchange => {
        if (broke(exchange) || endpointOf(exchange) !== endpoint) return false
        const body = parseJson(exchange.resBody)
        return body !== undefined && placeOf(body, field) !== undefined
      })
      surprises.push({
        endpoint,
        path: field.path,
        kind: field.type === 'null' ? 'null' : 'type',
        type: field.type,
        usual,
        alike: Math.max(0, alike),
        others,
        exchangeId: call?.id,
        at: call && placeOf(parseJson(call.resBody) as Json, field),
      })
    }

    for (const path of new Set(known.map(field => field.path))) {
      const parent = parentOf(path)
      if (has.has(path) || parent === null || path.endsWith('[]') || path.endsWith('{}')) continue
      // It can only be missing from something that is here.
      if (!here.some(field => field.path === parent && field.type === 'object')) continue
      const others = seenIn(path)
      const withParent = (at(parent).find(field => field.type === 'object')?.sessions ?? 0) - own
      if (others < ENOUGH || others < withParent) continue
      const call = capsule.exchanges.find(exchange => !broke(exchange) && endpointOf(exchange) === endpoint)
      surprises.push({
        endpoint,
        path,
        kind: 'missing',
        usual: at(path).map(field => field.type),
        alike: 0,
        others,
        exchangeId: call?.id,
        at: call && placeOf(parseJson(call.resBody) as Json, { path: parent, type: 'object' }),
      })
    }
  }
  const weight = { null: 0, missing: 1, type: 2 }
  return surprises
    .sort((a, b) => weight[a.kind] - weight[b.kind] || a.alike / a.others - b.alike / b.others || b.others - a.others)
    .slice(0, limit)
}

/** A row as the server keeps it: when it was first and last seen, counted in sessions of its endpoint. */
export interface Known extends Learned {
  firstNth: number
  lastNth: number
  lastAt: number
}

export interface ApiChange {
  endpoint: string
  path: string
  kind: 'new' | 'type' | 'gone'
  type?: JsonType
  /** What it was until then. */
  before: JsonType[]
  at: number
  /** The session it was first seen in, when something arrived. */
  id?: string
  build?: string | null
  /** How many sessions had this endpoint before it changed. */
  after: number
}

/** Fewer sessions than this without a field is luck. */
const LONG_GONE = 5

/** What this endpoint started or stopped doing, once it was known well enough to say. */
export function changesIn(rows: Known[]): ApiChange[] {
  const any = rows.filter(row => row.type === 'any')
  const typed = rows.filter(row => row.type !== 'any')
  const byPath = new Map(any.map(row => [row.path, row]))
  const changes: ApiChange[] = []
  for (const row of any) {
    const parent = byPath.get(parentOf(row.path) ?? '')
    // The rows of a list say nothing new: the list was empty until then.
    if (row.path === '' || !parent || /(\[\]|\{\})$/.test(row.path)) continue
    const { endpoint, path, first } = row
    const types = typed.filter(entry => entry.path === path).map(entry => entry.type as JsonType)
    const had = typed.find(entry => entry.path === parent.path && entry.type === 'object')
    if (!had) continue
    // What holds it was known without it. If they came together, the one that holds it says so.
    if (row.firstNth > ENOUGH && had.sessions - row.sessions >= ENOUGH && had.firstNth + ENOUGH <= row.firstNth) {
      changes.push({
        endpoint,
        path,
        kind: 'new',
        type: types[0],
        before: [],
        at: first.at,
        id: first.id,
        build: first.build,
        after: row.firstNth - 1,
      })
    }
    if (row.sessions >= ENOUGH && had.lastNth - row.lastNth >= LONG_GONE) {
      changes.push({ endpoint, path, kind: 'gone', before: types, at: row.lastAt, after: row.lastNth })
    }
  }
  for (const row of typed) {
    const field = byPath.get(row.path)
    if (!field || row.firstNth <= ENOUGH || row.firstNth - field.firstNth < ENOUGH) continue
    const before = typed
      .filter(entry => entry.path === row.path && entry.type !== row.type && entry.firstNth < row.firstNth)
      .map(entry => entry.type as JsonType)
    if (!before.length) continue
    changes.push({
      endpoint: row.endpoint,
      path: row.path,
      kind: 'type',
      type: row.type as JsonType,
      before,
      at: row.first.at,
      id: row.first.id,
      build: row.first.build,
      after: row.firstNth - 1,
    })
  }
  return changes.sort((a, b) => b.at - a.at)
}

/** In one sentence. */
export function sayChange({ path, kind, type, before, after }: ApiChange): string {
  const field = `“${path || 'the answer'}”`
  const was = before.map(sayType).join(' or ')
  if (kind === 'new')
    return `${field} is new${type ? `, and is ${sayType(type)}` : ''}. ${after} earlier sessions did not have it.`
  if (kind === 'gone') return `${field} is not sent any more. It was ${was}.`
  return `${field} can now be ${type ? sayType(type) : 'something else'}. In ${after} earlier sessions it was ${was}.`
}

const typeNames: Record<JsonType, string> = {
  null: 'null',
  boolean: 'true or false',
  number: 'a number',
  string: 'text',
  array: 'a list',
  object: 'an object',
}
export const sayType = (type: JsonType): string => typeNames[type]

/** In one sentence, with the count it rests on. */
export function saySurprise({ endpoint, path, kind, type, usual, alike, others }: Surprise): string {
  const was = usual
    .filter(entry => entry !== 'null')
    .map(sayType)
    .join(' or ')
  const field = `“${path || 'the answer'}”`
  const where = `in the answer to ${endpoint}`
  const rest = alike
    ? `Only ${alike} of ${others} other sessions had that.`
    : `None of ${others} other sessions had that.`
  if (kind === 'missing') return `${field} was not ${where}. All ${others} other sessions had it, as ${was || 'null'}.`
  return `${field} was ${type ? sayType(type) : 'different'} ${where}, where it is ${was || 'something else'}. ${rest}`
}

/** The type of everything learned about one endpoint, for somebody who has to write one. */
export function learnedType(fields: Pick<Learned, 'path' | 'type' | 'sessions'>[], name = 'Response'): string {
  const byPath = new Map<string, { type: JsonType; sessions: number }[]>()
  const present = new Map<string, number>()
  for (const { path, type, sessions } of fields) {
    if (type === 'any') present.set(path, sessions)
    else byPath.set(path, [...(byPath.get(path) ?? []), { type, sessions }])
  }
  const childrenOf = (path: string) =>
    [...byPath.keys()].filter(other => other !== path && parentOf(other) === path && !/(\[\]|\{\})$/.test(other))
  const print = (path: string, indent: string): string => {
    const types = byPath.get(path) ?? []
    const parts = types
      .map(({ type, sessions }) => {
        if (type === 'array') {
          const item = byPath.has(`${path}[]`) ? print(`${path}[]`, indent) : 'unknown'
          return / \| |^\{/.test(item) ? `(${item})[]` : `${item}[]`
        }
        if (type !== 'object') return type
        if (byPath.has(`${path}{}`)) return `Record<string, ${print(`${path}{}`, indent)}>`
        const inner = `${indent}  `
        const lines = childrenOf(path).map(child => {
          const key = child.slice(path.length).replace(/^\./, '')
          const seen = present.get(child) ?? 0
          const word = /^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key)
          return `${inner}${word}${seen < sessions ? '?' : ''}: ${print(child, inner)}`
        })
        return lines.length ? `{\n${lines.join('\n')}\n${indent}}` : 'Record<string, unknown>'
      })
      // `null` reads last, as everybody writes it.
      .sort((a, b) => Number(a === 'null') - Number(b === 'null'))
    return parts.join(' | ') || 'unknown'
  }
  return `export type ${name} = ${print('', '')}\n`
}
