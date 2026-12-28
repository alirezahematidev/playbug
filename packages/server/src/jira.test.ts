import { defaultSettings, jiraMappingSchema } from '@playbug/core'
import { describe, expect, it } from 'vitest'
import {
  buildDescription,
  buildJql,
  describeError,
  noteFromDescription,
  pickEpics,
  severityFromPriority,
  shotAttachments,
} from './jira.js'

/**
 * JQL is a string sent to someone else's server: a wrong clause is a 400 in
 * production, not a type error here. Only the query builder is covered — the
 * rest of this module is HTTP against a live Jira.
 */
const settings = { ...defaultSettings.jira, ...jiraMappingSchema.parse({ projectKey: 'SHOP' }), apiToken: '' }

describe('buildJql', () => {
  it('scopes to the project and the configured issue type', () => {
    expect(buildJql(settings, {})).toBe('project = "SHOP" AND issuetype = "Bug" ORDER BY updated DESC')
  })

  it('treats "any" as every type, since JQL has no keyword for it', () => {
    expect(buildJql(settings, { issueType: 'any' })).toBe('project = "SHOP" ORDER BY updated DESC')
  })

  it('escapes quotes rather than letting them end the literal', () => {
    expect(buildJql(settings, { search: 'say "hi"' })).toContain('text ~ "say \\"hi\\""')
  })

  it('filters to issues that already have a session', () => {
    expect(buildJql(settings, { reproduction: { mode: 'present', keys: ['SHOP-1', 'SHOP-2'] } })).toContain(
      'key in ("SHOP-1", "SHOP-2")',
    )
  })

  it('filters to issues that do not', () => {
    expect(buildJql(settings, { reproduction: { mode: 'missing', keys: ['SHOP-1'] } })).toContain(
      'key not in ("SHOP-1")',
    )
  })

  it('emits no key clause when nothing is linked — `key in ()` is a syntax error', () => {
    expect(buildJql(settings, { reproduction: { mode: 'missing', keys: [] } })).not.toContain('key')
  })

  it('refuses to order by a field Jira cannot sort on', () => {
    expect(buildJql(settings, { sort: 'description; DROP' })).toContain('ORDER BY updated DESC')
  })

  it('hands raw JQL through untouched', () => {
    expect(buildJql(settings, { jql: 'project = X', search: 'ignored' })).toBe('project = X')
  })
})

/**
 * The one branch in the description that can mislead a reader: a capsule with no
 * exchanges has nothing to serve back, so the replay link must not be offered.
 */
describe('buildDescription', () => {
  const capsule = {
    id: 'abc123',
    createdAt: Date.now(),
    title: 'Cart empties itself',
    note: '',
    reporter: 'marcus-qa',
    severity: 'major',
    status: 'open',
    tags: [],
    pointed: [],
    environment: {
      url: 'https://staging.example.com/cart',
      route: '/cart',
      build: 'web-2.14.1',
      viewport: { w: 1280, h: 800, dpr: 2 },
      userAgent: 'test',
    },
    exchanges: [],
    logs: [],
    actions: [],
    domEvents: [],
    shots: [],
    untracked: [],
    redacted: [],
    errorCount: 0,
    durationMs: 1000,
  } as unknown as Parameters<typeof buildDescription>[0]

  it('names what the session was recorded against, and links the session page', () => {
    const withTraffic = { ...capsule, exchanges: [{ method: 'GET', url: '/api/cart' }] } as typeof capsule
    const text = buildDescription(withTraffic, 'http://playbug.local')
    expect(text).toContain('{{https://staging.example.com/cart}}')
    expect(text).toContain('http://playbug.local/c/abc123')
    // The request log stays on the session page: a ticket lists no requests.
    expect(text).not.toContain('/api/cart')
  })

  /**
   * A replay link can only be built from a server-wide default dev server, so a
   * ticket would carry a guess at the reader's port. The Handoff tab builds it
   * against the one they actually run.
   */
  /**
   * The round trip is the whole point: a description is written from a note and
   * read back into one, so anything that changes the separator between them has
   * to break here rather than in an inbox full of environment tables.
   */
  it('round-trips a note through the description and back', () => {
    const written = { ...capsule, note: 'Only with an expired card.\n\nExpected: an error.' } as typeof capsule
    expect(noteFromDescription(buildDescription(written, 'http://playbug.local'))).toBe(written.note)
    // No note written, no note read back — not the placeholder standing in for one.
    expect(noteFromDescription(buildDescription(capsule, 'http://playbug.local'))).toBe('')
    // A ticket written in Jira and linked here afterwards has no generated block
    // at all, so the description is the note in full.
    expect(noteFromDescription('Typed straight into Jira.')).toBe('Typed straight into Jira.')
  })

  it('carries no replay link, whether or not there is traffic to serve', () => {
    const withTraffic = { ...capsule, exchanges: [{ method: 'GET', url: '/api/cart' }] } as typeof capsule
    for (const text of [
      buildDescription(capsule, 'http://playbug.local'),
      buildDescription(withTraffic, 'http://playbug.local'),
    ]) {
      expect(text).not.toContain('?playbug=abc123')
      expect(text).not.toContain('localhost')
      expect(text).not.toContain('Reproduce it locally')
    }
  })
})

