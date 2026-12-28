import { gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TEST_URL, testCapsule, testServer } from './testing.js'

afterEach(() => vi.restoreAllMocks())

/** A server with its owner and two people from the network, and one session from one of them. */
async function withSession() {
  const server = await testServer()
  const [qa, dev, admin] = [await server.person('qa'), await server.person('dev'), server.owner]
  const capsule = testCapsule()
  const sent = await qa.ask('POST', '/capsules', capsule)
  expect(sent.status).toBe(201)
  return { ...server, qa, dev, admin, id: capsule.id }
}

describe('sending a session', () => {
  it('files it under the project that lists the site, as whoever sent it', async () => {
    const { qa, project, id } = await withSession()
    const { json } = await qa.ask('GET', `/capsules/${id}`)
    expect(json).toMatchObject({
      projectId: project.id,
      deployment: 'staging',
      reporterId: qa.user.id,
      reporter: 'qa',
      status: 'open',
    })
    expect(json.exchanges[0].resBody).toContain('stock service')
    expect((await qa.ask('GET', `/capsules/${id}/activity`)).json.activity).toMatchObject([
      { kind: 'uploaded', actor: 'qa' },
    ])
  })

  it('takes the more specific site, and refuses a page nobody listed', async () => {
    const { qa } = await withSession()
    const send = (url: string) => qa.ask('POST', '/capsules', testCapsule({ url }))
    const live = await send('https://www.shop.example/cart')
    expect((await qa.ask('GET', `/capsules/${live.json.id}`)).json.deployment).toBe('production')
    for (const url of ['https://bank.example/', 'https://shop.example.evil.test/', 'chrome://settings', 'nonsense']) {
      const refused = await send(url)
      expect(refused, url).toMatchObject({ status: 403, json: { reason: 'site-not-listed' } })
    }
    expect((await qa.ask('GET', '/stats')).json.total).toBe(2)
  })

  it('does not believe a client about its own status, ticket or reporter', async () => {
    const { qa } = await withSession()
    const forged = testCapsule({
      status: 'verified',
      reporter: 'the boss',
      jira: { key: 'SHOP-1', url: 'https://evil.test', syncedAt: 1 },
    })
    await qa.ask('POST', '/capsules', forged)
    expect((await qa.ask('GET', `/capsules/${forged.id}`)).json).toMatchObject({
      status: 'open',
      reporter: 'qa',
      jira: null,
    })
  })

  it('takes a gzipped body, and says which way a broken one is broken', async () => {
    const { app, qa } = await withSession()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const post = (body: Uint8Array) =>
      app.request('/api/capsules', {
        method: 'POST',
        headers: { host: '192.168.1.20:4477', 'x-playbug-name': 'qa', 'content-encoding': 'gzip' },
        body: body as BodyInit,
      })
    const whole = gzipSync(JSON.stringify(testCapsule()))
    expect((await post(whole)).status).toBe(201)
    const cut = await post(whole.subarray(0, whole.length / 2))
    expect(cut.status).toBe(400)
    expect(await cut.text()).toContain('cut short')
    expect(await qa.ask('POST', '/capsules', { id: 'x' })).toMatchObject({
      status: 400,
      json: { issues: expect.any(Array) },
    })
  })

  it('takes a second copy of one session, and nobody else’s session under its id', async () => {
    const { qa, dev, id } = await withSession()
    await dev.ask('PATCH', `/capsules/${id}`, { status: 'in_progress' })
    expect((await qa.ask('POST', '/capsules', testCapsule({ id }))).status).toBe(201)
    expect((await qa.ask('GET', `/capsules/${id}`)).json.status).toBe('in_progress')
    expect(await dev.ask('POST', '/capsules', testCapsule({ id }))).toMatchObject({
      status: 409,
      json: { reason: 'taken' },
    })
  })

  it('takes an app’s own key for that app and no other', async () => {
    const { ask, services, project, admin } = await withSession()
    const key = (await admin.ask('GET', `/projects/${project.id}/ingest-key`)).json.key
    const send = (capsule: object, origin?: string) =>
      ask('POST', '/capsules', capsule, { authorization: `Bearer ${key}`, ...(origin ? { origin } : {}) })
    const page = 'https://staging.shop.example'
    const sent = await send(testCapsule({ reporter: 'a customer' }), page)
    expect(sent.status).toBe(201)
    expect(await services.store.summary(sent.json.id)).toMatchObject({ reporter: 'a customer', reporterId: null })
    expect((await send(testCapsule(), 'https://elsewhere.test')).json.reason).toBe('wrong-project')
    expect((await send(testCapsule())).json.reason).toBe('wrong-project')

    const config = await ask('GET', '/agent-config', undefined, { authorization: `Bearer ${key}` })
    expect(Object.keys(config.json).sort()).toEqual(['capture', 'flags', 'redaction'])
    await admin.ask('POST', `/projects/${project.id}/ingest-key`)
    expect((await send(testCapsule(), page)).status).toBe(401)
  })
})

