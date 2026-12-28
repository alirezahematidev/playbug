import { describeError } from '../jira.js'
import type { Services } from '../services.js'
import { listRestorable, restoreTicket } from './jira.js'

export interface JiraImport {
  tickets: number
  imported: number
  skipped: number
  /** Tickets with the label and no recording on them. */
  without: number
  failed: { key: string; reason: string }[]
}

/**
 * Sessions out of Jira attachments, for a team whose only other copy is gone. Run once
 * per Jira project; running it again picks up what failed.
 */
export async function importJira(
  services: Services,
  jiraProject: string,
  report: (line: string) => void = () => {},
): Promise<JiraImport> {
  const { store, projects, access } = services
  const settings = { ...(await access.for(null)), projectKey: jiraProject }
  const { tickets, without } = await listRestorable(settings, { limit: 10_000, timeoutMs: 120_000 })
  const here = await store.have(tickets.map(ticket => ticket.id))
  const result: JiraImport = { tickets: tickets.length, imported: 0, skipped: 0, without, failed: [] }

  // One at a time: a session is several copies of itself in memory while it is unpacked.
  for (const ticket of tickets) {
    if (here.has(ticket.id)) {
      result.skipped++
      continue
    }
    try {
      const capsule = await restoreTicket(settings, ticket)
      const placed = await projects.place(capsule.environment.url)
      await store.insert(capsule, {
        projectId: placed?.project.id ?? null,
        deployment: placed?.site.environment ?? null,
        reporterId: null,
      })
      result.imported++
      report(`${ticket.key}  ${capsule.title}`)
    } catch (error) {
      result.failed.push({ key: ticket.key, reason: describeError(error) })
    }
  }
  return result
}
