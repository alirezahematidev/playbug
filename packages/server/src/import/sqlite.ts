import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { type Capsule, capsuleSchema } from '@playbug/core'
import type { Services } from '../services.js'

export interface SqliteImport {
  found: number
  imported: number
  /** Already here from an earlier run. */
  skipped: number
  comments: number
  failed: { id: string; reason: string }[]
}

type Row = Record<string, unknown>

/**
 * Sessions out of the SQLite file every version before this one kept.
 *
 * Opened read-only and never written, so it is still there to go back to. Safe to run
 * again: a session already here is left exactly as people have changed it since.
 */
export async function importSqlite(services: Services, file: string): Promise<SqliteImport> {
  if (!existsSync(file)) throw new Error(`There is no file at ${file}`)
  // esbuild rewrites a plain `node:sqlite` import to a package that does not exist.
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const result: SqliteImport = { found: 0, imported: 0, skipped: 0, comments: 0, failed: [] }
    const { store } = services
    const ids = (db.prepare('select id from capsules order by created_at').all() as Row[]).map(row => String(row.id))
    result.found = ids.length
    const here = await store.have(ids)
    const read = db.prepare('select * from capsules where id = ?')
    const discussion = db.prepare('select * from comments where capsule_id = ? order by created_at, id')

    for (const id of ids) {
      if (here.has(id)) {
        result.skipped++
        continue
      }
      try {
        const capsule = toCapsule(read.get(id) as Row)
        const placed = await services.projects.place(capsule.environment.url)
        await store.insert(capsule, {
          projectId: placed?.project.id ?? null,
          deployment: placed?.site.environment ?? null,
          reporterId: null,
        })
        for (const comment of discussion.all(id) as Row[]) {
          await store.addComment(
            id,
            { id: null, name: String(comment.author) },
            String(comment.body),
            Number(comment.created_at),
          )
          result.comments++
        }
        result.imported++
      } catch (error) {
        // Named, and the rest carry on: one session that does not parse is not a
        // reason to leave the others behind.
        result.failed.push({ id, reason: (error as Error).message.slice(0, 300) })
      }
    }
    return result
  } finally {
    db.close()
  }
}

const parse = (value: unknown): unknown =>
  value === null || value === undefined ? undefined : JSON.parse(String(value))

function toCapsule(row: Row): Capsule {
  const parsed = capsuleSchema.safeParse({
    ...(parse(row.payload) as object),
    id: row.id,
    createdAt: row.created_at,
    title: row.title,
    note: row.note,
    reporter: row.reporter,
    severity: row.severity,
    status: row.status,
    tags: parse(row.tags),
    environment: parse(row.environment),
    redacted: parse(row.redacted),
    errorCount: row.error_count,
    durationMs: row.duration_ms,
    jira: parse(row.jira) ?? null,
  })
  if (parsed.success) return parsed.data
  const issue = parsed.error.issues[0]
  throw new Error(`${issue?.path.join('.')}: ${issue?.message}`)
}