describe('working on a session', () => {
  it('records who moved it and tells the person who reported it', async () => {
    const { qa, dev, id } = await withSession()
    const refused = await dev.ask('PATCH', `/capsules/${id}`, { status: 'cannot_reproduce' })
    expect(refused).toMatchObject({ status: 400, json: { reason: 'needs-reason' } })
    const moved = await dev.ask('PATCH', `/capsules/${id}`, { status: 'cannot_reproduce', reason: 'Works on Safari.' })
    expect(moved.json).toMatchObject({ capsule: { status: 'cannot_reproduce' }, jiraNotice: null })
    expect((await qa.ask('GET', `/capsules/${id}/activity`)).json.activity.at(-1)).toMatchObject({
      kind: 'status',
      actor: 'dev',
      data: { from: 'open', to: 'cannot_reproduce', reason: 'Works on Safari.' },
    })
    const { json } = await qa.ask('GET', '/notifications')
    expect(json).toMatchObject({ unread: 1, items: [{ kind: 'status', capsuleId: id }] })
    // Whoever did it already knows.
    expect((await dev.ask('GET', '/notifications')).json.unread).toBe(0)
    await qa.ask('POST', '/notifications/read', {})
    expect((await qa.ask('GET', '/notifications')).json.unread).toBe(0)
  })

  it('assigns only to somebody who is here', async () => {
    const { qa, dev, id } = await withSession()
    const give = (assigneeId: string | null) => qa.ask('PATCH', `/capsules/${id}`, { assigneeId })
    expect((await give('nobody')).status).toBe(400)
    expect((await give(dev.user.id)).json.capsule.assigneeId).toBe(dev.user.id)
    expect((await dev.ask('GET', '/notifications')).json.items[0].kind).toBe('assigned')
    expect((await give(null)).json.capsule.assigneeId).toBeNull()
  })

  it('edits the report without losing the parts not sent', async () => {
    const { qa, id } = await withSession()
    await qa.ask('PATCH', `/capsules/${id}`, { steps: '1. Open the cart', expected: 'It stays' })
    await qa.ask('PATCH', `/capsules/${id}`, { actual: 'It empties', area: 'Checkout' })
    expect((await qa.ask('GET', `/capsules/${id}`)).json).toMatchObject({
      steps: '1. Open the cart',
      expected: 'It stays',
      actual: 'It empties',
      area: 'Checkout',
    })
  })

  it('tells whoever a comment names, once each', async () => {
    const { qa, dev, id } = await withSession()
    const { status } = await dev.ask('POST', `/capsules/${id}/comments`, { body: 'cc @QA and @dev, mail a@admin.test' })
    expect(status).toBe(201)
    expect((await qa.ask('GET', '/notifications')).json.items.map((item: { kind: string }) => item.kind)).toEqual([
      'mention',
    ])
    expect((await dev.ask('GET', '/notifications')).json.items).toEqual([])
    expect((await qa.ask('GET', `/capsules/${id}/comments`)).json.comments).toMatchObject([{ author: 'dev' }])
  })

  it('points duplicates at the original, never at each other', async () => {
    const { qa, id } = await withSession()
    const [second, third] = [testCapsule(), testCapsule()]
    for (const capsule of [second, third]) await qa.ask('POST', '/capsules', capsule)
    const merge = (from: string, into: string | null) => qa.ask('POST', `/capsules/${from}/merge`, { into })
    const duplicateOf = async (one: string) => (await qa.ask('GET', `/capsules/${one}`)).json.duplicateOf
    await merge(third.id, second.id)
    await merge(second.id, id)
    expect([await duplicateOf(second.id), await duplicateOf(third.id)]).toEqual([id, id])
    expect((await merge(id, third.id)).status).toBe(400)
    expect((await merge(id, id)).status).toBe(400)
    await merge(third.id, null)
    expect(await duplicateOf(third.id)).toBeNull()
  })

  it('is deleted by its reporter or the owner', async () => {
    const { qa, dev, admin, id } = await withSession()
    expect((await dev.ask('DELETE', `/capsules/${id}`)).status).toBe(403)
    expect((await qa.ask('DELETE', `/capsules/${id}`)).json).toEqual({ ok: true, removed: true })
    expect((await qa.ask('DELETE', `/capsules/${id}`)).json).toEqual({ ok: true, removed: false })
    expect((await qa.ask('GET', `/capsules/${id}`)).status).toBe(404)
    expect((await admin.ask('GET', '/activity')).json.activity[0]).toMatchObject({ kind: 'deleted', actor: 'qa' })
    const other = testCapsule()
    await qa.ask('POST', '/capsules', other)
    expect((await admin.ask('DELETE', `/capsules/${other.id}`)).json.removed).toBe(true)
  })

  it('says who already hit this, by failure and by page', async () => {
    const { dev, qa, id } = await withSession()
    const { signature } = (await qa.ask('GET', `/capsules/${id}`)).json
    const known = async (query: Record<string, string>) =>
      (await dev.ask('GET', `/known?${new URLSearchParams(query)}`)).json
    const url = 'https://staging.shop.example/cart'
    expect(await known({ url, signature, route: '/cart' })).toMatchObject({ same: [{ id }], here: [{ id }] })
    expect(await known({ url: 'https://bank.example/', signature })).toEqual({ same: [], here: [] })
    // By the one failure a report is about, when the session was filed under another.
    expect(await known({ url, failedPath: '/api/checkout', failedStatus: '500' })).toMatchObject({ same: [{ id }] })
    expect(await known({ url, failedPath: '/api/checkout', failedStatus: '404' })).toMatchObject({ same: [] })
    expect(await known({ url, failedText: 'TypeError: cart is undefined' })).toMatchObject({ same: [{ id }] })
    await dev.ask('PATCH', `/capsules/${id}`, { status: 'wont_fix' })
    expect(await known({ url, signature, route: '/cart' })).toEqual({ same: [], here: [] })
  })

  it('finds a report made without recording by the call that failed', async () => {
    const { dev, qa } = await withSession()
    const observed = [
      {
        t: -900,
        url: 'https://staging.shop.example/api/stock/88',
        status: 503,
        duration: 40,
        initiator: 'fetch' as const,
      },
    ]
    const report = testCapsule({ exchanges: [], logs: [], observed })
    expect((await qa.ask('POST', '/capsules', report)).status).toBe(201)
    const url = 'https://staging.shop.example/cart'
    const { json } = await dev.ask(
      'GET',
      `/known?${new URLSearchParams({ url, failedPath: '/api/stock/91', failedStatus: '503' })}`,
    )
    expect(json.same).toMatchObject([{ id: report.id }])
    expect((await dev.ask('GET', '/capsules?search=stock%20503')).json.total).toBe(1)
    // Nobody saw which method it was, so the numbers do not list it as one.
    expect((await dev.ask('GET', '/metrics?days=7')).json.topRequests).toHaveLength(1)
  })

  it('goes out as a HAR, a report and a curl command', async () => {
    const { qa, id } = await withSession()
    expect((await qa.ask('GET', `/capsules/${id}/har`)).json.log.entries).toHaveLength(1)
    expect((await qa.ask('GET', `/capsules/${id}/export`)).status).toBe(200)
    expect((await qa.ask('GET', `/capsules/${id}/curl/e1`)).json.curl).toMatch(/^curl /)
    expect((await qa.ask('GET', `/capsules/${id}/curl/none`)).status).toBe(404)
    expect((await qa.ask('GET', `/capsules/${id}/stacks`)).json).toEqual({ build: 'b41', stacks: {} })
  })
})

