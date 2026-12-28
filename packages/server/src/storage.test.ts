import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { type Capsule, capsuleSchema } from '@playbug/core'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { BlobStore } from './blobs.js'
import { migrate } from './sql.js'
import { testBlobs, testSql, testStore } from './testing.js'

const blobs = testBlobs()
const sql = await testSql()
const store = await testStore(blobs, sql)
afterAll(() => store.close())

const environment = { url: 'https://s/x', route: '/x', viewport: { w: 1, h: 1, dpr: 1 }, userAgent: 'x' }
const session = (id: string, extra: object = {}): Capsule =>
  capsuleSchema.parse({ id, createdAt: Date.now(), title: id, environment, ...extra })
const keyOf = async (id: string) =>
  String((await sql.query('select blob_key from capsules where id = $1', [id]))[0]?.blob_key)

describe('storing a session', () => {
  it('brings back every heavy field, not only the ones the list shows', async () => {
    const full = session('full01', {
      exchanges: [
        {
          id: 'e',
          t: 1,
          method: 'GET',
          url: '/a',
          status: 500,
          reqHeaders: {},
          resHeaders: {},
          resBody: 'سلام',
          duration: 2,
        },
      ],
      logs: [{ t: 1, level: 'error', text: 'boom' }],
      actions: [{ t: 1, kind: 'click', target: 'button' }],
      domEvents: [{ type: 3, timestamp: 1 }],
      shots: [{ id: 's', t: 1, image: 'data:image/png;base64,AA', w: 1, h: 1 }],
      untracked: [{ kind: 'serviceworker', url: '/sw.js', count: 2 }],
      frames: [{ t: 1, c: 'c', transport: 'websocket', url: 'ws://x', kind: 'in', data: 'hi' }],
      observed: [{ t: -5, url: '/b', status: 200, duration: 1 }],
      tags: ['smoke'],
      redacted: ['authorization'],
      errorCount: 1,
    })
    await store.insert(full)
    const back = await store.get('full01')
    expect(back).toMatchObject({ ...full, failedRequests: 1 })
  })

  it('stores text Postgres would refuse, rather than losing the session', async () => {
    const nul = String.fromCharCode(0)
    const half = '😀'.slice(0, 1)
    await store.insert(
      session('odd001', {
        title: `bad${nul}title${half}`,
        note: `a${nul}b`,
        tags: [`t${nul}`],
        environment: { ...environment, route: `/x${nul}`, url: `https://s/${half}` },
        logs: [{ t: 1, level: 'log', text: `binary ${nul} here` }],
      }),
    )
    const back = await store.get('odd001')
    expect(back?.title).toBe('badtitle\uFFFD')
    expect(back?.note).toBe('ab')
    // The recording itself is not in Postgres, so it is kept exactly as it was.
    expect(back?.logs[0]?.text).toBe(`binary ${nul} here`)
  })

  it('takes fractional times, which a page clock produces', async () => {
    await store.insert(session('frac01', { createdAt: 1_700_000_000_000.7, durationMs: 12.4 }))
    expect((await store.summary('frac01'))?.durationMs).toBe(12)
  })

  it('keeps the discussion when the same session is uploaded twice, and only one recording', async () => {
    await store.insert(session('twice1'))
    await store.addComment('twice1', { id: null, name: 'sara' }, 'seen it too')
    const first = await keyOf('twice1')
    await store.insert(session('twice1', { title: 'again' }))
    // A retry must not undo a rename, or anything else done here since.
    expect((await store.summary('twice1'))?.title).toBe('twice1')
    expect((await store.comments('twice1')).map(comment => comment.body)).toEqual(['seen it too'])
    expect(await blobs.get(first)).toBeNull()
    expect(await blobs.get(await keyOf('twice1'))).not.toBeNull()
  })

  it('says a recording is missing instead of opening an empty session', async () => {
    await store.insert(session('gone01'))
    await blobs.remove(await keyOf('gone01'))
    await expect(store.get('gone01')).rejects.toThrow('missing from object storage')
    expect((await store.list({ search: 'gone01' })).total).toBe(1)
  })

  it('leaves no row when the recording could not be written', async () => {
    const full: BlobStore = { ...blobs, put: () => Promise.reject(new Error('disk full')) }
    const failing = await testStore(full, sql)
    await expect(failing.insert(session('nodisk'))).rejects.toThrow('disk full')
    expect(await store.summary('nodisk')).toBeNull()
  })
})

describe('deleting', () => {
  it('takes the recording with the row, and answers honestly the second time', async () => {
    await store.insert(session('del001'))
    const key = await keyOf('del001')
    expect(await store.remove('del001')).toBe(true)
    expect(await store.remove('del001')).toBe(false)
    expect(await blobs.get(key)).toBeNull()
  })

  it('ages sessions out from when they arrived, so an import is not swept at the next boot', async () => {
    const day = 86_400_000
    await store.insert(session('old001', { createdAt: Date.now() - 400 * day }))
    expect(await store.purge(30)).toBe(0)
    await sql.query('update capsules set received_at = $1 where id = $2', [Date.now() - 31 * day, 'old001'])
    const key = await keyOf('old001')
    expect(await store.purge(0)).toBe(0)
    expect(await store.purge(30)).toBe(1)
    expect(await blobs.get(key)).toBeNull()
  })

  it('sweeps only old recordings that nothing points at', async () => {
    await store.insert(session('keep01'))
    await blobs.put('capsules/orphan-1.json.gz', new Uint8Array([1]))
    await blobs.put('sourcemaps/web-1/index.js.map', new Uint8Array([1]))
    expect(await store.sweepOrphans()).toBe(0)
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await store.sweepOrphans(Date.now() + 86_400_000)).toBe(1)
    log.mockRestore()
    expect(await store.get('keep01')).not.toBeNull()
    expect(await blobs.get('sourcemaps/web-1/index.js.map')).not.toBeNull()
  })
})

describe('migrations', () => {
  it('run once, however often they are asked for', async () => {
    const fresh = await testSql()
    const runs = await Promise.all([migrate(fresh), migrate(fresh), migrate(fresh)])
    expect(runs.filter(applied => applied.length)).toHaveLength(1)
    await fresh.close()
  })

  it('make the first admin the owner, and leave no password or token behind', async () => {
    const before = mkdtempSync(path.join(tmpdir(), 'playbug-migrations-'))
    const all = fileURLToPath(new URL('../migrations/', import.meta.url))
    for (const name of readdirSync(all).filter(file => file < '0004')) copyFileSync(all + name, path.join(before, name))
    const old = await testSql()
    try {
      await migrate(old, before)
      const add = (id: string, role: string, password: string | null, at: number) =>
        old.query(
          'insert into users (id, username, name, role, password_hash, created_at) values ($1, $1, $1, $2, $3, $4)',
          [id, role, password, at],
        )
      await add('viewer', 'viewer', 'hash', 1)
      await add('later', 'admin', 'hash', 3)
      await add('first', 'admin', 'hash', 2)
      await old.query(
        `insert into secrets (scope, name, sealed, updated_at) values ('user:first', 'jira', 'x', 1), ('workspace', 'jira', 'x', 1)`,
      )
      expect(await migrate(old)).toEqual(['0004_no_accounts.sql'])
      expect(await old.query('select id from users where owner')).toEqual([{ id: 'first' }])
      expect(await old.query('select scope from secrets')).toEqual([{ scope: 'workspace' }])
      expect(Object.keys((await old.query('select * from users'))[0] ?? {})).not.toContain('password_hash')
    } finally {
      await old.close()
      rmSync(before, { recursive: true, force: true })
    }
  })
})
