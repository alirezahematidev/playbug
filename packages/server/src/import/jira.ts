import { gunzipSync } from 'node:zlib'
import { type Capsule, capsuleSchema, type JiraSettings, type Status, statuses } from '@playbug/core'
import {
  client,
  describeError,
  jiraBase,
  jqlEscape,
  noteFromDescription,
  V1_SESSION_LABEL,
  severityFromPriority,
  tagsFromLabels,
} from '../jira.js'

/**
 * Sessions out of Jira, once. Before v2 the ticket's attachments were the only
 * backup, so a move to v2 can start from them: `playbug import --jira`. The server
 * itself never does this, and this file goes when nobody has a v1 left to move.
 */

/** The search fields restore reads a ticket back from. */
interface RestoreRow {
  key?: string
  fields?: {
    attachment?: { filename?: string; content?: string }[]
    summary?: string
    description?: string
    status?: { name?: string }
    assignee?: { name?: string }
    priority?: { name?: string }
    labels?: string[]
    created?: string
  }
}

/**
 * Everything restore reads off a ticket. `created` is there for retention: see
 * `RestorableTicket.created`.
 */
const RESTORE_FIELDS = 'attachment,summary,description,status,assignee,priority,labels,created'

/**
 * All the inbox's "is anything missing?" check needs: which session a ticket
 * carries and how old it is. The description is the heavy field in a search, and
 * this runs whenever somebody opens the inbox.
 */
const CHECK_FIELDS = 'attachment,created'

/**
 * One ticket carrying a session, as the search alone can see it.
 *
 * The id is read off the attachment's *filename*, not out of the file, and that
 * is the whole point of this type: `sessionAttachment` names the file
 * `koala-session-<id>.json.gz`, so the caller can tell that it already holds
 * that session — or that somebody deleted it here — for free. Restore used to
 * download and gunzip every attachment and only then let the caller throw most
 * of them away, which is why recovering a database that had lost nothing cost
 * exactly as much as recovering one that had lost everything.
 */
export interface RestorableTicket {
  key: string
  id: string
  /**
   * When the ticket was filed, in ms — 0 when Jira did not say. A session is
   * recorded before it is filed, so a ticket older than the retention window
   * carries a session that is older still: restoring it would only hand it to the
   * next retention sweep, which deletes it within twelve hours and leaves an
   * inbox that shrinks on its own after somebody recovered it.
   */
  created: number
  /** Everything `restoreTicket` needs, kept from the search rather than fetched twice. */
  issue: RestoreRow
}

/**
 * Every ticket this Jira holds a session on, found but not yet downloaded.
 *
 * The recovery path for a deploy that threw the database away. Sessions are
 * found by `V1_SESSION_LABEL` and nothing else, because the label is the only mark
 * a ticket carries that says it came from a recording.
 *
 * Deliberately cheap: one search per hundred tickets and no attachment bodies.
 * What it costs to actually read a session back is `restoreTicket`, and that is
 * paid per ticket by a caller that has decided it wants that one — see the
 * restore route, which downloads a bounded number at a time and stores each as
 * it lands so a request cut short still made progress.
 *
 * `light` is the inbox asking whether anything is missing: only the fields that
 * answer that, and no log line, because it runs every time the inbox is opened.
 *
 * `timeoutMs` covers every page together — see `SEARCH_TIMEOUT_MS`.
 */
