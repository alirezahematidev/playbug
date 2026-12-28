import { afterAll, describe, expect, it } from 'vitest'
import type { CapsuleFilters } from './db.js'
import { testCapsule, testServer, testStore } from './testing.js'

const { services, project, person } = await testServer()
const { store } = services
afterAll(() => services.sql.close())

const { user: sara } = await person('sara')
const { user: tom } = await person('tom')
const here = { projectId: project.id, deployment: 'staging' as const, reporterId: sara.id }

await store.insert(testCapsule({ id: 'aaaaaa' }), here)
await store.insert(testCapsule({ id: 'bbbbbb', severity: 'blocker' }), {
  ...here,
  deployment: 'production',
  reporterId: tom.id,
})
await store.insert(testCapsule({ id: 'cccccc', reporter: 'marcus', exchanges: [], logs: [] }))
await store.update('aaaaaa', { assigneeId: tom.id, status: 'triaged', jira: { key: 'W-1', url: 'u', syncedAt: 1 } })

const ids = async (filters: CapsuleFilters) => (await store.list(filters)).capsules.map(capsule => capsule.id).sort()

/**
 * Every filter is hand-written SQL that nothing type-checks, and a wrong one fails as an
 * inbox that says "nothing matches".
 */
describe('filtering sessions', () => {
  it.each<[string, CapsuleFilters, string[]]>([
    ['nothing', {}, ['aaaaaa', 'bbbbbb', 'cccccc']],
    ['project', { project: project.id }, ['aaaaaa', 'bbbbbb']],
    ['environment', { deployment: ['production'] }, ['bbbbbb']],
    ['several statuses', { status: ['triaged', 'open'] }, ['aaaaaa', 'bbbbbb', 'cccccc']],
    ['severity', { severity: ['blocker'] }, ['bbbbbb']],
    ['a reporter with an account', { reporter: tom.id }, ['bbbbbb']],
    ['a reporter without one', { reporter: 'marcus' }, ['cccccc']],
    ['assignee', { assignee: tom.id }, ['aaaaaa']],
    ['nobody assigned', { assignee: 'unassigned' }, ['bbbbbb', 'cccccc']],
    ['a ticket', { hasJira: true }, ['aaaaaa']],
    ['no ticket', { hasJira: false }, ['bbbbbb', 'cccccc']],
    ['build', { build: 'b41', project: project.id }, ['aaaaaa', 'bbbbbb']],
    ['the session itself left out', { route: '/cart', not: 'aaaaaa' }, ['bbbbbb', 'cccccc']],
    ['the ticket key', { search: 'w-1' }, ['aaaaaa']],
  ])('by %s', async (_name, filters, expected) => {
    expect(await ids(filters)).toEqual(expected)
    // Or the pager lies about the last page.
    expect((await store.list({ ...filters, limit: 1 })).total).toBe(expected.length)
  })

  it('groups the sessions that failed the same way', async () => {
    const first = await store.summary('aaaaaa')
    expect(first?.signature).toBeTruthy()
    expect(first?.cluster).toBe(2)
    expect(await ids({ signature: first?.signature ?? '' })).toEqual(['aaaaaa', 'bbbbbb'])
    expect((await store.summary('cccccc'))?.cluster).toBe(1)
  })
})

describe('what was recorded is searchable', () => {
  it('finds sessions by a call and how it answered', async () => {
    expect(await ids({ search: '/api/checkout 500' })).toEqual(['aaaaaa', 'bbbbbb'])
    expect(await ids({ search: '/api/checkout 404' })).toEqual([])
    expect(await ids({ search: 'stock service unavailable' })).toEqual(['aaaaaa', 'bbbbbb'])
    expect(await ids({ search: 'cart is undefined' })).toEqual(['aaaaaa', 'bbbbbb'])
  })

  it('forgets a deleted session’s traffic, and replaces a re-sent one’s', async () => {
    const once = testCapsule({ id: 'resent' })
    await store.insert(once, here)
    await store.insert({ ...once, exchanges: [], logs: [{ t: 1, level: 'error', text: 'only this' }] }, here)
    expect(await ids({ search: 'only this' })).toEqual(['resent'])
    expect(await ids({ search: '/api/checkout 500' })).not.toContain('resent')
    await store.remove('resent')
    expect(await ids({ search: 'only this' })).toEqual([])
  })
})

describe('sending a session again', () => {
  it('keeps what people did to it, and says it is not new', async () => {
    expect(await store.insert(testCapsule({ id: 'aaaaaa', title: 'sent twice' }), here)).toEqual({ created: false })
    expect(await store.summary('aaaaaa')).toMatchObject({
      title: 'Cart empties itself',
      status: 'triaged',
      assigneeId: tom.id,
      jira: { key: 'W-1' },
    })
  })

  it('refuses an id that is somebody else’s session, and leaves theirs alone', async () => {
    const theirs = await store.get('bbbbbb')
    await expect(store.insert(testCapsule({ id: 'bbbbbb', exchanges: [] }), here)).rejects.toThrow('somebody else')
    expect((await store.get('bbbbbb'))?.exchanges).toEqual(theirs?.exchanges)
  })
})

/**
 * A search term is a literal, not a pattern.
 *
 * `%` and `_` are LIKE's wildcards and QA types both — "100%", "checkout_v2".
 * Unescaped, the filter answers a wider question than the one asked and looks
 * like it worked.
 *
 * Its own store, so these rows do not change what the fixture above contains.
 */
describe('searching sessions', async () => {
  const searches = await testStore()
  afterAll(() => searches.close())

  for (const [id, title] of [
    ['eeeeee', '100% discount broken'],
    ['ffffff', '100 items in the basket'],
    ['gggggg', 'checkout_v2 crash'],
    ['hhhhhh', 'checkoutXv2 crash'],
  ]) {
    await searches.insert(testCapsule({ id, title, exchanges: [], logs: [] }))
  }

  const found = async (search: string) => (await searches.list({ search })).capsules.map(capsule => capsule.id).sort()

  it('treats % as a character, not "match anything"', async () => {
    expect(await found('100%')).toEqual(['eeeeee'])
  })

  it('treats _ as a character, not "match one of anything"', async () => {
    expect(await found('checkout_v2')).toEqual(['gggggg'])
  })

  it('still matches an ordinary term across the fields it covers', async () => {
    expect(await found('100')).toEqual(['eeeeee', 'ffffff'])
  })
})
