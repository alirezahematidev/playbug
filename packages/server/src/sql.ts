import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PGlite } from '@electric-sql/pglite'

export type Param = string | number | boolean | null | string[]
export type Row = Record<string, unknown>

/**
 * The little of PGlite this server uses. PGlite is Postgres inside this process, over a folder
 * of files, so nobody has a database to install.
 *
 * JSON goes in as text and is cast in the statement (`$1::text::jsonb`). A string bound straight
 * to a jsonb parameter is taken for JSON already, or encoded twice, depending on what it holds.
 */
export interface Sql {
  query<T extends Row = Row>(text: string, params?: Param[]): Promise<T[]>
  /** Several statements, no parameters. Migrations only. */
  exec(text: string): Promise<void>
  /** Rolled back if `work` throws. */
  transaction<T>(work: (sql: Omit<Sql, 'transaction' | 'close'>) => Promise<T>): Promise<T>
  close(): Promise<void>
}

/** The database in that folder, made if there is none. With no folder, one in memory. */
export const connect = async (dir = ''): Promise<Sql> => overPglite(await openPglite(dir))

export async function openPglite(dir = '', loadDataDir?: Blob): Promise<PGlite> {
  const [{ PGlite }, { pg_trgm }] = await Promise.all([
    import('@electric-sql/pglite'),
    import('@electric-sql/pglite/contrib/pg_trgm'),
  ])
  return PGlite.create({ dataDir: dir || undefined, loadDataDir, extensions: { pg_trgm } })
}

/** Exported for the tests, which start theirs from a snapshot. */
export function overPglite(db: PGlite): Sql {
  return {
    query: async <T extends Row>(text: string, params: Param[] = []) => (await db.query<T>(text, params)).rows,
    exec: async text => void (await db.exec(text)),
    transaction: <T>(work: Parameters<Sql['transaction']>[0]) =>
      db.transaction(tx =>
        work({
          query: async <R extends Row>(text: string, params: Param[] = []) => (await tx.query<R>(text, params)).rows,
          exec: async text => void (await tx.exec(text)),
        }),
      ) as Promise<T>,
    close: () => db.close(),
  }
}

/** Beside `src`, `dist` and the CLI's own `dist` alike, so one relative path serves all three. */
const MIGRATIONS = fileURLToPath(new URL('../migrations/', import.meta.url))

/** Applies what has not been applied, in order, all or nothing. */
export async function migrate(sql: Sql, dir = MIGRATIONS): Promise<string[]> {
  const files = readdirSync(dir)
    .filter(name => /^\d{4}_.+\.sql$/.test(name))
    .sort()
  if (!files.length) throw new Error(`No migrations in ${dir}`)

  return sql.transaction(async tx => {
    await tx.exec('create table if not exists schema_migrations (name text primary key, applied_at bigint not null)')
    const done = new Set((await tx.query('select name from schema_migrations')).map(row => String(row.name)))
    const applied: string[] = []
    for (const name of files.filter(file => !done.has(file))) {
      await tx.exec(readFileSync(path.join(dir, name), 'utf8'))
      await tx.query('insert into schema_migrations (name, applied_at) values ($1, $2)', [name, Date.now()])
      applied.push(name)
    }
    return applied
  })
}