export async function listRestorable(
  settings: JiraSettings,
  {
    limit = 500,
    light = false,
    timeoutMs = SEARCH_TIMEOUT_MS,
  }: { limit?: number; light?: boolean; timeoutMs?: number } = {},
): Promise<{ tickets: RestorableTicket[]; issues: number; without: number }> {
  const base = settings.baseUrl.replace(/\/$/, '')
  const jira = await client(settings)
  const jql = `project = "${jqlEscape(settings.projectKey)}" AND labels = "${V1_SESSION_LABEL}" ORDER BY created DESC`
  const signal = AbortSignal.timeout(timeoutMs)

  const tickets: RestorableTicket[] = []
  let issues = 0
  let startAt = 0

  while (issues < limit) {
    const page = await jira
      .sendRequest<{ total?: number; issues?: RestoreRow[] }>(
        {
          url: '/rest/api/2/search',
          method: 'GET',
          // Every field the sync keeps in step rides along, so a restored session
          // comes back as the ticket stands now rather than as it was when it was
          // filed. One request either way — they are fields on a search this
          // already makes.
          params: {
            jql,
            fields: light ? CHECK_FIELDS : RESTORE_FIELDS,
            maxResults: Math.min(limit - issues, 100),
            startAt,
          },
          signal,
        },
        undefined as never,
      )
      .catch((error: unknown) => {
        // axios says only "canceled", which reads as somebody having pressed stop.
        if (signal.aborted) {
          throw new Error(`Jira did not finish listing ${settings.projectKey} tickets within ${timeoutMs / 1000}s`)
        }
        throw error
      })

    const rows = page.issues ?? []
    if (!rows.length) break
    issues += rows.length
    startAt += rows.length

    for (const row of rows) {
      // Last, not first: a ticket refiled after a restore carries two, and the
      // later one is the session the ticket stands on now. `restoreTicket` picks
      // the same way, so the id decided here is the id that comes back.
      const id = (row.fields?.attachment ?? [])
        .map(a => SESSION_FILE.exec(a.filename ?? '')?.[1])
        .filter(Boolean)
        .pop()
      const created = Date.parse(row.fields?.created ?? '')
      if (id && row.key) tickets.push({ key: row.key, id, created: Number.isNaN(created) ? 0 : created, issue: row })
    }

    if (rows.length < 100) break
  }

  // Said out loud because the gap between the two numbers is a real answer: a
  // ticket somebody labelled by hand, or one whose session was too large to
  // attach, carries nothing to restore and is not a failure.
  if (!light) console.log(`[playbug] restore from ${base}: ${tickets.length} of ${issues} tickets carry a session`)
  return { tickets, issues, without: issues - tickets.length }
}

const SESSION_FILE = /^koala-session-(.+)\.json\.gz$/
const DOM_FILE = /^koala-dom-.+\.json\.gz$/

/**
 * One ticket's attachments, back into the session that was filed.
 *
 * Validated through `capsuleSchema` like an upload, because that is what this is:
 * data from outside coming into the store. A file that does not parse throws
 * rather than being dropped — the whole point is that somebody can tell.
 *
 * **The ticket it came off is written back onto the session here.** The attachment
 * cannot carry it: it is uploaded while the issue is being created, so the copy in
 * Jira says `jira: null` forever, and every restored session used to come back
 * unlinked from the very ticket it was filed under. That is worse than cosmetic —
 * an unlinked session reads as "this bug has no reproduction" in the Issues tab
 * and in the escape rate, and filing it again creates a *second* ticket for a bug
 * that already has one, because the idempotency guard has no key to see. The
 * search knows the key, so the link is restored from the search rather than from
 * the file, which also repairs every ticket filed before this was noticed.
 *
 * So is the status filing gave it — see `restoredStatus`.
 *
 * Attachment bodies come through the same jira.js client as every other call —
 * see `unpack` for why that matters more than it looks.
 */
export function restoreTicket(settings: JiraSettings, ticket: RestorableTicket): Promise<Capsule> {
  return capsuleFromIssue(settings, settings.baseUrl.replace(/\/$/, ''), ticket.issue)
}

/**
 * What a restored session's status should be, which is not what its file says.
 *
 * The attachment is written while the ticket is being created, a moment before
 * filing moves the session to `triaged` — so every file says `open`, and a
 * recovered inbox used to read as fifty bugs nobody had looked at, every one of
 * them already on somebody's board. And a ticket closed since reads as `fixed`
 * here within five minutes anyway, because the link sweep does exactly that; doing
 * it now keeps a recovered inbox from reshuffling itself under whoever recovered
 * it. The same rule as `syncLink`, applied once, on the way in: QA's own
 * `wont_fix` and `cannot_reproduce` are left alone unless the ticket is done.
 */
export function restoredStatus(status: unknown, ticketStatus: string | undefined, doneStatuses: string[]): Status {
  if (ticketStatus && doneStatuses.includes(ticketStatus)) return 'fixed'
  const known = statuses.includes(status as Status) ? (status as Status) : 'open'
  return known === 'open' ? 'triaged' : known
}

