import { childPath, type Json, jsonType } from '@playbug/core'

/** One line of a JSON tree. Flat, so a keyboard, a search and a scroll position all mean a row number. */
export interface JsonRow {
  path: string
  /** Absent on the root, and on an item of a list it is the index. */
  name?: string | number
  value: Json
  depth: number
  /** Set on a list or an object with something in it. */
  children?: number
  open?: boolean
  /** Stands for the rest of a long list. */
  hidden?: number
}

type Entry = { key: string | number; value: Json }
const entriesOf = (value: Json): Entry[] =>
  Array.isArray(value)
    ? value.map((item, key) => ({ key, value: item }))
    : value !== null && typeof value === 'object'
      ? Object.entries(value).map(([key, item]) => ({ key, value: item }))
      : []

/** How much of one list is worth drawing before somebody asks for the rest. */
export const PAGE = 100

export function rowsOf(root: Json, open: ReadonlySet<string>, shown: ReadonlyMap<string, number>): JsonRow[] {
  const rows: JsonRow[] = []
  const walk = (value: Json, path: string, depth: number, name?: string | number) => {
    const entries = entriesOf(value)
    const isOpen = entries.length > 0 && open.has(path)
    rows.push({ path, name, value, depth, ...(entries.length ? { children: entries.length, open: isOpen } : {}) })
    if (!isOpen) return
    const limit = shown.get(path) ?? PAGE
    for (const entry of entries.slice(0, limit)) walk(entry.value, childPath(path, entry.key), depth + 1, entry.key)
    if (entries.length > limit) {
      rows.push({ path: `${path}…`, value: null, depth: depth + 1, hidden: entries.length - limit })
    }
  }
  walk(root, '', 0)
  return rows
}

/** The outermost levels, until a screenful is open. */
export function openAtFirst(root: Json, room = 120): Set<string> {
  const open = new Set<string>()
  let rows = 1
  let level = [{ value: root, path: '' }]
  while (level.length) {
    const next: typeof level = []
    for (const { value, path } of level) {
      const entries = entriesOf(value)
      if (!entries.length) continue
      const cost = Math.min(entries.length, PAGE)
      if (path !== '' && rows + cost > room) continue
      rows += cost
      open.add(path)
      for (const entry of entries.slice(0, PAGE)) {
        next.push({ value: entry.value, path: childPath(path, entry.key) })
      }
    }
    level = next
  }
  return open
}

/** Everything around a place, so that it can be seen. Reads the value: a path is not cut up as text. */
export function openTo(root: Json, target: string): { open: string[]; shown: Map<string, number> } | null {
  const shown = new Map<string, number>()
  const walk = (value: Json, path: string): string[] | null => {
    if (path === target) return []
    for (const [index, entry] of entriesOf(value).entries()) {
      const below = childPath(path, entry.key)
      const next = target.charAt(below.length)
      if (!target.startsWith(below) || (next && !'.['.includes(next))) continue
      const rest = walk(entry.value, below)
      if (!rest) continue
      if (index >= PAGE) shown.set(path, index + PAGE)
      return [path, ...rest]
    }
    return null
  }
  const open = walk(root, '')
  return open && { open, shown }
}

/** The first few hundred places a word is, as a name or as a value. */
export function searchJson(root: Json, text: string, limit = 500): string[] {
  const needle = text.toLowerCase()
  const found: string[] = []
  const walk = (value: Json, path: string, name?: string | number) => {
    if (found.length >= limit) return
    const kind = jsonType(value)
    const isLeaf = kind !== 'object' && kind !== 'array'
    if (
      (typeof name === 'string' && name.toLowerCase().includes(needle)) ||
      (isLeaf && String(value).toLowerCase().includes(needle))
    ) {
      found.push(path)
    }
    for (const entry of entriesOf(value)) walk(entry.value, childPath(path, entry.key), entry.key)
  }
  walk(root, '')
  return found
}