describe('a replay link', () => {
  it('opens the recorded traffic from another website, until it is revoked', async () => {
    const { ask, dev, id } = await withSession()
    const made = await dev.ask('POST', `/capsules/${id}/links`, { hours: 1 })
    const open = () => ask('GET', `/replay/${made.json.token}`, undefined, { origin: 'http://localhost:5173' })
    const opened = await open()
    expect(opened).toMatchObject({ status: 200, json: { id, exchanges: [{ id: 'e1' }] } })
    expect(opened.headers.get('access-control-allow-origin')).toBe('*')
    // Enough to serve the app its answers, and nothing about the people.
    expect(Object.keys(opened.json).sort()).toEqual(['createdAt', 'environment', 'exchanges', 'frames', 'id', 'title'])
    expect(JSON.stringify((await dev.ask('GET', `/capsules/${id}/links`)).json)).not.toContain(made.json.token)

    await dev.ask('DELETE', `/capsules/${id}/links/${made.json.id}`)
    expect((await open()).status).toBe(410)
    expect((await ask('GET', `/replay/${id}`)).status).toBe(410)
  })
})

describe('numbers', () => {
  it('times a bug to the fix that worked, and says nothing about what it cannot know', async () => {
    const { services, qa, dev, id } = await withSession()
    const { json: before } = await qa.ask('GET', '/metrics?days=7')
    expect(before).toMatchObject({ total: 1, open: 1, openToFixed: { medianMs: null, count: 0 }, escapeRate: 0 })
    expect(before.perDay).toHaveLength(7)
    expect(before.topRequests).toEqual([{ method: 'POST', path: '/api/checkout', status: 500, sessions: 1 }])
    expect(before.topErrors).toHaveLength(1)

    for (const status of ['fixed', 'reopened', 'fixed', 'verified'])
      await dev.ask('PATCH', `/capsules/${id}`, { status })
    const created = (await services.store.summary(id))?.createdAt ?? 0
    const at = [10, 20, 40, 45].map(minutes => created + minutes * 60_000)
    const rows = await services.sql.query(`select id from activity where kind = 'status' order by id`)
    for (const [i, row] of rows.entries()) {
      await services.sql.query('update activity set at = $2 where id = $1', [Number(row.id), at[i] as number])
    }
    const { json: after } = await qa.ask('GET', '/metrics?days=7')
    expect(after).toMatchObject({
      open: 0,
      openToFixed: { medianMs: 40 * 60_000, count: 1 },
      fixedToVerified: { medianMs: 5 * 60_000, count: 1 },
    })
    expect((await qa.ask('GET', '/metrics?project=other')).json).toMatchObject({ total: 0, escapeRate: null })
  })
})

