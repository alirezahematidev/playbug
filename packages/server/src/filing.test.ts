import { jiraMappingSchema } from '@playbug/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type FakeJira, fakeJira, SERVICE_TOKEN } from './fake-jira.js'
import { forgetResolvedBases } from './jira.js'
import { statusFromTicket, syncLinks } from './links.js'
import { TEST_URL, testCapsule, testServer } from './testing.js'

let jira: FakeJira
beforeEach(async () => {
  forgetResolvedBases()
  jira = await fakeJira()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  jira.close()
  vi.restoreAllMocks()
})

/** A server whose project files into the fake Jira, with one session waiting to be filed. */
async function connected(options: Parameters<typeof testServer>[0] = {}) {
  const server = await testServer(options)
  const { services, project, person } = server
  const [admin, sara] = [server.owner, await person('sara')]
  const saved = await admin.ask('PUT', '/jira', {
    connection: { enabled: true, baseUrl: jira.url },
    token: SERVICE_TOKEN,
  })
  expect(saved.status).toBe(200)
  await services.projects.update(project.id, {
    ...project,
    config: { ...project.config, jira: jiraMappingSchema.parse({ projectKey: 'SHOP' }) },
  })
  const capsule = testCapsule({ note: 'Only with an expired card.' })
  await sara.ask('POST', '/capsules', capsule)
  const { id } = capsule
  return {
    ...server,
    admin,
    sara,
    id,
    file: (body: object = {}) => sara.ask('POST', `/capsules/${id}/jira`, body),
    session: async () => (await sara.ask('GET', `/capsules/${id}`)).json,
  }
}

describe('filing a ticket', () => {
  it('writes it, links both ways and triages the session', async () => {
    const { file, session, id } = await connected()
    expect(await file({ labels: ['two words'] })).toMatchObject({
      status: 201,
      json: { state: 'filed', ref: { key: 'SHOP-1', url: `${jira.url}/browse/SHOP-1` } },
    })
    const issue = jira.issues.get('SHOP-1')
    expect(issue).toMatchObject({
      by: SERVICE_TOKEN,
      links: [`${TEST_URL}/c/${id}`],
      fields: {
        summary: 'Cart empties itself',
        issuetype: { name: 'Bug' },
        priority: { name: 'High' },
        labels: ['playbug-session', 'two-words'],
      },
    })
    expect(String(issue?.fields.description)).toContain(`${TEST_URL}/c/${id}`)
    // Filed with the owner's token, so the ticket names who it was for.
    expect(String(issue?.fields.description)).toContain('sara')
    expect(await session()).toMatchObject({ status: 'triaged', jira: { key: 'SHOP-1' }, pendingTicket: null })
  })

  it('names the owner as Jira already does, because the token is theirs', async () => {
    const { admin, id } = await connected()
    const { json } = await admin.ask('POST', `/capsules/${id}/jira/preview`, {})
    expect(json.asPerson).toBe(true)
    await admin.ask('POST', `/capsules/${id}/jira`, {})
    expect(jira.issues.get('SHOP-1')?.fields.reporter).toEqual({ name: 'playbug-bot' })
  })

  it('makes one ticket however often it is asked', async () => {
    const { file } = await connected()
    const answers = await Promise.all([file(), file(), file()])
    await file()
    expect(new Set(answers.map(answer => answer.json.ref.key))).toEqual(new Set(['SHOP-1']))
    expect(jira.issues.size).toBe(1)
  })

  it('previews the ticket without making one', async () => {
    const { sara, id } = await connected()
    const { json } = await sara.ask('POST', `/capsules/${id}/jira/preview`, {})
    expect(json).toMatchObject({ project: 'SHOP', summary: 'Cart empties itself', priority: 'High', asPerson: false })
    expect(json.description).toContain('Only with an expired card.')
    expect(jira.issues.size).toBe(0)
  })

  it('says what Jira refused, and does not queue what only a person can fix', async () => {
    const { file, session } = await connected()
    jira.state.refuse = { customfield_9: 'Team is required.' }
    const refused = await file()
    expect(refused.status).toBe(502)
    expect(refused.json.error).toContain('Team is required.')
    expect((await session()).pendingTicket).toBeNull()
    jira.state.refuse = null
    expect((await file({ fields: { customfield_9: { id: '7' } } })).status).toBe(201)
    expect(jira.issues.get('SHOP-1')?.fields.customfield_9).toEqual({ id: '7' })
  })

  it('names the fields this Jira needs before anybody hits them', async () => {
    const { sara, project } = await connected()
    jira.state.requiredField = true
    const { json } = await sara.ask('GET', `/jira/meta?project=${project.id}`)
    expect(json.required).toEqual([
      { id: 'customfield_9', name: 'Team', type: 'option', options: [{ id: '7', name: 'Web' }] },
    ])
  })

  it('refuses to put a localhost link in a ticket', async () => {
    const { file } = await connected({ publicUrlDefaulted: true })
    expect(await file()).toMatchObject({ status: 400, json: { reason: 'public-url' } })
  })
})

