import { afterAll, describe, expect, it } from 'vitest'
import type { Access } from './access.js'
import { TEST_URL, testServer } from './testing.js'

const server = await testServer()
const { app, services, project, owner, person, ask } = server
afterAll(() => services.sql.close())

const guest = await person('guest')

interface Listed {
  route: string
  method: string
  path: string
  access: Access | undefined
}

/** Every route under /api as Hono holds it, with the guard found among its handlers. */
const routes: Listed[] = []
for (const { method, path, handler } of app.routes) {
  if (!path.startsWith('/api/') || method === 'ALL') continue
  const route = `${method} ${path.slice(4)}`
  const { access } = handler as { access?: Access }
  const listed = routes.find(entry => entry.route === route)
  if (listed) listed.access ??= access
  else routes.push({ route, method, path: path.slice(4), access })
}
const named = (access: Access | undefined) => access && `${access.who}${access.ingest ? ' or key' : ''}`

/**
 * Who each route is for, written out a second time on purpose. Opening one to somebody
 * new has to be done here as well, where a reviewer sees it as a line of its own.
 */
const PUBLIC = ['GET /replay/:token', 'POST /replay/:token/result']
const WITH_KEY = ['POST /capsules', 'GET /agent-config']
const OWNER = [
  'PUT /settings',
  'PUT /setup',
  'POST /setup/check-url',
  'GET /activity',
  'POST /projects',
  'PUT /projects/:id',
  'DELETE /projects/:id',
  'GET /projects/:id/ingest-key',
  'POST /projects/:id/ingest-key',
  'POST /projects/:id/sites',
  'GET /access-requests',
  'DELETE /access-requests/:id',
  'PUT /teams',
  'POST /teams/test',
  'GET /projects/:id/test-accounts',
  'POST /projects/:id/test-accounts',
  'POST /test-accounts/:id/apply',
  'DELETE /test-accounts/:id',
  'DELETE /sourcemaps/:build',
  'PUT /jira',
  'POST /jira/test',
  'GET /jira/projects',
  'POST /jira/check',
  'DELETE /jira/issues/:key',
]
/** What somebody the owner shared Playbug with may change. */
const ANYONE_WRITES = [
  'PATCH /me',
  'POST /access-requests',
  'POST /notifications/read',
  'POST /views',
  'DELETE /views/:id',
  'PUT /sourcemaps/:build/:name',
  'PATCH /capsules/:id',
  // Only their own. The route asks: see capsules.test.ts.
  'DELETE /capsules/:id',
  'POST /capsules/:id/merge',
  'POST /capsules/:id/comments',
  'POST /capsules/:id/links',
  'DELETE /capsules/:id/links/:linkId',
  'POST /mcp',
  'POST /jira/issues',
  'PATCH /jira/issues/:key',
  'POST /jira/issues/:key/transitions',
  'POST /jira/issues/:key/comment',
  'POST /capsules/:id/jira/preview',
  'POST /capsules/:id/jira',
  'DELETE /capsules/:id/jira/pending',
  'POST /capsules/:id/jira/link',
  'DELETE /capsules/:id/jira',
  'POST /capsules/:id/jira/sync',
]

describe('who may use each route', () => {
  it('every route says who it is for', () => {
    expect(routes.length).toBeGreaterThan(55)
    expect(routes.filter(entry => !entry.access).map(entry => entry.route)).toEqual([])
  })

  it('is what this file says it is', () => {
    const having = (access: string) => routes.filter(entry => named(entry.access) === access).map(entry => entry.route)
    expect(having('public').sort()).toEqual([...PUBLIC].sort())
    expect(having('anyone or key').sort()).toEqual([...WITH_KEY].sort())
    expect(having('owner').sort()).toEqual([...OWNER].sort())
    expect(
      having('anyone')
        .filter(route => !route.startsWith('GET '))
        .sort(),
    ).toEqual([...ANYONE_WRITES].sort())
  })

  it('turns away everybody it is not for, on every route', async () => {
    const key = (await services.projects.ingestKey(project.id)) ?? ''
    const wrong: string[] = []
    for (const { route, method, path, access } of routes) {
      if (!access || access.who === 'public') continue
      const url = path.replaceAll(/:\w+/g, 'none')
      const body = method === 'GET' || method === 'DELETE' ? undefined : {}
      const refuses = async (what: string, who: typeof ask, status: number, headers: Record<string, string> = {}) => {
        const answer = await who(method, url, body, headers)
        if (answer.status !== status) wrong.push(`${route} with ${what}: ${answer.status}`)
      }

      await refuses('another website', owner.ask, 403, { origin: 'https://evil.example' })
      await refuses('an app on this machine', owner.ask, 403, { origin: 'http://localhost:3000' })
      await refuses('a name that was pointed here', owner.ask, 403, { host: 'evil.example:4477' })
      await refuses('a made-up key', ask, 401, { authorization: 'Bearer playbug_ingest_made-up' })
      if (!access.ingest) await refuses('an upload key', ask, 403, { authorization: `Bearer ${key}` })
      if (access.who === 'owner') await refuses('somebody on the network', guest.ask, 403)
    }
    expect(wrong).toEqual([])
  })

  it('answers a machine in JSON for a route that is not there', async () => {
    expect(await owner.ask('GET', '/nothing-here')).toMatchObject({ status: 404, json: { error: expect.any(String) } })
  })
})

