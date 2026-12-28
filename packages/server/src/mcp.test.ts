import { describe, expect, it } from 'vitest'
import { testCapsule, testServer } from './testing.js'

const start = async () => {
  const { ask, person, services } = await testServer()
  const qa = await person('qa')
  const capsule = testCapsule({ title: 'Cart empties itself', expected: 'The cart keeps its rows' })
  await qa.ask('POST', '/capsules', capsule)
  const as =
    (who: Pick<typeof qa, 'ask'>) =>
    async (method: string, params?: object, id: number | null = 1) =>
      who.ask('POST', '/mcp', { jsonrpc: '2.0', method, ...(id === null ? {} : { id }), ...(params ? { params } : {}) })
  const call = async (who: Pick<typeof qa, 'ask'>, name: string, args: object) => {
    const { json } = await as(who)('tools/call', { name, arguments: args })
    return { text: json.result?.content[0].text as string, failed: Boolean(json.result?.isError) }
  }
  return { qa, nobody: { ask }, capsule, call, send: as(qa), services }
}

describe('a coding agent', () => {
  it('is introduced, told what there is, and answered in the version it speaks', async () => {
    const { send } = await start()
    const { json } = await send('initialize', { protocolVersion: '2025-06-18' })
    expect(json).toMatchObject({ id: 1, result: { protocolVersion: '2025-06-18', serverInfo: { name: 'playbug' } } })
    expect((await send('notifications/initialized', undefined, null)).status).toBe(202)
    const { tools } = (await send('tools/list')).json.result
    expect(tools).toHaveLength(6)
    expect(tools[1]).toMatchObject({
      name: 'read_session',
      inputSchema: { type: 'object', required: ['session'] },
      annotations: { readOnlyHint: true },
    })
    expect((await send('nonsense')).json.error.code).toBe(-32601)
  })

  it('reads a bug from its link: what failed, what it answered and a test for it', async () => {
    const { qa, call, capsule } = await start()
    const { text } = await call(qa, 'read_session', { session: `http://playbug.test/c/${capsule.id}?tab=network` })
    expect(text).toContain('Expected: The cart keeps its rows')
    expect(text).toContain('[e1] POST https://staging.shop.example/api/checkout → 500')
    expect(text).toContain('stock service unavailable')
    expect((await call(qa, 'read_request', { session: capsule.id, request: 'e1' })).text).toContain('curl -i -X POST')
    expect((await call(qa, 'write_test', { session: capsule.id })).text).toContain("test('Cart empties itself'")
    expect((await call(qa, 'find_sessions', { search: '/api/checkout 500' })).text).toContain(`/c/${capsule.id}`)
  })

  it('comments in somebody’s name, and not in nobody’s', async () => {
    const { qa, nobody, call, capsule } = await start()
    expect(await call(nobody, 'add_comment', { session: capsule.id, text: 'hi' })).toMatchObject({ failed: true })
    expect(await call(qa, 'add_comment', { session: capsule.id, text: 'Fixed on a branch' })).toMatchObject({
      failed: false,
    })
    expect((await qa.ask('GET', `/capsules/${capsule.id}/comments`)).json.comments).toMatchObject([{ author: 'qa' }])
    expect(await call(qa, 'read_session', { session: 'nothere' })).toMatchObject({ failed: true })
  })
})

describe('replaying with an edited answer', () => {
  it('serves the edit on that link only, and leaves the recording alone', async () => {
    const { qa, capsule } = await start()
    const made = async (changes: object[]) =>
      (await qa.ask('POST', `/capsules/${capsule.id}/links`, { hours: 1, changes })).json.token
    const edited = await made([{ exchangeId: 'e1', status: 200, body: '{"ok":true}' }])
    const plain = await made([])
    const down = await made([{ exchangeId: 'e1', failed: true }])
    const first = async (token: string) => (await qa.ask('GET', `/replay/${token}`)).json.exchanges[0]
    expect(await first(edited)).toMatchObject({ status: 200, resBody: '{"ok":true}', failed: false })
    expect(await first(plain)).toMatchObject({ status: 500 })
    expect(await first(down)).toMatchObject({ failed: true, status: 0 })
    expect((await qa.ask('GET', `/capsules/${capsule.id}`)).json.exchanges[0].status).toBe(500)
    expect(
      (await qa.ask('GET', `/capsules/${capsule.id}/links`)).json.links.map((l: { edited: number }) => l.edited).sort(),
    ).toEqual([0, 1, 1])
  })
})
