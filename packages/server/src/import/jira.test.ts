import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { gzipSync } from 'node:zlib'
import { capsuleSchema, type JiraSettings, jiraConnectionSchema, jiraMappingSchema } from '@playbug/core'
import { afterEach, describe, expect, it } from 'vitest'
import { JiraConfigError } from '../jira.js'
import { attachmentUrl, listRestorable, restoredStatus, restoreTicket } from './jira.js'

/**
 * Restore's Jira half, over HTTP, against a Jira that behaves like the one the
 * deployment talks to.
 *
 * The detail that matters: Jira writes attachment links from its *own* base URL,
 * and that is not the address this server was configured to reach it on. Here the
 * links name an origin that does not resolve at all, so the only way a session
 * comes back is by being fetched from the configured one — with the credential,
 * which the fake refuses to serve without.
 */
let jira: Server | null = null

afterEach(() => {
  // A search left hanging on purpose holds its socket open, and `close` waits for it.
  jira?.closeAllConnections()
  jira?.close()
  jira = null
})

const TOKEN = 'a-personal-access-token'
/** Where the fake Jira says its attachments live. `.invalid` never resolves. */
const ELSEWHERE = 'https://jira.elsewhere.invalid'

const session = (id: string) =>
  capsuleSchema.parse({
    id,
    createdAt: Date.now() - 3_600_000,
    title: 'what QA called it',
    status: 'open',
    environment: { url: 'https://staging/cart', route: '/cart', viewport: { w: 1, h: 1, dpr: 1 }, userAgent: 'x' },
    exchanges: [
      {
        id: 'e1',
        t: 10,
        method: 'POST',
        url: 'https://staging/api/cart',
        status: 500,
        reqHeaders: {},
        resHeaders: {},
        duration: 5,
      },
    ],
  })

interface Issue {
  key: string
  status: string
  id: string
  /** What the session attachment's URL answers with, when not the session itself. */
  body?: { type: string; data: Buffer }
}

/** `hangSearch`: the search is read and never answered, as a Jira under load does. */
async function fakeJira(issues: Issue[], { hangSearch = false } = {}) {
  const seen: { path: string; auth?: string }[] = []
  const files = new Map<string, { type: string; data: Buffer }>()
  for (const issue of issues) {
    files.set(
      `/secure/attachment/1/koala-session-${issue.id}.json.gz`,
      issue.body ?? {
        type: 'application/gzip',
        data: gzipSync(JSON.stringify({ ...session(issue.id), domEvents: [] })),
      },
    )
    files.set(`/secure/attachment/2/koala-dom-${issue.id}.json.gz`, {
      type: 'application/gzip',
      data: gzipSync(JSON.stringify([{ type: 4, data: {}, timestamp: 1 }])),
    })
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://jira.test')
    seen.push({ path: url.pathname, auth: request.headers.authorization })
    if (request.headers.authorization !== `Bearer ${TOKEN}`) {
      response.writeHead(401, { 'content-type': 'application/json' })
      return response.end(JSON.stringify({ errorMessages: ['You are not authenticated'] }))
    }
    if (url.pathname === '/rest/api/2/search') {
      if (hangSearch) return
      // Jira matches the label exactly, so asking for the new name finds nothing version 1 filed.
      const found = url.searchParams.get('jql')?.includes('labels = "koala-session"') ? issues : []
      response.writeHead(200, { 'content-type': 'application/json' })
      return response.end(
        JSON.stringify({
          total: found.length,
          issues: found.map(issue => ({
            key: issue.key,
            fields: {
              summary: `${issue.key} as it is called now`,
              status: { name: issue.status },
              labels: ['koala-session', 'checkout'],
              created: new Date(Date.now() - 3_000_000).toISOString(),
              attachment: [
                {
                  filename: `koala-session-${issue.id}.json.gz`,
                  content: `${ELSEWHERE}/secure/attachment/1/koala-session-${issue.id}.json.gz`,
                },
                {
                  filename: `koala-dom-${issue.id}.json.gz`,
                  content: `${ELSEWHERE}/secure/attachment/2/koala-dom-${issue.id}.json.gz`,
                },
              ],
            },
          })),
        }),
      )
    }
    const file = files.get(url.pathname)
    if (!file) {
      response.writeHead(404)
      return response.end()
    }
    response.writeHead(200, { 'content-type': file.type })
    response.end(file.data)
  })
  jira = server
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  const settings: JiraSettings = {
    ...jiraConnectionSchema.parse({ enabled: true, baseUrl: `http://127.0.0.1:${port}` }),
    ...jiraMappingSchema.parse({ projectKey: 'SHOP' }),
    apiToken: TOKEN,
  }
  return { settings, seen }
}