/**
 * How long one ticket's two downloads may take together.
 *
 * The restore round that runs this answers only once every download it started
 * has finished, so a round lasts the search, plus the route's budget, plus this —
 * and all three have to fit inside the gateway in front of the server, which
 * answers a round that outlives it with its own error page instead. That page is
 * all the dashboard sees: not the sessions the round stored, not why.
 *
 * It was two minutes, then forty seconds, and forty was sized against the budget
 * alone: the search in front of it had no limit at all, so ten seconds of budget
 * and forty of tail left a 60-second ingress — the default most of them ship
 * with — exactly nothing for Jira to answer a search in. Now the sum is fifteen,
 * ten and twenty: forty-five, with the rest left for parsing and the proxies.
 *
 * Measured on a real project, eighty-three sessions came back in ~0.9s each,
 * the largest a 3.75 MB gzip. Anything past twenty is a socket that is not coming
 * back, and the ticket is reported by name rather than holding the round open.
 */
export const ATTACHMENT_TIMEOUT_MS = 20_000

/**
 * How long the restore search may take, every page of it together. The first
 * term of that sum, and it used to be the one with no bound: a Jira slow to
 * answer the search held the request open until the ingress gave up on it,
 * whether a single download had started or not. Half a second on SHOP's
 * eighty-seven tickets; five pages of a hundred is still a few seconds.
 */
export const SEARCH_TIMEOUT_MS = 15_000

async function capsuleFromIssue(settings: JiraSettings, base: string, row: RestoreRow): Promise<Capsule> {
  const key = row.key ?? '?'
  const attached = row.fields?.attachment ?? []
  // Newest first: a ticket refiled after a restore can carry two, and the later
  // one is the one that matches the ticket as it stands.
  const latest = (pattern: RegExp) => attached.filter(a => pattern.test(a.filename ?? '')).pop()
  const file = latest(SESSION_FILE)
  if (!file?.content) throw new Error('no session attachment')

  const signal = AbortSignal.timeout(ATTACHMENT_TIMEOUT_MS)
  const json = (await unpack(settings, file.content, signal)) as Record<string, unknown>

  // The DOM recording is a separate attachment, so it is read separately. Losing
  // it costs the replay and nothing else — the inbox, the console and the request
  // log are all in the file above — so it must not fail the restore of everything
  // around it.
  const dom = latest(DOM_FILE)
  if (dom?.content) {
    const events = await unpack(settings, dom.content, signal).catch((error: unknown) => {
      console.warn(`[playbug] restore ${key}: the DOM recording did not come back:`, describeError(error))
      return null
    })
    // Checked rather than assigned: a file that gunzips to something else would
    // fail the capsule schema, and the session would be lost over the one part of
    // it that is optional.
    if (Array.isArray(events)) json.domEvents = events
  }

  // The ticket's name, not the one in the file: the attachment was written when
  // the ticket was filed, so a ticket renamed since would restore under a name
  // nobody uses any more — and the name is how anybody finds the session again.
  if (row.fields?.summary) json.title = row.fields.summary.slice(0, 300)

  // And the note from the ticket's description, for the same reason: a bug gets
  // rewritten in Jira once somebody understands it, and a session restored with
  // the first guess on it is the stale copy this sync exists to stop.
  const note = noteFromDescription(row.fields?.description ?? '')
  if (note) json.note = note

  // And the rest of what triage moves: severity from the ticket's priority, tags
  // from its labels. Same rule as above — written only when the ticket actually
  // says something, so a field Jira did not return leaves the file's own value
  // standing instead of resetting it.
  const severity = severityFromPriority(settings, row.fields?.priority?.name)
  if (severity) json.severity = severity
  const tags = tagsFromLabels(row.fields?.labels)
  if (tags) json.tags = tags

  // The link back to the ticket, from the search rather than the file. The
  // attachment was written before the issue existed, so it carries no key — and a
  // session restored without one is a bug that reads as unreproduced and can be
  // filed a second time. Set before parsing, so the schema checks it like any
  // other field. An attachment that does carry a key keeps it.
  if (row.key && !json.jira) {
    json.jira = {
      key: row.key,
      url: `${base}/browse/${row.key}`,
      status: row.fields?.status?.name,
      assignee: row.fields?.assignee?.name ?? undefined,
      syncedAt: Date.now(),
    }
  }
  // Only for a session that came back linked. An attachment is always filed, but
  // `jira` is what says so here, and an unlinked session is not triaged by
  // anybody's definition.
  if (json.jira) json.status = restoredStatus(json.status, row.fields?.status?.name, settings.doneStatuses)

  const parsed = capsuleSchema.safeParse(json)
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? 'not a capsule')
  return parsed.data
}

