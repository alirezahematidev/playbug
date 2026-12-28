/**
 * Reading JSON bodies as data: what shape one has, and how two differ.
 *
 * Everything here works on text a page received, so nothing may throw on it, and nothing
 * may walk forever: a body is often megabytes, and this runs while somebody waits.
 */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

export function parseJson(text: string | undefined): Json | undefined {
  if (!text) return undefined
  const start = text.trimStart()[0]
  if (start === undefined || !'{["-0123456789tfn'.includes(start)) return undefined
  try {
    return JSON.parse(text) as Json
  } catch {
    return undefined
  }
}

export type JsonType = 'null' | 'boolean' | 'number' | 'string' | 'array' | 'object'
export const jsonType = (value: Json): JsonType =>
  value === null ? 'null' : Array.isArray(value) ? 'array' : (typeof value as JsonType)

const isObject = (value: Json | undefined): value is { [key: string]: Json } =>
  value !== undefined && value !== null && typeof value === 'object' && !Array.isArray(value)

/** `cart.items[2].price`, and `["odd key"]` for a name that is not one. */
export const childPath = (parent: string, key: string | number): string =>
  typeof key === 'number'
    ? `${parent}[${key}]`
    : /^[A-Za-z_$][\w$]*$/.test(key)
      ? parent
        ? `${parent}.${key}`
        : key
      : `${parent}[${JSON.stringify(key)}]`

export interface JsonChange {
  path: string
  /** `missing` was there before and is not now. `null` had a value. `type` is a different kind of thing. */
  kind: 'missing' | 'added' | 'null' | 'type' | 'value'
  before?: Json
  after?: Json
}

const MAX_NODES = 50_000

/**
 * What is different about `after`. Lists are compared item by item, and one that only got
 * longer or shorter is one change, not a page of them.
 */
export function diffJson(before: Json, after: Json, limit = 200): JsonChange[] {
  const changes: JsonChange[] = []
  let nodes = 0
  const walk = (a: Json, b: Json, path: string) => {
    if (changes.length >= limit || ++nodes > MAX_NODES) return
    const [from, to] = [jsonType(a), jsonType(b)]
    if (from !== to) {
      changes.push({ path, kind: to === 'null' ? 'null' : from === 'null' ? 'value' : 'type', before: a, after: b })
    } else if (Array.isArray(a) && Array.isArray(b)) {
      for (let i = 0; i < Math.min(a.length, b.length); i++) walk(a[i] as Json, b[i] as Json, childPath(path, i))
      if (a.length !== b.length) {
        changes.push({ path: childPath(path, 'length'), kind: 'value', before: a.length, after: b.length })
      }
    } else if (isObject(a) && isObject(b)) {
      for (const [key, value] of Object.entries(a)) {
        if (key in b) walk(value, b[key] as Json, childPath(path, key))
        else changes.push({ path: childPath(path, key), kind: 'missing', before: value })
      }
      for (const [key, value] of Object.entries(b)) {
        if (!(key in a)) changes.push({ path: childPath(path, key), kind: 'added', after: value })
      }
    } else if (a !== b) {
      changes.push({ path, kind: 'value', before: a, after: b })
    }
  }
  walk(before, after, '')
  return changes.slice(0, limit)
}

/** The differences that break code, without the ones that are only another day's data. */
export const shapeChanges = (changes: JsonChange[]): JsonChange[] =>
  changes.filter(change => change.kind === 'missing' || change.kind === 'null' || change.kind === 'type')

/** Every place a value sits, breadth first, so the shallowest answer to a question is found first. */
export function* walkJson(root: Json): Generator<{ path: string; value: Json; parent?: Json; key?: string | number }> {
  const queue: { path: string; value: Json; parent?: Json; key?: string | number }[] = [{ path: '', value: root }]
  for (let i = 0; i < queue.length && i < MAX_NODES; i++) {
    const entry = queue[i] as (typeof queue)[number]
    yield entry
    const { value, path } = entry
    if (Array.isArray(value)) {
      value.forEach((item, key) => queue.push({ path: childPath(path, key), value: item, parent: value, key }))
    } else if (isObject(value)) {
      for (const [key, item] of Object.entries(value))
        queue.push({ path: childPath(path, key), value: item, parent: value, key })
    }
  }
}

/** A value short enough to sit in a sentence. */
export function brief(value: Json | undefined, max = 60): string {
  if (value === undefined) return 'nothing'
  if (Array.isArray(value)) return `a list of ${value.length}`
  const text = JSON.stringify(value)
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

// ── types ─────────────────────────────────────────────────────────────────────

interface Shape {
  types: Set<JsonType>
  /** Each field, and in how many of the objects it was present. */
  fields: Map<string, { shape: Shape; seen: number }>
  objects: number
  items?: Shape
}
const emptyShape = (): Shape => ({ types: new Set(), fields: new Map(), objects: 0 })

function learn(shape: Shape, value: Json): void {
  shape.types.add(jsonType(value))
  if (Array.isArray(value)) {
    shape.items ??= emptyShape()
    // Two hundred rows say as much about a list as ten thousand do.
    for (const item of value.slice(0, 200)) learn(shape.items, item)
  } else if (isObject(value)) {
    shape.objects++
    for (const [key, item] of Object.entries(value)) {
      const field = shape.fields.get(key) ?? { shape: emptyShape(), seen: 0 }
      field.seen++
      learn(field.shape, item)
      shape.fields.set(key, field)
    }
  }
}

function print(shape: Shape, indent: string): string {
  const parts: string[] = []
  for (const type of ['string', 'number', 'boolean'] as const) if (shape.types.has(type)) parts.push(type)
  if (shape.types.has('object')) {
    const inner = `${indent}  `
    const fields = [...shape.fields].map(([name, field]) => {
      const key = /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name)
      return `${inner}${key}${field.seen < shape.objects ? '?' : ''}: ${print(field.shape, inner)}`
    })
    parts.push(fields.length ? `{\n${fields.join('\n')}\n${indent}}` : 'Record<string, unknown>')
  }
  if (shape.types.has('array')) {
    const item = shape.items?.types.size ? print(shape.items, indent) : 'unknown'
    parts.push(/ \| |^\{/.test(item) ? `(${item})[]` : `${item}[]`)
  }
  if (shape.types.has('null')) parts.push('null')
  return parts.join(' | ') || 'unknown'
}

/** The type of one or more answers from the same endpoint. More answers make a truer type. */
export function toTypeScript(values: Json[], name = 'Response'): string {
  const shape = emptyShape()
  for (const value of values) learn(shape, value)
  return `export type ${name} = ${print(shape, '')}\n`
}
