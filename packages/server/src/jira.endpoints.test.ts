import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { type JiraSettings, jiraConnectionSchema, jiraMappingSchema } from '@playbug/core'
import { afterEach, describe, expect, it } from 'vitest'
import { createStandaloneIssue, listEpics, listLabels, listSprints, searchPeople } from './jira.js'

/**
 * The three greenhopper endpoints, against a Jira that answers them.
 *
 * These are the only routes in this file that cannot be checked by reading the
 * code: everything about them — the path, the query, the shape that comes back —
 * is a fact about a Data Center install, and getting any of it wrong shows up as
 * an empty dropdown rather than as an error. So a fake Jira answers with the real
 * payloads, and the requests it receives are asserted too. If a picker is empty
 * against a real instance after this, the parsing is not why.
 */
let jira: Server | null = null

/** A canned body, or one computed from the query — which is how a page is answered. */
type JiraRoute = object | ((query: URLSearchParams) => unknown)

afterEach(() => {
  jira?.close()
  jira = null
})

interface Received {
  path: string
  query: URLSearchParams
  auth?: string
}

/**
 * Answers the routes given, records every request, 404s anything else. A route
 * may be a function of the query, which is how a paginated one is answered.
 */
async function fakeJira(routes: Record<string, JiraRoute>): Promise<{ settings: JiraSettings; seen: Received[] }> {
  const seen: Received[] = []
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://jira.test')
    // Not the one-time "where do you live" probe: it is the client's, not the endpoint's.
    if (url.pathname !== '/rest/api/2/serverInfo') {
      seen.push({ path: url.pathname, query: url.searchParams, auth: request.headers.authorization })
    }
    const route = routes[url.pathname]
    const body = typeof route === 'function' ? route(url.searchParams) : route
    response.writeHead(body === undefined ? 404 : 200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(body ?? { errorMessages: ['Not Found'] }))
  })
  jira = server
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))

  const port = (server.address() as AddressInfo).port
  const settings: JiraSettings = {
    ...jiraConnectionSchema.parse({ enabled: true, baseUrl: `http://127.0.0.1:${port}` }),
    ...jiraMappingSchema.parse({ projectKey: 'SHOP' }),
    apiToken: 'a-personal-access-token',
  }
  return { settings, seen }
}

describe('epics, from the Epic Link picker', () => {
  // What /rest/greenhopper/1.0/epics answers with: grouped lists, "Suggestions"
  // first, and the same epics repeated in the group after it.
  const epics = {
    epicLists: [
      {
        listDescriptor: 'Suggestions',
        epicNames: [
          { key: 'SHOP-101', name: 'Checkout rebuild', isDone: false },
          { key: 'SHOP-102', name: 'Size guide', isDone: false },
        ],
      },
      {
        listDescriptor: 'All epics',
        epicNames: [
          { key: 'SHOP-101', name: 'Checkout rebuild', isDone: false },
          { key: 'SHOP-9', name: 'Shipped last quarter', isDone: true },
          { key: 'SHOP-77', name: 'Another squad', isDone: false },
        ],
      },
    ],
    total: 4,
  }

  it('asks the path and the query Jira serves, with the token', async () => {
    const { settings, seen } = await fakeJira({ '/rest/greenhopper/1.0/epics': epics })
    await listEpics(settings)

    const request = seen.find(entry => entry.path === '/rest/greenhopper/1.0/epics')
    expect(request, `never called the epic picker; called ${seen.map(s => s.path).join(', ')}`).toBeTruthy()
    expect(request?.query.get('projectKey')).toBe('SHOP')
    expect(request?.query.get('hideDone')).toBe('true')
    expect(request?.query.get('maxResults')).toBe('100')
    // A PAT is a bearer. Basic auth here answers 401 and the picker goes empty.
    expect(request?.auth).toBe('Bearer a-personal-access-token')
  })

  it('offers the suggestions, without the duplicates or the done ones', async () => {
    const { settings } = await fakeJira({ '/rest/greenhopper/1.0/epics': epics })
    expect(await listEpics(settings)).toEqual([
      { key: 'SHOP-101', summary: 'Checkout rebuild' },
      { key: 'SHOP-102', summary: 'Size guide' },
    ])
  })

  it('falls back to the JQL search when this Jira has no greenhopper', async () => {
    const { settings, seen } = await fakeJira({
      '/rest/api/2/search': { issues: [{ key: 'SHOP-5', fields: { summary: 'An epic issue' } }] },
    })
    expect(await listEpics(settings)).toEqual([{ key: 'SHOP-5', summary: 'An epic issue' }])
    expect(seen.map(entry => entry.path)).toContain('/rest/greenhopper/1.0/epics')
  })
})

