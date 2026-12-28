import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { type Capsule, capsuleSchema, projectInputSchema } from '@playbug/core'
import { createApp } from './app.js'
import { type BlobStore, FsBlobs } from './blobs.js'
import { Store } from './db.js'
import { createServices } from './services.js'
import { migrate, openPglite, overPglite, type Sql } from './sql.js'

let scratch: string | undefined
let folders = 0

/** A folder nobody else is using. */
export function testBlobs(): BlobStore {
  if (!scratch) {
    const dir = mkdtempSync(path.join(tmpdir(), 'playbug-blobs-'))
    process.once('exit', () => rmSync(dir, { recursive: true, force: true }))
    scratch = dir
  }
  return new FsBlobs(path.join(scratch, String(folders++)))
}

let snapshot: Promise<Blob> | undefined

/**
 * An embedded database with the migrations already in it. Starting one from
 * nothing costs half a second of initdb and starting it from a snapshot a tenth
 * of that, and a suite that starts one per test pays the difference every time.
 */
async function migrated(): Promise<Sql> {
  snapshot ??= (async () => {
    const db = await openPglite()
    await migrate(overPglite(db))
    const dump = await db.dumpDataDir('none')
    await db.close()
    return dump
  })()
  return overPglite(await openPglite('', await snapshot))
}

/** One in memory, with nothing in it. */
export const testSql = async (): Promise<Sql> => overPglite(await openPglite())

/** The real store on scratch storage. Tests only. */
export async function testStore(blobs = testBlobs(), sql?: Sql): Promise<Store> {
  const database = sql ?? (await migrated())
  await migrate(database)
  return new Store(database, blobs)
}

/** This machine's own address on the network it is on. */
const MACHINE = '192.168.1.20'
export const TEST_URL = 'http://playbug.test'

/** The whole server on scratch storage, with one project listing `shop.example`. Tests only. */
export async function testServer({ publicUrlDefaulted = false, blobs = testBlobs() } = {}) {
  const sql = await migrated()
  const services = createServices({
    sql,
    blobs,
    secretKey: 'a-test-key-that-is-long-enough-to-use',
    publicUrlDefaulted,
    publicUrl: TEST_URL,
  })
  const app = createApp({ services, agentPath: '/dev/null', dashboardDir: null })
  const project = await services.projects.create(
    projectInputSchema.parse({
      key: 'SHOP',
      name: 'Shop',
      sites: [
        { pattern: 'staging.shop.example', environment: 'staging' },
        { pattern: '*.shop.example', environment: 'production' },
      ],
    }),
  )

  /** Asks from `from`, with the address a browser there would have in front of it. */
  const asking =
    (from: string, base: Record<string, string>) =>
    async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
      const response = await app.request(
        `/api${url}`,
        {
          method,
          headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...base, ...headers },
          body: body === undefined ? undefined : JSON.stringify(body),
        },
        { incoming: { socket: { remoteAddress: from, localAddress: MACHINE } } },
      )
      const text = await response.text()
      // Read as `any` on purpose: these are the answers a client gets off the wire.
      // oxlint-disable-next-line typescript/no-explicit-any -- a test asserts the shape itself
      let json: any = text
      try {
        json = JSON.parse(text)
      } catch {
        // Not JSON, which is itself something a test can assert.
      }
      return { status: response.status, json, headers: response.headers }
    }

  /** Whoever is at the machine Playbug runs on. */
  const owner = { user: await services.people.owner('owner'), ask: asking('127.0.0.1', { host: 'localhost:4477' }) }

  /** Somebody on another machine of the same network, who gave this name. */
  const person = async (name: string) => {
    const user = await services.people.named(name)
    if (!user) throw new Error(`${name} is what the owner is called`)
    return {
      user,
      ask: asking('192.168.1.77', { host: new URL(TEST_URL).host, 'x-playbug-name': encodeURIComponent(name) }),
    }
  }

  return {
    app,
    services,
    project,
    owner,
    person,
    /** Somebody on another machine who has not said who they are. */
    ask: asking('192.168.1.78', { host: new URL(TEST_URL).host }),
  }
}

let minted = 0

/** A session as a recorder sends it, with one failed request and one console error. */
export function testCapsule(patch: Partial<Capsule> & { url?: string } = {}): Capsule {
  const { url = 'https://staging.shop.example/cart?step=2', ...rest } = patch
  return capsuleSchema.parse({
    id: `test${String(++minted).padStart(6, '0')}`,
    createdAt: Date.now() - 60_000,
    title: 'Cart empties itself',
    severity: 'major',
    environment: { url, route: '/cart', viewport: { w: 1280, h: 800, dpr: 2 }, userAgent: 'test', build: 'b41' },
    exchanges: [
      {
        id: 'e1',
        t: 10,
        method: 'POST',
        url: 'https://staging.shop.example/api/checkout',
        status: 500,
        reqHeaders: {},
        resHeaders: {},
        resBody: '{"message":"stock service unavailable"}',
        duration: 120,
      },
    ],
    logs: [{ t: 12, level: 'error', text: 'TypeError: cart is undefined' }],
    errorCount: 1,
    durationMs: 4_000,
    ...rest,
  })
}
