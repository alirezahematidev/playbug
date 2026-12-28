import { defaultSettings } from '@playbug/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { testCapsule, testServer } from './testing.js'

afterEach(() => vi.restoreAllMocks())

describe('projects and their sites', () => {
  it('give a site to one project only', async () => {
    const { owner, project } = await testServer()
    const admin = owner
    const make = (key: string, pattern: string) =>
      admin.ask('POST', '/projects', { key, name: key, sites: [{ pattern, environment: 'staging' }] })
    expect((await make('SHOP', 'other.example')).status).toBe(400)
    expect((await make('BLOG', 'staging.shop.example')).json.error).toContain('staging.shop.example')
    // The refused one left nothing behind.
    expect((await admin.ask('GET', '/projects')).json.projects).toHaveLength(1)
    const made = await make('BLOG', 'https://Blog.example/some/page')
    expect(made.json.project.sites).toEqual([{ pattern: 'blog.example', environment: 'staging' }])
    expect((await make('ALL', '*')).status).toBe(400)

    const place = async (url: string) => (await admin.ask('GET', `/place?url=${encodeURIComponent(url)}`)).json
    expect(await place('https://blog.example/x')).toMatchObject({ project: { key: 'BLOG' } })
    expect(await place('https://www.shop.example/')).toMatchObject({
      project: { id: project.id },
      site: { environment: 'production' },
    })
    expect(await place('https://bank.example/')).toEqual({ project: null, site: null })
  })

  it('cannot be deleted while they hold sessions', async () => {
    const { owner, project } = await testServer()
    const admin = owner
    const capsule = testCapsule()
    await admin.ask('POST', '/capsules', capsule)
    expect((await admin.ask('DELETE', `/projects/${project.id}`)).json.error).toContain('1 session.')
    await admin.ask('DELETE', `/capsules/${capsule.id}`)
    expect((await admin.ask('DELETE', `/projects/${project.id}`)).status).toBe(200)
  })

  it('take in sessions that were imported before they existed', async () => {
    const { owner, services } = await testServer()
    const admin = owner
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const old = testCapsule({ url: 'https://old.example/x' })
    await services.store.insert(old)
    expect((await admin.ask('GET', '/stats')).json.unplaced).toBe(1)
    const made = await admin.ask('POST', '/projects', {
      key: 'OLD',
      name: 'Old',
      sites: [{ pattern: 'old.example', environment: 'dev' }],
    })
    expect(await services.store.summary(old.id)).toMatchObject({ projectId: made.json.project.id, deployment: 'dev' })
  })

  it('are asked for by somebody who cannot add one, and answered by adding it', async () => {
    const { owner, person, project } = await testServer()
    const [qa, admin] = [await person('qa'), owner]
    const request = () =>
      qa.ask('POST', '/access-requests', { url: 'https://new.example/page?token=1', note: 'please' })
    expect((await request()).json.host).toBe('new.example')
    await request()
    expect((await qa.ask('POST', '/access-requests', { url: 'chrome://settings' })).status).toBe(400)
    expect((await admin.ask('GET', '/access-requests')).json.requests).toMatchObject([
      { host: 'new.example', userName: 'qa' },
    ])
    expect((await admin.ask('GET', '/notifications')).json.unread).toBe(1)

    const site = { pattern: 'new.example', environment: 'staging' }
    expect((await admin.ask('POST', `/projects/${project.id}/sites`, site)).status).toBe(201)
    expect((await admin.ask('GET', '/access-requests')).json.requests).toEqual([])
    expect((await qa.ask('GET', '/notifications')).json.items[0].text).toContain('new.example')
    expect((await qa.ask('POST', '/capsules', testCapsule({ url: 'https://new.example/' }))).status).toBe(201)
  })
})

describe('settings', () => {
  it('delete what a shorter retention no longer keeps, and say how much', async () => {
    const { owner, services } = await testServer()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const admin = owner
    const old = testCapsule()
    await admin.ask('POST', '/capsules', old)
    await services.sql.query('update capsules set received_at = $1', [Date.now() - 10 * 86_400_000])
    const save = (retentionDays: number) => admin.ask('PUT', '/settings', { ...defaultSettings, retentionDays })
    expect((await save(20)).json.removed).toBe(0)
    expect((await save(5)).json.removed).toBe(1)
    expect((await save(-1)).status).toBe(400)
    expect((await admin.ask('GET', '/settings')).json.settings.retentionDays).toBe(5)
  })

  it('know what setup is left to do from what is there', async () => {
    const { owner } = await testServer()
    const admin = owner
    expect((await admin.ask('GET', '/setup')).json).toMatchObject({
      done: [],
      dismissed: false,
      facts: { projects: 1, sites: 2, jira: false, teams: false, sessions: 0 },
    })
    await admin.ask('PUT', '/setup', { done: ['project'], dismissed: true })
    expect((await admin.ask('GET', '/setup')).json).toMatchObject({ done: ['project'], dismissed: true })
  })

  it('check that the public address leads back here', async () => {
    const { owner } = await testServer()
    const admin = owner
    const check = async () => (await admin.ask('POST', '/setup/check-url')).json
    const fetched = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ ok: true }))
    expect(await check()).toMatchObject({ ok: true })
    fetched.mockResolvedValue(new Response('<html>somebody else</html>', { status: 200 }))
    expect((await check()).error).toContain('Something else')
    fetched.mockRejectedValue(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }))
    expect((await check()).error).toContain('ENOTFOUND')
  })
})