describe('the owner', () => {
  const isOwner = async (from: string, localAddress: string, headers: Record<string, string>) => {
    const answer = await app.request(
      '/api/me',
      { headers },
      { incoming: { socket: { remoteAddress: from, localAddress } } },
    )
    return ((await answer.json()) as { user: { owner: boolean } | null }).user?.owner ?? false
  }

  it('is whoever is at this machine, by any address it has', async () => {
    expect(await isOwner('127.0.0.1', '127.0.0.1', { host: 'localhost:4477' })).toBe(true)
    expect(await isOwner('::ffff:127.0.0.1', '::ffff:127.0.0.1', { host: '127.0.0.1:4477' })).toBe(true)
    expect(await isOwner('::1', '::1', { host: '[::1]:4477' })).toBe(true)
    expect(await isOwner('192.168.1.20', '192.168.1.20', { host: '192.168.1.20:4477' })).toBe(true)
  })

  it('is nobody on another machine, whatever they say', async () => {
    expect(await isOwner('192.168.1.77', '192.168.1.20', { host: '192.168.1.20:4477' })).toBe(false)
    expect(await isOwner('192.168.1.77', '192.168.1.20', { host: 'localhost:4477' })).toBe(false)
    expect(await isOwner('192.168.1.77', '192.168.1.20', { host: 'localhost', 'x-forwarded-for': '127.0.0.1' })).toBe(
      false,
    )
  })

  it('is nobody who came through a tunnel or a proxy on this machine', async () => {
    const passedOn: Record<string, string>[] = [
      { host: 'playbug.test' },
      { host: 'localhost:4477', 'x-forwarded-for': '203.0.113.9' },
      { host: 'localhost:4477', 'cf-connecting-ip': '203.0.113.9' },
      { host: 'localhost:4477', via: '1.1 proxy' },
    ]
    for (const headers of passedOn) {
      expect(await isOwner('127.0.0.1', '127.0.0.1', headers), JSON.stringify(headers)).toBe(false)
    }
  })

  it('is not given away when the connection cannot be read', async () => {
    const answer = await app.request('/api/me', { headers: { host: 'localhost:4477' } })
    expect(await answer.json()).toMatchObject({ user: null })
  })
})

describe('where a request may come from', () => {
  it('takes our own page and an installed extension, and no other website', async () => {
    const rename = async (origin: string) =>
      (await owner.ask('PATCH', '/me', { name: 'O' }, { origin })).json.reason ?? 'ok'
    expect(await rename('http://localhost:4477')).toBe('ok')
    expect(await rename(TEST_URL)).toBe('ok')
    expect(await rename('chrome-extension://abcdefghijklmnop')).toBe('ok')
    for (const origin of ['null', 'http://localhost:5173', 'https://playbug.test.evil.example', 'file://']) {
      expect(await rename(origin), origin).toBe('origin')
    }
  })

  it('lets another website read nothing but its own replay and upload', async () => {
    const allowed = async (url: string) =>
      (await owner.ask('GET', url, undefined, { origin: 'https://evil.example' })).headers.get(
        'access-control-allow-origin',
      )
    expect(await allowed('/me')).toBeNull()
    expect(await allowed('/settings')).toBeNull()
    expect(await allowed('/agent-config')).toBe('*')
  })

  it('tells a v1 extension to update, without looking its Jira token up', async () => {
    const answer = await ask('POST', '/capsules', {}, { authorization: 'Bearer NjM4MjA0MjYxNTk5-a-jira-pat' })
    expect(answer).toMatchObject({ status: 426, json: { reason: 'outdated' } })
    expect(JSON.stringify(answer.json)).not.toContain('NjM4')
  })
})