/**
 * Where an attachment is actually fetched from: the path Jira gave, on the origin
 * this server was configured to reach Jira on.
 *
 * Jira writes an attachment's `content` link from its *own* base URL, which is not
 * necessarily the address this server can reach it at — and on one deployment
 * it is not: Playbug there is configured with `http://` (what the pod gets through
 * on) while Jira names itself `https://`. Every other call went to the configured
 * address and worked; the download went wherever the link said, which was the one
 * request in the whole restore not travelling the path that had just been proven
 * to work. Moving only the origin keeps Jira's path, and a Jira that sits under a
 * context path on the configured side (`https://proxy/jira`) gets it added when the
 * link does not already carry it.
 *
 * Exported for the test.
 */
export function attachmentUrl(content: string, baseUrl: string): string {
  let base: URL
  let url: URL
  try {
    base = new URL(baseUrl)
    url = new URL(content, base)
  } catch {
    return content
  }
  if (url.origin === base.origin) return url.toString()
  const prefix = base.pathname.replace(/\/$/, '')
  const path = prefix && !url.pathname.startsWith(`${prefix}/`) ? prefix + url.pathname : url.pathname
  return new URL(path + url.search, base.origin).toString()
}

/**
 * One gzipped attachment, read back — through jira.js, not `fetch`.
 *
 * It used to be `fetch`, which is a different HTTP stack from every other Jira call
 * this server makes, and the differences are all in the direction of failing: it
 * ignores the proxy settings axios reads from the environment, and it strips the
 * `Authorization` header when it follows a redirect to another origin — which is
 * what `http://` to `https://` is, so a download behind that one redirect arrived
 * at Jira as an anonymous visitor. The client that already made the search is the
 * one that is known to get through, with the credential it already carries.
 *
 * The body is checked before it is unzipped. A login page, or a proxy's error page,
 * comes back as a 200 too, and gunzip's "incorrect header check" names nothing; a
 * server that set `Content-Encoding: gzip` on a `.gz` gets it decompressed on the
 * way in, which is also fine, so plain JSON is accepted as well.
 */
async function unpack(settings: JiraSettings, content: string, signal: AbortSignal): Promise<unknown> {
  const jira = await client(settings)
  // Onto the base the client resolved, not the configured one: see `jiraBase`.
  const url = attachmentUrl(content, await jiraBase(settings))
  const response = await jira
    .sendRequestFullResponse<Buffer>({ url, method: 'GET', responseType: 'arraybuffer', signal })
    .catch((error: unknown) => {
      if (signal.aborted) throw new Error(`gave up after ${ATTACHMENT_TIMEOUT_MS / 1000}s waiting for ${url}`)
      // `describeError` reads a 404 as a wrong base URL, which for an attachment is
      // the less likely half of the answer.
      if ((error as { response?: { status?: number } }).response?.status === 404) {
        throw new Error(
          `Jira has no attachment at ${url} — it was deleted from the ticket, or Jira lives under a path the configured URL leaves out`,
        )
      }
      throw error
    })
  const body = Buffer.isBuffer(response.data) ? response.data : Buffer.from(response.data)
  const gzipped = body[0] === 0x1f && body[1] === 0x8b
  const json = body[0] === 0x7b || body[0] === 0x5b
  if (!gzipped && !json) {
    const type = String(response.headers['content-type'] ?? 'no content type')
    throw new Error(`Jira answered ${url} with ${type} (${body.byteLength} bytes), not the attachment`)
  }
  return JSON.parse((gzipped ? gunzipSync(body) : body).toString('utf8'))
}