describe('a Jira that is down', () => {
  const HOUR = 3_600_000

  it('delays the ticket and never loses it', async () => {
    const { file, session, services } = await connected()
    jira.state.down = true
    expect(await file()).toMatchObject({ status: 202, json: { state: 'pending' } })
    expect((await session()).pendingTicket).toMatchObject({ error: expect.any(String) })
    // Not due yet, then due and still down, then back.
    expect(await services.filing.retryDue()).toEqual({ filed: 0, waiting: 0 })
    expect(await services.filing.retryDue(Date.now() + HOUR)).toEqual({ filed: 0, waiting: 1 })
    jira.state.down = false
    expect(await services.filing.retryDue(Date.now() + HOUR)).toEqual({ filed: 1, waiting: 0 })
    expect(await session()).toMatchObject({ jira: { key: 'SHOP-1' }, pendingTicket: null, status: 'triaged' })
    expect(await services.filing.retryDue(Date.now() + HOUR)).toEqual({ filed: 0, waiting: 0 })
  })

  it('finds the ticket it made when it never heard the answer', async () => {
    const { file, session, services } = await connected()
    jira.state.dropAnswers = true
    expect((await file()).json.state).toBe('pending')
    jira.state.dropAnswers = false
    await services.filing.retryDue(Date.now() + HOUR)
    expect(jira.issues.size).toBe(1)
    expect((await session()).jira.key).toBe('SHOP-1')
  })

  it('stops when somebody says so', async () => {
    const { file, sara, id, services } = await connected()
    jira.state.down = true
    await file()
    await sara.ask('DELETE', `/capsules/${id}/jira/pending`)
    jira.state.down = false
    expect(await services.filing.retryDue(Date.now() + HOUR)).toEqual({ filed: 0, waiting: 0 })
    expect(jira.issues.size).toBe(0)
  })
})

describe('where the Jira token goes', () => {
  it('stays on the host it was saved for', async () => {
    const { admin } = await connected()
    const other = await fakeJira()
    try {
      const connection = { enabled: true, baseUrl: other.url }
      expect((await admin.ask('POST', '/jira/test', { connection })).json.reason).toBe('no-token')
      expect((await admin.ask('PUT', '/jira', { connection })).json.reason).toBe('no-token')
      // Round the side, through the settings that also carry the address.
      const { json } = await admin.ask('GET', '/settings')
      await admin.ask('PUT', '/settings', { ...json.settings, jira: connection })
      expect((await admin.ask('GET', '/jira')).json.token.configured).toBe(false)
      expect((await admin.ask('GET', '/jira/projects')).status).toBe(400)
      expect(other.seen).toEqual([])
    } finally {
      other.close()
    }
  })

  it('is tested with the saved one when the host is the same', async () => {
    const { admin } = await connected()
    const connection = { enabled: true, baseUrl: `${jira.url}/` }
    expect((await admin.ask('POST', '/jira/test', { connection })).json.ok).toBe(true)
  })
})