describe('sprints, from the sprint picker', () => {
  // The picker splits its answer: `suggestions` are the open sprints, which is
  // the whole question, and `allMatches` is everything else it can see.
  const picker = {
    suggestions: [{ id: 4821, name: 'Fashion 1st sprint 6', stateKey: 'ACTIVE', boardName: 'Fashion board' }],
    allMatches: [
      { id: 4821, name: 'Fashion 1st sprint 6', stateKey: 'ACTIVE', boardName: 'Fashion board' },
      { id: 4900, name: 'Fashion 1st sprint 7', stateKey: 'FUTURE', boardName: 'Fashion board' },
    ],
  }

  it('asks the picker first, and reads the sprint out of it', async () => {
    const { settings, seen } = await fakeJira({ '/rest/greenhopper/1.0/sprint/picker': picker })
    expect(await listSprints(settings)).toEqual([
      { id: 4821, name: 'Fashion 1st sprint 6', state: 'active', board: 'Fashion board' },
      { id: 4900, name: 'Fashion 1st sprint 7', state: 'future', board: 'Fashion board' },
    ])
    expect(seen[0]?.path).toBe('/rest/greenhopper/1.0/sprint/picker')
  })

  it('falls back to the boards when the picker answers with nothing', async () => {
    // A picker with no issue context can answer 200 with two empty arrays, which
    // is not an error and is also not an answer.
    const { settings } = await fakeJira({
      '/rest/greenhopper/1.0/sprint/picker': { suggestions: [], allMatches: [] },
      '/rest/greenhopper/1.0/rapidviews/list': {
        views: [
          { id: 7, name: 'Fashion board', filter: { query: 'project = SHOP ORDER BY Rank ASC' } },
          { id: 8, name: 'Somebody else', filter: { query: 'project = OTHER' } },
        ],
      },
      '/rest/greenhopper/1.0/sprintquery/7': {
        sprints: [{ id: 4821, name: 'Fashion 1st sprint 6', state: 'ACTIVE' }],
      },
    })
    expect(await listSprints(settings)).toEqual([
      { id: 4821, name: 'Fashion 1st sprint 6', state: 'active', board: 'Fashion board' },
    ])
  })

  it('says why rather than coming back empty when every route refuses', async () => {
    const { settings } = await fakeJira({})
    // Empty is a fact about the project; refused is somebody's job to fix, and an
    // empty dropdown cannot tell them apart.
    await expect(listSprints(settings)).rejects.toThrow(/sprintsBy/)
  })
})

describe('labels', () => {
  /**
   * The picker showing twenty labels out of three hundred is the reason the
   * paginated endpoint goes first: `/labels/suggest` caps its answer and takes no
   * `maxResults`, so a short list from it is indistinguishable from a complete one.
   */
  it('walks every page of the label endpoint', async () => {
    const many = Array.from({ length: 1000 }, (_, index) => `label-${index}`)
    const { settings, seen } = await fakeJira({
      '/rest/api/2/label': query =>
        query.get('startAt') === '0'
          ? { values: many, isLast: false }
          : { values: ['zebra', 'checkout'], isLast: true },
      '/rest/api/1.0/labels/suggest': { suggestions: [{ label: 'only-twenty-of-these' }] },
    })

    const labels = await listLabels(settings)
    expect(labels).toHaveLength(1002)
    expect(labels.at(-1)).toBe('zebra')
    expect(labels).toContain('checkout')
    // Two pages, and the capped endpoint is never asked once this one answers.
    expect(seen.map(request => request.path)).toEqual(['/rest/api/2/label', '/rest/api/2/label'])
  })

  it('falls back to the suggest endpoint on a Jira without the other one', async () => {
    const { settings, seen } = await fakeJira({
      '/rest/api/1.0/labels/suggest': { suggestions: [{ label: 'regression' }, { label: 'checkout' }] },
    })
    expect(await listLabels(settings)).toEqual(['checkout', 'regression'])
    expect(seen.at(-1)?.path).toBe('/rest/api/1.0/labels/suggest')
  })
})