describe('reading a session back off its ticket', () => {
  it('fetches the attachments from the configured Jira, with the credential', async () => {
    const { settings, seen } = await fakeJira([{ key: 'SHOP-7', status: 'To Do', id: 'abc123' }])
    const { tickets } = await listRestorable(settings)
    expect(tickets).toMatchObject([{ key: 'SHOP-7', id: 'abc123' }])
    expect(tickets[0]?.created).toBeGreaterThan(0)

    const capsule = await restoreTicket(settings, tickets[0] as (typeof tickets)[number])
    // Both files came from the fake, which is only reachable at the configured
    // address — the links themselves point at a host that does not exist.
    expect(seen.map(entry => entry.path)).toContain('/secure/attachment/1/koala-session-abc123.json.gz')
    expect(seen.map(entry => entry.path)).toContain('/secure/attachment/2/koala-dom-abc123.json.gz')
    expect(seen.every(entry => entry.auth === `Bearer ${TOKEN}`)).toBe(true)

    expect(capsule.domEvents).toHaveLength(1)
    expect(capsule.exchanges).toHaveLength(1)
    expect(capsule.title).toBe('SHOP-7 as it is called now')
    expect(capsule.tags).toEqual(['checkout'])
    expect(capsule.jira).toMatchObject({ key: 'SHOP-7', status: 'To Do' })
  })

  it('comes back triaged, which is what filing made it, not the open its file says', async () => {
    const { settings } = await fakeJira([{ key: 'SHOP-8', status: 'In Progress', id: 'def456' }])
    const [ticket] = (await listRestorable(settings)).tickets
    expect((await restoreTicket(settings, ticket as NonNullable<typeof ticket>)).status).toBe('triaged')
  })

  it('comes back fixed when its ticket is done, rather than flipping five minutes later', async () => {
    const { settings } = await fakeJira([{ key: 'SHOP-9', status: 'Done', id: 'ghi789' }])
    const [ticket] = (await listRestorable(settings)).tickets
    expect((await restoreTicket(settings, ticket as NonNullable<typeof ticket>)).status).toBe('fixed')
  })

  it('says what came back when it is not the attachment at all', async () => {
    const login = { type: 'text/html;charset=UTF-8', data: Buffer.from('<!DOCTYPE html><title>Log in</title>') }
    const { settings } = await fakeJira([{ key: 'SHOP-10', status: 'To Do', id: 'jkl012', body: login }])
    const [ticket] = (await listRestorable(settings)).tickets
    await expect(restoreTicket(settings, ticket as NonNullable<typeof ticket>)).rejects.toThrow(/text\/html/)
  })

  it('gives up on a search Jira does not answer, and says that is what happened', async () => {
    // The search used to have no limit, so a slow Jira held the restore request
    // open until the gateway in front of the server answered with its own page.
    const { settings } = await fakeJira([], { hangSearch: true })
    await expect(listRestorable(settings, { timeoutMs: 200 })).rejects.toThrow(
      'Jira did not finish listing SHOP tickets within 0.2s',
    )
  })

  it('refuses to ask Jira anything without a token, and says that is why', async () => {
    const { settings, seen } = await fakeJira([])
    const without = { ...settings, apiToken: '' }
    await expect(listRestorable(without)).rejects.toBeInstanceOf(JiraConfigError)
    await expect(listRestorable(without)).rejects.toMatchObject({ reason: 'no-token' })
    // Nothing was sent: an anonymous request is answered, not refused, and the
    // answer is "the project does not exist".
    expect(seen).toEqual([])
  })
})

describe('where an attachment is fetched from', () => {
  it('moves a link onto the configured origin and keeps its path', () => {
    expect(attachmentUrl('https://jira.example.com/secure/attachment/1/a.json.gz', 'http://jira.example.com')).toBe(
      'http://jira.example.com/secure/attachment/1/a.json.gz',
    )
  })

  it('leaves a link on the configured origin alone', () => {
    expect(attachmentUrl('https://jira.corp/secure/attachment/1/a.gz?x=1', 'https://jira.corp/')).toBe(
      'https://jira.corp/secure/attachment/1/a.gz?x=1',
    )
  })

  it('keeps a context path the link already carries', () => {
    expect(attachmentUrl('https://jira.internal/jira/secure/attachment/1/a.gz', 'https://proxy.corp/jira')).toBe(
      'https://proxy.corp/jira/secure/attachment/1/a.gz',
    )
  })

  it('adds the configured context path when the link has none', () => {
    expect(attachmentUrl('https://jira.internal/secure/attachment/1/a.gz', 'https://proxy.corp/jira/')).toBe(
      'https://proxy.corp/jira/secure/attachment/1/a.gz',
    )
  })

  it('resolves a relative link against the configured Jira', () => {
    expect(attachmentUrl('/secure/attachment/1/a.gz', 'http://127.0.0.1:9')).toBe(
      'http://127.0.0.1:9/secure/attachment/1/a.gz',
    )
  })

  it('hands back something it cannot parse unchanged, for the download to report', () => {
    expect(attachmentUrl('not a url', 'also not a url')).toBe('not a url')
  })
})

describe('the status a restored session carries', () => {
  const done = ['Done', 'Closed']
  it('is triaged for an open session on a live ticket', () => {
    expect(restoredStatus('open', 'To Do', done)).toBe('triaged')
  })
  it('is fixed for any session whose ticket is done', () => {
    expect(restoredStatus('open', 'Done', done)).toBe('fixed')
    expect(restoredStatus('wont_fix', 'Closed', done)).toBe('fixed')
  })
  it("keeps QA's own verdict on a live ticket", () => {
    expect(restoredStatus('cannot_reproduce', 'To Do', done)).toBe('cannot_reproduce')
    expect(restoredStatus('in_progress', 'In Progress', done)).toBe('in_progress')
  })
  it('reads something unknown as open, and so as triaged', () => {
    expect(restoredStatus('bogus', undefined, done)).toBe('triaged')
  })
})
