import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface FakeIssue {
  key: string
  fields: Record<string, unknown>
  status: string
  comments: string[]
  links: string[]
  files: number
  /** The bearer token that created it: who Jira would say filed it. */
  by: string
}

export const SERVICE_TOKEN = 'service-account-token'
const PEOPLE: Record<string, string> = { [SERVICE_TOKEN]: 'playbug-bot' }

const readBody = async (request: IncomingMessage): Promise<Buffer> => {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}

/**
 * A Jira Data Center small enough to read: issues that keep what they are sent, one
 * workflow, and a switch that takes it down. Tests only.
 */
export async function fakeJira() {
  const issues = new Map<string, FakeIssue>()
  const seen: { method: string; path: string; auth: string }[] = []
  const state = {
    /** Every call answers 503, as a Jira behind a proxy does while it restarts. */
    down: false,
    /** Creates the issue and then drops the connection, so the caller never hears its key. */
    dropAnswers: false,
    /** Refuses a create with this, as Jira refuses a missing field. */
    refuse: null as Record<string, string> | null,
    requiredField: false,
    transitions: ['To Do', 'In Progress', 'Done'],
  }

  const add = (fields: Record<string, unknown>, by = SERVICE_TOKEN, status = 'To Do'): FakeIssue => {
    const issue = { key: `SHOP-${issues.size + 1}`, fields, status, comments: [], links: [], files: 0, by }
    issues.set(issue.key, issue)
    return issue
  }

  const shape = (issue: FakeIssue) => ({
    id: issue.key,
    key: issue.key,
    fields: { issuetype: { name: 'Bug' }, labels: [], ...issue.fields, status: { name: issue.status } },
  })

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://jira.test')
    const method = request.method ?? 'GET'
    const auth = (request.headers.authorization ?? '').replace('Bearer ', '')
    const path = url.pathname.replace('/rest/api/2', '')
    seen.push({ method, path, auth })
    const raw = await readBody(request)
    const answer = (status: number, body?: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(body === undefined ? '' : JSON.stringify(body))
    }
    if (state.down) return answer(503, { errorMessages: ['Jira is starting'] })
    if (!PEOPLE[auth]) return answer(401, { errorMessages: ['You are not authenticated'] })

    if (path === '/serverInfo') return answer(200, { deploymentType: 'Server', version: '9.12.0' })
    if (path === '/myself') return answer(200, { name: PEOPLE[auth], displayName: PEOPLE[auth] })
    if (path === '/user') {
      const name = url.searchParams.get('username') ?? ''
      return answer(200, { displayName: name, emailAddress: `${name}@example.com` })
    }
    if (path.startsWith('/user/')) {
      return answer(
        200,
        Object.values(PEOPLE).map(name => ({ name, displayName: name })),
      )
    }
    if (path === '/project') return answer(200, [{ key: 'SHOP', name: 'Shop' }])
    if (path === '/priority') return answer(200, [{ name: 'Highest' }, { name: 'High' }])
    if (path === '/issue/createmeta/SHOP/issuetypes') return answer(200, { values: [{ id: '1', name: 'Bug' }] })
    if (path === '/issue/createmeta/SHOP/issuetypes/1') {
      return answer(200, {
        values: [
          { fieldId: 'summary', name: 'Summary', required: true },
          ...(state.requiredField
            ? [
                {
                  fieldId: 'customfield_9',
                  name: 'Team',
                  required: true,
                  schema: { type: 'option' },
                  allowedValues: [{ id: '7', value: 'Web' }],
                },
              ]
            : []),
        ],
      })
    }
    if (path === '/search') {
      const jql = url.searchParams.get('jql') ?? ''
      const text = jql.match(/text ~ "([^"]+)"/)?.[1]
      const found = [...issues.values()].filter(issue => !text || JSON.stringify(issue.fields).includes(text))
      return answer(200, { total: found.length, startAt: 0, issues: found.map(shape) })
    }
    if (path === '/issue' && method === 'POST') {
      if (state.refuse) return answer(400, { errorMessages: [], errors: state.refuse })
      const issue = add((JSON.parse(raw.toString()) as { fields: Record<string, unknown> }).fields, auth)
      if (state.dropAnswers) return request.socket.destroy()
      return answer(201, { id: issue.key, key: issue.key })
    }

    const [, key = '', rest = ''] = path.match(/^\/issue\/([A-Z]+-\d+)(\/.*)?$/) ?? []
    const issue = issues.get(key)
    if (!issue) return answer(404, { errorMessages: ['Issue Does Not Exist'] })
    if (rest === '/remotelink') {
      issue.links.push((JSON.parse(raw.toString()) as { object: { url: string } }).object.url)
      return answer(201, { id: 1 })
    }
    if (rest === '/comment') {
      issue.comments.push((JSON.parse(raw.toString()) as { body: string }).body)
      return answer(201, { id: '1' })
    }
    if (rest === '/attachments') {
      issue.files++
      return answer(200, [])
    }
    if (rest === '/transitions') {
      const steps = state.transitions
        .filter(name => name !== issue.status)
        .map(name => ({ id: name, name, to: { name } }))
      if (method === 'GET') return answer(200, { transitions: steps })
      issue.status = (JSON.parse(raw.toString()) as { transition: { id: string } }).transition.id
      return answer(204)
    }
    return answer(200, shape(issue))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    issues,
    seen,
    state,
    add,
    close: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}

export type FakeJira = Awaited<ReturnType<typeof fakeJira>>
