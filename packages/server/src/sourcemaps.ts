import path from 'node:path'
import { originalPositionFor, TraceMap } from '@jridgewell/trace-mapping'
import type { Capsule } from '@playbug/core'
import type { BlobStore } from './blobs.js'

/**
 * `index-B4f2.js:1:48213` tells a developer nothing. Given the build's source
 * maps it becomes `src/checkout/pay.ts:88:12`, which is the difference between
 * reading a session and guessing at one.
 *
 * Maps live on disk rather than in SQLite: they are megabytes each, they are
 * written once per deploy, and nothing queries them.
 */

/** Frames Chrome, Firefox and Safari all produce, with or without a function name. */
const FRAME = /^(\s*)(?:at\s+)?(?:(.*?)\s+\()?((?:https?:\/\/|\/|file:\/\/)[^\s)]+?):(\d+):(\d+)\)?\s*$/

export interface Frame {
  indent: string
  fn: string
  file: string
  line: number
  column: number
}

export function parseFrame(text: string): Frame | null {
  const match = FRAME.exec(text)
  if (!match) return null
  const [, indent = '', fn = '', file = '', line = '0', column = '0'] = match
  return { indent, fn, file, line: Number(line), column: Number(column) }
}

/** A build id is a path segment; anything that could climb out of the store is not one. */
export const isBuildId = (build: string): boolean => /^[\w.@+-]{1,80}$/.test(build)

/** Bundlers name maps after the file, so the basename is the whole lookup. */
const basename = (url: string): string => {
  try {
    return path.posix.basename(new URL(url).pathname)
  } catch {
    return path.posix.basename(url.split('?')[0] ?? url)
  }
}

const PREFIX = 'sourcemaps/'

export class SourceMaps {
  /** Parsed maps are expensive and immutable; a build is uploaded once. */
  private cache = new Map<string, TraceMap | null>()

  constructor(private blobs: BlobStore) {}

  // Basename only. `name` arrives from a URL, and `../../etc/passwd` is a name.
  private keyFor = (build: string, name: string): string => `${PREFIX}${build}/${path.posix.basename(name)}`

  async put(build: string, name: string, body: string): Promise<void> {
    JSON.parse(body) as unknown // Reject a truncated upload now, not at read time.
    await this.blobs.put(this.keyFor(build, name), Buffer.from(body))
    this.forget(build)
  }

  async remove(build: string): Promise<void> {
    for (const blob of await this.blobs.list(`${PREFIX}${build}/`)) await this.blobs.remove(blob.key)
    this.forget(build)
  }

  private forget(build: string): void {
    for (const key of this.cache.keys()) if (key.startsWith(`${build}/`)) this.cache.delete(key)
  }

  /** Which builds have maps, for the settings screen. */
  async builds(): Promise<{ build: string; files: number; bytes: number }[]> {
    const builds = new Map<string, { build: string; files: number; bytes: number }>()
    for (const blob of await this.blobs.list(PREFIX)) {
      const build = blob.key.slice(PREFIX.length).split('/')[0] ?? ''
      const entry = builds.get(build) ?? { build, files: 0, bytes: 0 }
      entry.files++
      entry.bytes += blob.bytes
      builds.set(build, entry)
    }
    return [...builds.values()].sort((a, b) => a.build.localeCompare(b.build))
  }

  private async load(build: string, name: string): Promise<TraceMap | null> {
    const key = `${build}/${name}`
    const cached = this.cache.get(key)
    if (cached !== undefined) return cached
    let map: TraceMap | null = null
    try {
      // Both conventions: some bundlers upload `index.js.map`, some `index.map`.
      for (const candidate of [`${name}.map`, name.replace(/\.[^.]+$/, '.map'), name]) {
        const body = await this.blobs.get(this.keyFor(build, candidate))
        if (!body) continue
        map = new TraceMap(JSON.parse(Buffer.from(body).toString('utf8')))
        break
      }
    } catch (error) {
      // The stack is shown unmapped, and not remembered: storage may be back in a moment.
      console.warn(`[playbug] source map ${key} could not be read:`, error)
      return null
    }
    this.cache.set(key, map)
    return map
  }

  /**
   * Rewrites the frames it can and leaves the rest exactly as they were — a
   * half-mapped stack is still more useful than a raw one, and a frame from a
   * dependency that shipped no map should stay readable.
   */
  async resolve(build: string, stack: string): Promise<{ stack: string; mapped: number }> {
    let mapped = 0
    const rewrite = async (line: string): Promise<string> => {
      const frame = parseFrame(line)
      if (!frame) return line
      const map = await this.load(build, basename(frame.file))
      if (!map) return line
      const position = originalPositionFor(map, { line: frame.line, column: frame.column })
      if (!position.source) return line
      mapped++
      const where = `${position.source.replace(/^(\.\.\/)+/, '')}:${position.line}:${position.column}`
      const fn = position.name || frame.fn
      return `${frame.indent}at ${fn ? `${fn} (${where})` : where}`
    }
    const lines: string[] = []
    for (const line of stack.split('\n')) lines.push(await rewrite(line))
    return { stack: lines.join('\n'), mapped }
  }

  /** The console lines of a session whose stack could be mapped, by index. */
  async stacksOf(capsule: Pick<Capsule, 'environment' | 'logs'>): Promise<Map<number, string>> {
    const stacks = new Map<number, string>()
    const { build } = capsule.environment
    if (!build || !isBuildId(build)) return stacks
    for (const [index, log] of capsule.logs.entries()) {
      if (!log.stack) continue
      const resolved = await this.resolve(build, log.stack)
      if (resolved.mapped) stacks.set(index, resolved.stack)
    }
    return stacks
  }
}