describe('the history of a failure', () => {
  const failing = (patch: Parameters<typeof testCapsule>[0], build: string, daysAgo: number) => {
    const capsule = testCapsule({ createdAt: Date.now() - daysAgo * 86_400_000, ...patch })
    return { ...capsule, environment: { ...capsule.environment, build } }
  }
  const working = testCapsule().exchanges.map(call => ({ ...call, status: 201, resBody: '{}' }))

  it('names the build where it last worked, and the one it broke in', async () => {
    const { qa } = await withSession()
    const good = failing({ exchanges: working, logs: [] }, 'b38', 6)
    const older = failing({ exchanges: working, logs: [] }, 'b37', 8)
    const broke = failing({}, 'b39', 5)
    for (const capsule of [older, good, broke]) await qa.ask('POST', '/capsules', capsule)
    const { json } = await qa.ask('GET', `/capsules/${broke.id}/history`)
    expect(json.history).toMatchObject({
      sessions: 2,
      first: { id: broke.id, build: 'b39' },
      request: 'POST /api/checkout',
      worked: { id: good.id, build: 'b38' },
      fixed: null,
    })
    expect(json.history.builds.map((entry: { build: string }) => entry.build)).toEqual(['b41', 'b39'])
    // A session where nothing failed has no failure to have a history.
    expect((await qa.ask('GET', `/capsules/${good.id}/history`)).json).toEqual({ history: null })
  })

  it('says a fixed bug is back, and tells whoever fixed it once', async () => {
    const { qa, dev, id } = await withSession()
    await dev.ask('PATCH', `/capsules/${id}`, { status: 'fixed' })
    const later = Date.now() + 60_000

    const stale = failing({ createdAt: later }, 'b41', 0)
    await qa.ask('POST', '/capsules', stale)
    expect((await qa.ask('GET', `/capsules/${stale.id}/history`)).json.history.fixed).toMatchObject({
      id,
      sameBuild: true,
    })
    const returned = async () =>
      (await dev.ask('GET', '/notifications')).json.items.filter((item: { kind: string }) => item.kind === 'returned')
    expect(await returned()).toEqual([])

    const back = failing({ createdAt: later }, 'b42', 0)
    await qa.ask('POST', '/capsules', back)
    await qa.ask('POST', '/capsules', back)
    expect((await qa.ask('GET', `/capsules/${back.id}/glance`)).json.fixed).toMatchObject({ sameBuild: false })
    expect(await returned()).toMatchObject([{ capsuleId: back.id }])
    expect((await returned())[0].text).toContain('it is back in b42')

    // Reopened, it is an open bug like any other.
    await dev.ask('PATCH', `/capsules/${id}`, { status: 'reopened' })
    const again = failing({ createdAt: later }, 'b43', 0)
    await qa.ask('POST', '/capsules', again)
    expect((await qa.ask('GET', `/capsules/${again.id}/history`)).json.history.fixed).toBeNull()
  })
})

describe('links people are sent', () => {
  it('name the address people use', async () => {
    const { qa } = await withSession()
    const { json } = await qa.ask('POST', '/capsules', testCapsule())
    expect(json.url).toBe(`${TEST_URL}/c/${json.id}`)
  })
})