describe('saved views', () => {
  it('are private unless shared, and deleted only by their owner', async () => {
    const { person } = await testServer()
    const [qa, dev] = [await person('qa'), await person('dev')]
    const mine = await qa.ask('POST', '/views', { name: 'Mine', query: 'status=open' })
    const shared = await qa.ask('POST', '/views', { name: 'Everyone', query: 'severity=blocker', shared: true })
    expect((await dev.ask('GET', '/views')).json.views).toMatchObject([{ name: 'Everyone', mine: false, owner: 'qa' }])
    await dev.ask('DELETE', `/views/${shared.json.id}`)
    await qa.ask('DELETE', `/views/${mine.json.id}`)
    expect((await qa.ask('GET', '/views')).json.views).toMatchObject([{ id: shared.json.id, mine: true }])
  })
})

describe('test accounts', () => {
  const state = { cookies: [{ name: 'sid', value: 'cookie-secret' }], storage: { token: 'storage-secret' } }
  const STAGING = 'https://staging.shop.example/login'

  it('are stored sealed, listed without the sign-in, and handed over for their own site', async () => {
    const { owner, person, project, services } = await testServer()
    const [qa, guest] = [owner, await person('guest')]
    const save = (site: string) =>
      qa.ask('POST', `/projects/${project.id}/test-accounts`, { name: 'Gold member', site, state })
    expect((await save(STAGING)).status).toBe(201)
    const listed = await qa.ask('GET', `/projects/${project.id}/test-accounts`)
    expect(listed.json.accounts).toMatchObject([{ name: 'Gold member', environment: 'staging' }])
    expect(JSON.stringify(listed.json)).not.toContain('secret')
    expect(JSON.stringify(await services.sql.query('select * from secrets'))).not.toContain('cookie-secret')

    const apply = (url: string) => qa.ask('POST', `/test-accounts/${listed.json.accounts[0].id}/apply`, { url })
    expect((await apply(STAGING)).json).toEqual(state)
    expect((await apply('https://bank.example/')).json.reason).toBe('wrong-site')
    expect((await apply('https://www.shop.example/')).json.reason).toBe('production')
    // Nothing says who a guest is, and this hands over a sign-in.
    expect((await guest.ask('GET', `/projects/${project.id}/test-accounts`)).status).toBe(403)
    const taken = await guest.ask('POST', `/test-accounts/${listed.json.accounts[0].id}/apply`, { url: STAGING })
    expect(taken).toMatchObject({ status: 403, json: { reason: 'owner' } })
  })

  it('are refused on production, when saved and again when used', async () => {
    const { owner, project } = await testServer()
    const qa = owner
    const save = (site: string) => qa.ask('POST', `/projects/${project.id}/test-accounts`, { name: 'X', site, state })
    expect(await save('https://www.shop.example/')).toMatchObject({ status: 403, json: { reason: 'production' } })
    const { json } = await save(STAGING)
    // The site becomes production afterwards. The saved account must not follow it there.
    await qa.ask('PUT', `/projects/${project.id}`, {
      ...project,
      sites: project.sites.map(site => ({ ...site, environment: 'production' })),
    })
    expect((await qa.ask('POST', `/test-accounts/${json.id}/apply`, { url: STAGING })).json.reason).toBe('production')
  })
})

describe('secrets', () => {
  const WEBHOOK = 'https://flow.example/hook?sig=webhook-secret'

  it('are in no answer this server gives', async () => {
    const { owner, project, app, services } = await testServer()
    const admin = owner
    await services.vault.put('workspace', 'jira', 'jira-secret', 'jira.example')
    expect((await admin.ask('PUT', '/teams', { webhook: WEBHOOK })).json).toMatchObject({
      configured: true,
      host: 'flow.example',
    })
    await admin.ask('PUT', '/teams', { webhook: WEBHOOK, project: project.id })
    const capsule = testCapsule()
    await admin.ask('POST', '/capsules', capsule)

    const reads = app.routes
      .filter(route => route.method === 'GET' && route.path.startsWith('/api/'))
      .map(route => route.path.slice(4).replace('/capsules/:id', `/capsules/${capsule.id}`).replace(':id', project.id))
    for (const url of new Set(reads)) {
      const { json } = await admin.ask('GET', url.replaceAll(/:\w+/g, 'none'))
      expect(JSON.stringify(json), url).not.toMatch(/(webhook|jira)-secret/i)
    }
  })

  it('go when they are cleared', async () => {
    const { owner, services } = await testServer()
    const admin = owner
    await admin.ask('PUT', '/teams', { webhook: WEBHOOK })
    expect((await admin.ask('PUT', '/teams', { webhook: 'http://plain.example' })).status).toBe(400)
    expect((await admin.ask('PUT', '/teams', { webhook: null })).json.configured).toBe(false)
    expect(await services.sql.query('select * from secrets')).toEqual([])
  })
})
