import type { CapsuleDetail, CapsuleSummary, Status } from '@playbug/core'
import type { Activity } from './activity.js'
import type { Store } from './db.js'
import type { JiraAccess } from './jira-access.js'
import * as jira from './jira.js'
import type { People } from './people.js'
import type { Projects } from './projects.js'

/**
 * Keeping a session and its ticket in step, in both directions.
 *
 * Each side only sends what changed on it. The session remembers what the ticket said
 * last time (`seen`), so a title edited in Playbug is not put back every five minutes by
 * a ticket nobody touched, and a bug marked fixed here is not reopened because Jira's
 * workflow has not caught up.
 */

/** What the ticket said last time. Stored on the ref, which is the server's own column and not the wire format. */
interface Seen {
  status?: string
  assignee?: string
  summary?: string
  note?: string
  priority?: string
  labels?: string
}

type StoredRef = jira.JiraIssueRef & { seen?: Seen }

export interface LinkDeps {
  store: Store
  people: People
  projects: Projects
  access: JiraAccess
  activity: Activity
}

const JIRA = { id: null, name: 'Jira' }

const seenOf = (ref: jira.JiraIssueRef): Seen => ({
  status: ref.status,
  assignee: ref.assignee,
  summary: ref.summary,
  note: ref.note,
  priority: ref.priority,
  labels: ref.labels?.join('\n'),
})

/** What a ticket's move means for the session, or nothing. A verdict QA gave here outranks a "Done" there. */
export function statusFromTicket(
  status: Status,
  ticket: string | undefined,
  { doneStatuses, activeStatuses }: { doneStatuses: string[]; activeStatuses: string[] },
): Status | undefined {
  if (!ticket) return undefined
  if (doneStatuses.includes(ticket)) {
    return ['open', 'triaged', 'in_progress', 'reopened'].includes(status) ? 'fixed' : undefined
  }
  if (status === 'fixed' || status === 'verified') return 'reopened'
  if (activeStatuses.includes(ticket)) {
    return ['open', 'triaged', 'reopened'].includes(status) ? 'in_progress' : undefined
  }
  return undefined
}

/** Reads one ticket and writes what moved onto the sessions linked to it. Throws what Jira threw. */
export async function syncLink(deps: LinkDeps, key: string, ids: string[]): Promise<jira.JiraIssueRef> {
  const { store, people, projects, access, activity } = deps
  const sessions = (await Promise.all(ids.map(id => store.summary(id)))).filter(session => session !== null)
  const first = sessions[0]
  const project = first?.projectId ? await projects.get(first.projectId) : null
  const settings = await access.for(project)
  const ref = await jira.getIssueRef(settings, key)
  const now = seenOf(ref)

  for (const session of sessions) {
    const linked = session.jira as StoredRef | null
    // Another ticket's memory says nothing about this one.
    const before = linked?.key === ref.key ? linked.seen : undefined
    const moved = (field: keyof Seen) => now[field] !== undefined && now[field] !== before?.[field]

    const status = moved('status') ? statusFromTicket(session.status, ref.status, settings) : undefined
    const severity = moved('priority') ? jira.severityFromPriority(settings, ref.priority) : undefined
    const tags = moved('labels') ? jira.tagsFromLabels(ref.labels) : undefined
    let assigneeId: string | null | undefined
    if (now.assignee !== before?.assignee) {
      const person = ref.assignee ? await people.byJiraUsername(ref.assignee) : null
      // Somebody we have not heard of here is not nobody: leave Playbug's own assignee alone.
      if (person) assigneeId = person.id
    }

    await store.update(session.id, {
      jira: { ...linkOf(ref), seen: now } as StoredRef,
      ...(status ? { status } : {}),
      ...(moved('summary') && ref.summary ? { title: ref.summary.slice(0, 300) } : {}),
      ...(moved('note') ? { note: ref.note } : {}),
      ...(severity ? { severity } : {}),
      ...(tags ? { tags } : {}),
      ...(assigneeId ? { assigneeId } : {}),
    })
    if (status) {
      await activity.record(JIRA, 'status', {
        capsuleId: session.id,
        data: { from: session.status, to: status, ticket: key },
      })
      await activity.notify(
        [session.reporterId, session.assigneeId],
        null,
        'status',
        `${session.title}: ${status} (${key})`,
        session.id,
      )
    }
  }
  return ref
}

/** The parts of a ticket every row in the inbox shows. */
const linkOf = ({ key, url, status, assignee, syncedAt }: jira.JiraIssueRef): jira.JiraIssueRef => ({
  key,
  url,
  status,
  assignee,
  syncedAt,
})

/**
 * Moves the ticket to match a status set in Playbug. Answers with why it could not: the
 * session keeps its status either way, and the page says the ticket did not follow.
 */
export async function pushStatus(
  deps: LinkDeps,
  session: CapsuleSummary | CapsuleDetail,
  status: Status,
): Promise<string | null> {
  const key = session.jira?.key
  if (!key) return null
  const project = session.projectId ? await deps.projects.get(session.projectId) : null
  try {
    const settings = await deps.access.for(project)
    if (!settings.enabled) return null
    const current = (await jira.getIssueRef(settings, key)).status ?? ''
    const done = settings.doneStatuses.includes(current)
    const active = settings.activeStatuses.includes(current)
    const wants = {
      done: status === 'fixed' || status === 'verified' || status === 'wont_fix' || status === 'cannot_reproduce',
      active: status === 'in_progress',
      open: status === 'open' || status === 'triaged' || status === 'reopened',
    }
    if ((wants.done && done) || (wants.active && active) || (wants.open && !done)) return null

    const transitions = await jira.listTransitions(settings, key)
    const target = transitions.find(({ to }) =>
      wants.done
        ? settings.doneStatuses.includes(to)
        : wants.active
          ? settings.activeStatuses.includes(to)
          : !settings.doneStatuses.includes(to),
    )
    if (!target) {
      return `${key} is "${current}" and its workflow has no step from there that means the same. Move it in Jira.`
    }
    await jira.transitionIssue(settings, key, target.id)
    const ref = await jira.getIssueRef(settings, key)
    await deps.store.update(session.id, { jira: { ...linkOf(ref), seen: seenOf(ref) } as StoredRef })
    return null
  } catch (error) {
    const why = `${key} was not moved in Jira: ${jira.describeError(error)}`
    console.warn(`[playbug] ${why}`)
    return why
  }
}

/**
 * Every linked session, brought up to date. One Jira read per ticket, one at a time:
 * this runs in the background, so it may be slow and may not arrive as a burst. Never
 * throws, and a Jira that is down leaves every stored copy standing.
 */
export async function syncLinks(deps: LinkDeps): Promise<{ synced: number; failed: string[] }> {
  const { jira: connection } = await deps.store.settings()
  if (!connection.enabled || !connection.baseUrl) return { synced: 0, failed: [] }

  const failed: string[] = []
  let synced = 0
  for (const [key, sessions] of await deps.store.sessionsByJiraKey()) {
    try {
      await syncLink(
        deps,
        key,
        sessions.map(session => session.id),
      )
      synced++
    } catch (error) {
      // No token is one problem, not one per ticket.
      if (error instanceof jira.JiraConfigError) {
        failed.push(error.message)
        break
      }
      // A deleted issue is left linked on purpose: unlinking it here would undo the
      // link without anybody asking, and the session page offers to detach it.
      failed.push(`${key}: ${jira.describeError(error)}`)
    }
  }
  if (failed.length) console.warn(`[playbug] jira status sync: ${failed.length} failed, first: ${failed[0]}`)
  return { synced, failed }
}
