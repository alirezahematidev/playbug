import type { WalkSeen } from '@playbug/core'
import { describe, expect, it, vi } from 'vitest'
import { testCapsule, testServer } from './testing.js'

const call = (id: string, path: string, body: unknown, status = 200) => ({
  id,
  t: Number(id.slice(1)) * 10,
  method: 'GET',
  url: `https://staging.shop.example${path}`,
  status,
  reqHeaders: {},
  resHeaders: { 'content-type': 'application/json' },
  resBody: JSON.stringify(body),
  duration: 20,
})

const cart = (total: unknown, build = 'b1', extra: Record<string, unknown> = {}) => {
  const capsule = testCapsule({
    exchanges: [call('e1', '/api/cart', { total, items: [{ name: 'Tea', price: 4 }], ...extra })] as never,
    logs: [],
  })
  return { ...capsule, environment: { ...capsule.environment, build } }
}

const saw = (patch: Partial<WalkSeen> = {}): WalkSeen => ({
  thrown: [],
  logged: [],
  steps: 2,
  missed: [],
  served: 3,
  pointed: [],
  words: 80,
  ...patch,
})

describe('what the API answers with', () => {
  it('is learned from every session once, and what is new in one is said', async () => {
    const { person, project, services } = await testServer()
    const qa = await person('qa')
    for (let i = 0; i < 4; i++) await qa.ask('POST', '/capsules', cart(12 + i))
    const odd = cart(null, 'b2')
    // Sent twice, as a panel does that never heard the first answer.
    await qa.ask('POST', '/capsules', odd)
    await qa.ask('POST', '/capsules', odd)

    const { json } = await qa.ask('GET', `/capsules/${odd.id}/surprises`)
    expect(json.surprises).toMatchObject([
      { endpoint: 'GET /api/cart', path: 'total', kind: 'null', alike: 0, others: 4, exchangeId: 'e1', at: 'total' },
    ])

    const all = (await qa.ask('GET', `/shapes?project=${project.id}`)).json
    expect(all.endpoints).toMatchObject([{ endpoint: 'GET /api/cart', sessions: 5, changes: 1 }])
    expect(all.changes).toMatchObject([{ path: 'total', kind: 'type', type: 'null', before: ['number'], build: 'b2' }])
    const one = await qa.ask(
      'GET',
      `/shapes/endpoint?project=${project.id}&endpoint=${encodeURIComponent('GET /api/cart')}`,
    )
    expect(
      one.json.fields.find((row: { path: string; type: string }) => row.path === 'total' && row.type === 'any'),
    ).toMatchObject({ sessions: 5 })
    // Names and types, and nothing that was in an answer.
    const kept = JSON.stringify(await services.sql.query('select * from shapes'))
    expect(kept).not.toContain('Tea')
    expect((await qa.ask('GET', '/shapes?project=other')).json).toEqual({ endpoints: [], changes: [] })
  })

  it('says when a field arrives and when it stops coming', async () => {
    const { person, project } = await testServer()
    const qa = await person('qa')
    for (let i = 0; i < 4; i++) await qa.ask('POST', '/capsules', cart(1, 'b1', { coupon: 'x' }))
    for (let i = 0; i < 5; i++) await qa.ask('POST', '/capsules', cart(1, 'b2', { currency: 'EUR' }))
    const { changes } = (await qa.ask('GET', `/shapes?project=${project.id}`)).json
    expect(changes.map((change: { kind: string; path: string }) => `${change.kind} ${change.path}`).sort()).toEqual([
      'gone coupon',
      'new currency',
    ])
  })

  it('is learned later from sessions that came before it, and one bad recording stops nothing', async () => {
    const { person, services } = await testServer()
    const qa = await person('qa')
    const [first, second] = [cart(1), cart(2)]
    for (const capsule of [first, second]) await qa.ask('POST', '/capsules', capsule)
    await services.sql.query('delete from shapes')
    await services.sql.query('update capsules set learned = false')
    await services.sql.query(`update capsules set blob_key = 'capsules/none' where id = $1`, [first.id])
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await services.shapes.catchUp()).toBe(2)
    expect(warned).toHaveBeenCalledOnce()
    warned.mockRestore()
    expect(await services.shapes.catchUp()).toBe(0)
    expect((await services.shapes.endpoints()).endpoints).toMatchObject([{ sessions: 1 }])
  })

  it('tells a coding agent the type, and what is odd in a session', async () => {
    const { person } = await testServer()
    const qa = await person('qa')
    for (let i = 0; i < 4; i++) await qa.ask('POST', '/capsules', cart(12 + i))
    const odd = cart(null)
    await qa.ask('POST', '/capsules', odd)
    const tool = async (name: string, args: unknown) =>
      (await qa.ask('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }))
        .json.result.content[0].text
    expect(await tool('read_session', { session: odd.id })).toContain(
      'None of 4 other sessions had that. [request e1 at total]',
    )
    const type = await tool('read_endpoint', { session: odd.id, endpoint: 'GET /api/cart' })
    expect(type).toContain('total: number | null')
    expect(type).toContain('can now be null')
  })
})

describe('a replay that walks itself', () => {
  const withLink = async (mode: string) => {
    const server = await testServer()
    const qa = await server.person('qa')
    const capsule = testCapsule({
      exchanges: [call('e1', '/api/cart', { total: 4, items: [{ name: 'Tea' }] })] as never,
      actions: [
        { t: 0, kind: 'route', target: 'https://staging.shop.example/cart' },
        { t: 50, kind: 'click', target: 'button "Pay"' },
      ] as never,
    })
    await qa.ask('POST', '/capsules', capsule)
    const link = (await qa.ask('POST', `/capsules/${capsule.id}/links`, { mode })).json
    const report = (seen: WalkSeen, run = 0) =>
      server.ask('POST', `/replay/${link.token}/result`, { run, seen }, { origin: 'http://localhost:5173' })
    const runs = async () => (await qa.ask('GET', `/capsules/${capsule.id}/runs`)).json
    return { ...server, qa, capsule, link, report, runs }
  }

  it('gets its orders with the recording, and its result is judged here', async () => {
    const { ask, link, report, runs, qa, capsule } = await withLink('walk')
    const { json } = await ask('GET', `/replay/${link.token}`)
    expect(json.walk).toEqual({
      plan: {
        start: '/cart',
        steps: [{ kind: 'click', target: 'button "Pay"' }],
        errors: ['TypeError: cart is undefined'],
        pointed: [],
      },
    })
    expect((await runs()).walks).toMatchObject([{ id: link.id, result: null }])
    expect((await report(saw())).status).toBe(200)
    expect((await runs()).walks).toMatchObject([
      { by: 'qa', result: { verdict: 'fixed', origin: 'http://localhost:5173' } },
    ])
    // Walked again, on code that still has it.
    await report(saw({ thrown: ['TypeError: cart is undefined'] }))
    expect((await runs()).walks).toMatchObject([{ result: { verdict: 'broken' } }])

    expect((await report(saw(), 1)).status).toBe(400)
    await qa.ask('DELETE', `/capsules/${capsule.id}/links/${link.id}`)
    expect((await report(saw())).status).toBe(410)
  })

  it('takes no result on a link that only opens', async () => {
    const { ask, link, report, runs } = await withLink('open')
    expect((await ask('GET', `/replay/${link.token}`)).json.walk).toBeUndefined()
    expect((await report(saw())).status).toBe(400)
    expect(await runs()).toEqual({ walks: [], storms: [] })
  })

  it('serves a different broken API to each run of a storm', async () => {
    const { ask, link, report, runs, capsule } = await withLink('storm')
    const open = async (run: number) => (await ask('GET', `/replay/${link.token}?run=${run}`)).json
    const calm = await open(0)
    expect(calm.exchanges[0].status).toBe(200)
    const total = calm.walk.storm.runs
    expect(total).toBeGreaterThan(3)
    expect((await open(1)).exchanges[0].status).toBe(500)
    expect((await open(1)).walk.storm).toEqual({ run: 1, runs: total, label: 'Error 500, GET /api/cart' })
    expect((await ask('GET', `/replay/${link.token}?run=${total}`)).status).toBe(404)
    // The recording itself is as it was.
    expect((await ask('GET', `/replay/${link.token}?run=0`)).json.exchanges[0].resBody).toBe(
      capsule.exchanges[0]?.resBody,
    )

    await report(saw(), 0)
    await report(saw({ words: 0, thrown: ['TypeError: x'] }), 1)
    const [storm] = (await runs()).storms
    expect(storm.runs).toHaveLength(total)
    expect(storm.runs[0]).toMatchObject({ kind: 'calm', verdict: 'held' })
    expect(storm.runs[1]).toMatchObject({ kind: 'error', verdict: 'blank', why: 'TypeError: x' })
    expect(storm.runs[2].verdict).toBeNull()
  })

  it('stores no more of what a page says than it needs', async () => {
    const { ask, link } = await withLink('walk')
    const send = (seen: unknown) => ask('POST', `/replay/${link.token}/result`, { seen })
    expect((await send({ ...saw(), thrown: ['x'.repeat(2_001)] })).status).toBe(400)
    expect((await send({ ...saw(), logged: Array.from({ length: 51 }, () => 'x') })).status).toBe(400)
    expect((await send({})).status).toBe(400)
  })
})
