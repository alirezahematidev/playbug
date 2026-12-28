import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { gunzipSync } from 'node:zlib'
import { capsuleSchema } from '@playbug/core'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { exportAll } from '../export.js'
import { testCapsule, testServer } from '../testing.js'
import { importSqlite } from './sqlite.js'

const dir = mkdtempSync(path.join(tmpdir(), 'playbug-import-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** The file v1.3 kept, with the columns it had. */
function oldDatabase(): string {
  const file = path.join(dir, 'koala.db')
  const db = new DatabaseSync(file)
  db.exec(`
    create table capsules (id text primary key, created_at integer, title text, note text, reporter text,
      severity text, status text, tags text, route text, build text, error_count integer, duration_ms integer,
      redacted text, environment text, jira text, payload text, signature text);
    create table comments (id integer primary key, capsule_id text, author text, body text, created_at integer);`)
  const add = db.prepare(`insert into capsules (id, created_at, title, note, reporter, severity, status, tags,
    error_count, duration_ms, redacted, environment, jira, payload) values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  const old = testCapsule({ id: 'old001', reporter: 'marcus' })
  const { exchanges, logs } = old
  const jira = JSON.stringify({ key: 'SHOP-5', url: 'https://jira.example/browse/SHOP-5', syncedAt: 1 })
  const row = (id: string, environment: string) =>
    add.run(
      id,
      1_600_000_000_000,
      'From v1',
      'a note',
      'marcus',
      'major',
      'triaged',
      '["a"]',
      1,
      50,
      '[]',
      environment,
      jira,
      JSON.stringify({ exchanges, logs }),
    )
  row('old001', JSON.stringify(old.environment))
  row('broken', '{}')
  db.prepare('insert into comments values (1, ?, ?, ?, ?)').run('old001', 'tom', 'seen it', 1_600_000_100_000)
  db.close()
  return file
}

describe('moving from v1', () => {
  it('brings sessions, discussion and tickets over, once, and leaves the file as it was', async () => {
    const { services, project, person } = await testServer()
    const file = oldDatabase()
    const before = readFileSync(file)

    const first = await importSqlite(services, file)
    expect(first).toMatchObject({ found: 2, imported: 1, skipped: 0, comments: 1, failed: [{ id: 'broken' }] })
    const { ask } = await person('member')
    expect((await ask('GET', '/capsules/old001')).json).toMatchObject({
      title: 'From v1',
      reporter: 'marcus',
      reporterId: null,
      status: 'triaged',
      tags: ['a'],
      projectId: project.id,
      deployment: 'staging',
      createdAt: 1_600_000_000_000,
      jira: { key: 'SHOP-5' },
      exchanges: [{ status: 500 }],
      steps: '',
      frames: [],
    })
    expect((await ask('GET', '/capsules/old001/comments')).json.comments).toMatchObject([
      { author: 'tom', body: 'seen it', createdAt: 1_600_000_100_000 },
    ])

    // Run again after somebody has worked on it.
    await ask('PATCH', '/capsules/old001', { title: 'Renamed since' })
    expect(await importSqlite(services, file)).toMatchObject({ imported: 0, skipped: 1, comments: 0 })
    expect((await services.store.summary('old001'))?.title).toBe('Renamed since')
    // Recorded long ago, and still here after the first retention sweep.
    expect(await services.store.purge(30)).toBe(0)
    expect(readFileSync(file).equals(before)).toBe(true)
  })

  it('says so when there is no such file', async () => {
    const { services } = await testServer()
    await expect(importSqlite(services, path.join(dir, 'nope.db'))).rejects.toThrow('no file')
  })
})

describe('taking everything out', () => {
  it('writes files that read back as sessions, with no secret in them', async () => {
    const { services, person } = await testServer()
    const { ask } = await person('qa')
    const capsule = testCapsule()
    await ask('POST', '/capsules', capsule)
    await ask('POST', `/capsules/${capsule.id}/comments`, { body: 'first\nsecond' })
    await services.vault.put('workspace', 'jira', 'jira-secret', 'jira.example')
    // One whose recording is gone must not stop the rest.
    await services.store.insert(testCapsule({ id: 'lost01' }))
    vi.spyOn(services.store, 'get').mockImplementationOnce(() => Promise.reject(new Error('missing from storage')))

    const out = path.join(dir, 'export')
    const result = await exportAll(services, out)
    expect(result).toMatchObject({ sessions: 1, failed: [expect.stringContaining('missing')] })
    const [name] = readdirSync(path.join(out, 'sessions'))
    const back = JSON.parse(gunzipSync(readFileSync(path.join(out, 'sessions', String(name)))).toString())
    expect(capsuleSchema.parse(back).exchanges).toHaveLength(1)
    const files = ['projects.json', 'settings.json', 'comments.jsonl'].map(file =>
      readFileSync(path.join(out, file), 'utf8'),
    )
    expect(files.join('')).not.toContain('jira-secret')
  })
})