describe('pickEpics', () => {
  // The shape `/rest/greenhopper/1.0/epics` answers with: grouped, and the groups
  // overlap. "Suggestions" is what the Epic Link field itself shows.
  const lists = [
    {
      listDescriptor: 'Suggestions',
      epicNames: [
        { key: 'SHOP-1', name: 'Checkout rebuild', isDone: false },
        { key: 'SHOP-2', name: 'Search relevance', isDone: false },
      ],
    },
    {
      listDescriptor: 'All epics',
      epicNames: [
        { key: 'SHOP-1', name: 'Checkout rebuild', isDone: false },
        { key: 'SHOP-9', name: 'Retired thing', isDone: true },
        { key: 'SHOP-7', name: 'Another team', isDone: false },
      ],
    },
  ]

  it('offers the suggestions and nothing else', () => {
    expect(pickEpics(lists).map(epic => epic.key)).toEqual(['SHOP-1', 'SHOP-2'])
  })

  it('carries the epic name, which is what the field is picked by', () => {
    expect(pickEpics(lists)[0]).toEqual({ key: 'SHOP-1', summary: 'Checkout rebuild' })
  })

  it('falls back to every group when this Jira names them differently', () => {
    const named = [{ listDescriptor: 'Epics in SHOP', epicNames: lists[1]?.epicNames }]
    // Still without the done one, and still de-duplicated.
    expect(pickEpics(named).map(epic => epic.key)).toEqual(['SHOP-1', 'SHOP-7'])
  })

  it('leaves an epic with no name findable by its key', () => {
    expect(pickEpics([{ listDescriptor: 'Suggestions', epicNames: [{ key: 'SHOP-4' }] }])).toEqual([
      { key: 'SHOP-4', summary: 'SHOP-4' },
    ])
  })
})

/**
 * The screenshots are data URLs in the capsule and binary in a multipart upload;
 * getting that wrong attaches a file Jira accepts and nobody can open.
 */
describe('shotAttachments', () => {
  const withShots = (...images: string[]) =>
    ({
      id: 'abc123',
      shots: images.map((image, i) => ({ id: String(i), t: 0, image, w: 10, h: 10 })),
    }) as unknown as Parameters<typeof shotAttachments>[0]

  it('decodes each shot to binary and names it after the capsule', () => {
    const files = shotAttachments(withShots('data:image/webp;base64,aGk=', 'data:image/png;base64,aGk='))
    expect(files.map(f => f.filename)).toEqual(['playbug-abc123-1.webp', 'playbug-abc123-2.png'])
    expect(files[0]?.mimeType).toBe('image/webp')
    expect(Buffer.from(files[0]?.file as Buffer).toString('utf8')).toBe('hi')
  })

  it('skips anything that is not a base64 image rather than attaching a broken file', () => {
    expect(shotAttachments(withShots('https://example.com/shot.png', 'data:text/plain;base64,aGk='))).toEqual([])
  })
})

/**
 * The reason a ticket would not file lives in the body Jira sent, not in the
 * message axios throws. Losing it is how "502: Request failed with status code
 * 400" gets to somebody's screen with nothing to act on.
 */
describe('describeError', () => {
  const httpError = (status: number, data: unknown) =>
    Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data } })

  it('names the fields Jira refused, not the status code', () => {
    const error = httpError(400, {
      errorMessages: [],
      errors: { reporter: "Field 'reporter' cannot be set. It is not on the appropriate screen, or unknown." },
    })
    expect(describeError(error)).toContain('reporter')
    expect(describeError(error)).not.toBe('Request failed with status code 400')
  })

  it('carries errorMessages, which is where Jira puts a whole-request complaint', () => {
    expect(describeError(httpError(400, { errorMessages: ['Issue type is a sub-task but no parent is set.'] }))).toBe(
      'Issue type is a sub-task but no parent is set.',
    )
  })

  it('keeps the actionable hint for the auth statuses, where the body says nothing useful', () => {
    expect(describeError(httpError(401, { errorMessages: ['Client must be authenticated.'] }))).toContain('API token')
  })

  it('falls back to the message when there is no body to read', () => {
    expect(describeError(new Error('socket hang up'))).toBe('socket hang up')
  })

  it('says why a request never reached HTTP, not only that it failed', () => {
    const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
    expect(describeError(refused)).toBe('fetch failed: ECONNREFUSED')
    const untrusted = Object.assign(new TypeError('fetch failed'), {
      cause: { message: 'self-signed certificate in certificate chain' },
    })
    expect(describeError(untrusted)).toContain('self-signed certificate')
  })

  it('does not repeat a cause the message already carries', () => {
    const axios = Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:443'), { cause: { code: 'ECONNREFUSED' } })
    expect(describeError(axios)).toBe('connect ECONNREFUSED 10.0.0.1:443')
  })
})

/**
 * The reverse of `priorityMap`, and the two ways it can go wrong quietly: a
 * priority the map does not name, and a map naming a key that is not a severity.
 * Both would write a value the capsule schema refuses on the way back out, which
 * is a session missing from the inbox rather than an error anybody sees.
 */
describe('severityFromPriority', () => {
  const settings = {
    priorityMap: { blocker: 'Highest', major: 'High', minor: 'Medium', trivial: 'Low', urgent: 'P0' },
  } as unknown as Parameters<typeof severityFromPriority>[0]

  it('reads a priority back onto a severity, however it is cased', () => {
    expect(severityFromPriority(settings, 'Highest')).toBe('blocker')
    expect(severityFromPriority(settings, 'medium')).toBe('minor')
  })

  it('leaves the severity alone rather than guessing', () => {
    // Not in the map at all.
    expect(severityFromPriority(settings, 'Trivial-ish')).toBeUndefined()
    expect(severityFromPriority(settings, undefined)).toBeUndefined()
    // In the map, but under a key that is not one of the four severities.
    expect(severityFromPriority(settings, 'P0')).toBeUndefined()
  })
})