describe('a session and its ticket', () => {
  it('move together, whichever was moved', async () => {
    const { sara, admin, id, file, session, services } = await connected()
    await admin.ask('PATCH', '/me', { jiraUsername: 'playbug-bot' })
    await file()
    const issue = jira.issues.get('SHOP-1')
    if (!issue) throw new Error('nothing was filed')
    const move = (body: object) => sara.ask('PATCH', `/capsules/${id}`, body)

    expect((await move({ status: 'fixed' })).json.jiraNotice).toBeNull()
    expect(issue.status).toBe('Done')
    // The ticket agrees already, so a sync is not news.
    await syncLinks(services.links)
    expect((await session()).status).toBe('fixed')

    issue.status = 'In Progress'
    await syncLinks(services.links)
    expect((await session()).status).toBe('reopened')
    issue.status = 'Done'
    issue.fields.assignee = { name: 'playbug-bot' }
    await syncLinks(services.links)
    expect(await session()).toMatchObject({ status: 'fixed', assigneeId: admin.user.id })
  })

  it('keep an edit made here when the ticket did not change', async () => {
    const { sara, id, file, session, services } = await connected()
    await file()
    await syncLinks(services.links)
    await sara.ask('PATCH', `/capsules/${id}`, { title: 'A better title', note: 'and a better note', tags: ['x'] })
    await syncLinks(services.links)
    expect(await session()).toMatchObject({ title: 'A better title', note: 'and a better note', tags: ['x'] })
    const issue = jira.issues.get('SHOP-1')
    if (issue) issue.fields.summary = 'Renamed in Jira'
    await syncLinks(services.links)
    expect(await session()).toMatchObject({ title: 'Renamed in Jira', note: 'and a better note' })
  })

  it('stay apart, and say so, when the workflow has no such step', async () => {
    const { sara, id, file, session } = await connected()
    await file()
    jira.state.transitions = ['To Do']
    const moved = await sara.ask('PATCH', `/capsules/${id}`, { status: 'fixed' })
    expect(moved.json.jiraNotice).toContain('SHOP-1 is "To Do"')
    expect((await session()).status).toBe('fixed')
  })

  it('can be one ticket and several sessions', async () => {
    const { sara, id, file } = await connected()
    await file()
    const second = testCapsule()
    await sara.ask('POST', '/capsules', second)
    const linked = await sara.ask('POST', `/capsules/${second.id}/jira/link`, { key: 'shop-1' })
    expect(linked).toMatchObject({ status: 200, json: { ref: { key: 'SHOP-1' }, jiraNotice: null } })
    expect(jira.issues.get('SHOP-1')?.comments).toEqual([expect.stringContaining(`${TEST_URL}/c/${second.id}`)])
    const gone = await sara.ask('POST', `/capsules/${second.id}/jira/link`, { key: 'SHOP-99' })
    expect(gone).toMatchObject({ status: 410, json: { gone: true } })

    const { json } = await sara.ask('GET', '/jira/issues')
    expect(json.issues[0].sessions.map((session: { id: string }) => session.id).sort()).toEqual([id, second.id].sort())
    await sara.ask('DELETE', `/capsules/${second.id}/jira`)
    expect((await sara.ask('GET', `/capsules/${second.id}`)).json.jira).toBeNull()
    expect(jira.issues.size).toBe(1)
  })
})

describe('what a ticket’s status means', () => {
  const lists = { doneStatuses: ['Done'], activeStatuses: ['In Progress'] }
  it.each([
    ['open', 'Done', 'fixed'],
    ['open', 'In Progress', 'in_progress'],
    ['open', 'To Do', undefined],
    ['fixed', 'To Do', 'reopened'],
    ['verified', 'In Progress', 'reopened'],
    // QA's own verdict stands.
    ['cannot_reproduce', 'Done', undefined],
    ['wont_fix', 'In Progress', undefined],
    ['verified', 'Done', undefined],
    ['open', undefined, undefined],
  ] as const)('%s with a ticket in %s', (status, ticket, expected) => {
    expect(statusFromTicket(status, ticket, lists)).toBe(expected)
  })
})
