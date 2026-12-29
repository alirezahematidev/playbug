import { existsSync } from 'node:fs'
import { userInfo } from 'node:os'
import path from 'node:path'
import { serve } from '@hono/node-server'
import { createApp } from './app.js'
import { FsBlobs } from './blobs.js'
import { syncLinks } from './links.js'
import { createServices, type Services } from './services.js'
import { connect, migrate } from './sql.js'

export { type Api, createApp } from './app.js'
export { Store } from './db.js'
export { exportAll } from './export.js'
export { importJira, type JiraImport } from './import/run-jira.js'
export { importSqlite, type SqliteImport } from './import/sqlite.js'
export { createServices, type Services } from './services.js'
export { connect, migrate } from './sql.js'

export interface OpenOptions {
  /** Everything Playbug keeps: the database, the recordings and the key. */
  dir: string
  secretKey: string
  /** The address other people open. Without one, links point at this machine. */
  publicUrl?: string
  /** The same by this machine's name, which does not open on every network. */
  namedUrl?: string | null
  port?: number
}

export interface StartOptions extends OpenOptions {
  host?: string
  agentPath: string
  dashboardDir?: string | null
  /** The unpacked extension on this machine, for a browser on this machine to load. */
  extensionDir?: string | null
}

export interface RunningServer {
  services: Services
  close: () => Promise<void>
}

/** What the owner is called until they say otherwise. */
function machineUser(): string | undefined {
  // Throws where the system has no name for the user, such as a container with a made-up uid.
  try {
    return userInfo().username || undefined
  } catch {
    return undefined
  }
}

/** Opens the storage and brings the schema up to date. What both the server and the import tools start with. */
export async function openServices({
  dir,
  secretKey,
  publicUrl,
  namedUrl = null,
  port = 4477,
}: OpenOptions): Promise<Services> {
  const sql = await connect(path.join(dir, 'pg'))
  const applied = await migrate(sql)
  if (applied.length) console.log(`  database migrated: ${applied.join(', ')}`)
  const services = createServices({
    sql,
    blobs: new FsBlobs(path.join(dir, 'blobs')),
    secretKey,
    publicUrl: (publicUrl ?? `http://localhost:${port}`).replace(/\/+$/, ''),
    publicUrlDefaulted: !publicUrl,
    namedUrl,
  })
  await services.people.owner(machineUser())
  // Now, not on the first upload: a folder that cannot be read otherwise starts a server
  // that looks healthy and loses the first session anybody sends it.
  await services.store.ready()
  return services
}

/** Runs now and then on a timer. A failure is logged: unhandled, it would take the server down. */
function every(ms: number, what: string, work: () => Promise<unknown>, firstAfter?: number): () => void {
  let running = false
  const run = async () => {
    // A slow Jira must not end up with five of these at once.
    if (running) return
    running = true
    try {
      await work()
    } catch (error) {
      console.error(`[playbug] ${what} failed:`, error)
    } finally {
      running = false
    }
  }
  const timers = [setInterval(() => void run(), ms)]
  if (firstAfter !== undefined) timers.push(setTimeout(() => void run(), firstAfter))
  // Never the reason the process stays alive.
  for (const timer of timers) timer.unref()
  return () => {
    for (const timer of timers) clearInterval(timer)
  }
}

export async function startServer(options: StartOptions): Promise<RunningServer> {
  const port = options.port ?? 4477
  const services = await openServices({ ...options, port })
  const { store } = services

  const sweep = async () => {
    const days = (await store.settings()).retentionDays
    const removed = await store.purge(days)
    if (removed) console.log(`[playbug] retention: removed ${removed} session${removed === 1 ? '' : 's'} over ${days}d`)
    const orphans = await store.sweepOrphans()
    if (orphans) console.log(`[playbug] removed ${orphans} recording${orphans === 1 ? '' : 's'} no session points at`)
  }
  const timers = [
    // Retention is measured in days, so nothing here is urgent.
    every(12 * 3_600_000, 'the retention sweep', sweep, 1_000),
    every(60_000, 'retrying tickets', () => services.filing.retryDue(), 5_000),
    // Sessions from before the last version, or imported. Nothing to do once they have all been read.
    every(10 * 60_000, 'learning from older sessions', () => services.shapes.catchUp(), 3_000),
    every(5 * 60_000, 'the jira status sync', () => syncLinks(services.links), 10_000),
  ]

  const { dashboardDir } = options
  const app = createApp({
    services,
    agentPath: options.agentPath,
    dashboardDir: dashboardDir && existsSync(path.join(dashboardDir, 'index.html')) ? dashboardDir : null,
    extensionDir: options.extensionDir ?? null,
  })
  const server = serve({ fetch: app.fetch, port, hostname: options.host ?? '127.0.0.1' })
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve)
    server.once('error', reject)
  })

  return {
    services,
    /** Stops accepting connections, drains in-flight requests, then closes the database. */
    close: () =>
      new Promise<void>(resolve => {
        for (const stop of timers) stop()
        server.close(() => {
          void services.sql
            .close()
            .catch((error: unknown) => console.error('[playbug] the database did not close cleanly:', error))
            .then(resolve)
        })
      }),
  }
}