/**
 * A Jira configured on `http://` whose load balancer 302s every request to
 * `https://`. Following a 302 turns a POST into a GET, so
 * filing an issue arrived as `GET /rest/api/2/issue` and Jira answered 405, while
 * every read still worked. The client asks once where Jira lives and goes there.
 */
describe('a Jira behind a redirect to another origin', () => {
  it('files the issue as a POST at the address it redirects to', async () => {
    const received: { method?: string; path?: string; body: string; auth?: string }[] = []
    const real = createServer((request, response) => {
      let body = ''
      request.on('data', chunk => {
        body += chunk
      })
      request.on('end', () => {
        received.push({ method: request.method, path: request.url, body, auth: request.headers.authorization })
        if (request.url === '/rest/api/2/issue' && request.method === 'POST') {
          response.writeHead(201, { 'content-type': 'application/json' })
          return response.end(JSON.stringify({ id: '1', key: 'SHOP-1' }))
        }
        response.writeHead(request.method === 'GET' && request.url === '/rest/api/2/issue' ? 405 : 200, {
          'content-type': 'application/json',
        })
        response.end('{}')
      })
    })
    await new Promise<void>(resolve => real.listen(0, '127.0.0.1', resolve))
    const realBase = `http://127.0.0.1:${(real.address() as AddressInfo).port}`

    const balancer = createServer((request, response) => {
      response.writeHead(302, { location: `${realBase}${request.url}` })
      response.end()
    })
    jira = balancer
    await new Promise<void>(resolve => balancer.listen(0, '127.0.0.1', resolve))
    const { port } = balancer.address() as AddressInfo
    const settings: JiraSettings = {
      ...jiraConnectionSchema.parse({ enabled: true, baseUrl: `http://127.0.0.1:${port}` }),
      ...jiraMappingSchema.parse({ projectKey: 'SHOP' }),
      apiToken: 'a-personal-access-token',
    }

    try {
      const ref = await createStandaloneIssue(settings, { summary: 'Checkout total is wrong' })
      expect(ref.key).toBe('SHOP-1')
      const create = received.find(request => request.path === '/rest/api/2/issue')
      expect(create).toMatchObject({ method: 'POST', auth: 'Bearer a-personal-access-token' })
      expect(create?.body).toContain('Checkout total is wrong')
    } finally {
      real.close()
    }
  })
})

describe('people, from the assignable search', () => {
  const directory = [
    { name: 'a.abbasi', displayName: 'Abbas Abbasi' },
    { name: 'z.zand', displayName: 'Zahra Zand' },
    { displayName: 'An app user with no username' },
  ]
  const route = (query: URLSearchParams) =>
    directory.filter(user => !query.get('username') || user.name?.includes(query.get('username') as string))

  it('sends what was typed to Jira rather than filtering the first page', async () => {
    const { settings, seen } = await fakeJira({ '/rest/api/2/user/assignable/search': route })
    expect(await searchPeople(settings, ' zand ')).toEqual([{ name: 'z.zand', displayName: 'Zahra Zand' }])
    expect(seen[0]?.query.get('username')).toBe('zand')
    expect(seen[0]?.query.get('project')).toBe('SHOP')
  })

  it('leaves out anyone a ticket could not be assigned to by name', async () => {
    const { settings } = await fakeJira({ '/rest/api/2/user/assignable/search': route })
    expect((await searchPeople(settings)).map(user => user.name)).toEqual(['a.abbasi', 'z.zand'])
  })

  it('uses the Cloud parameter on Cloud, which refuses the Server one', async () => {
    const { settings, seen } = await fakeJira({ '/rest/api/2/user/assignable/search': [] })
    await searchPeople({ ...settings, authMode: 'basic', email: 'qa@example.com' }, 'zand')
    expect(seen[0]?.query.get('query')).toBe('zand')
    expect(seen[0]?.query.has('username')).toBe(false)
  })
})
