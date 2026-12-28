import type { CapsuleSummary } from '@playbug/core'
import { z } from 'zod'
import type { Activity } from './activity.js'
import type { Store } from './db.js'
import type { JiraAccess } from './jira-access.js'
import * as jira from './jira.js'
import { once } from './once.js'
import type { People, User } from './people.js'
import type { Projects } from './projects.js'
import type { Sql } from './sql.js'
import type { Teams } from './teams.js'

export const choicesSchema = z.object({
  labels: z.array(z.string().max(60)).max(20).optional(),
  epicKey: z.string().max(60).optional(),
  sprintId: z.number().int().positive().optional(),
  assignee: z.string().max(120).optional(),
  tester: z.string().max(120).optional(),
  components: z.array(z.string().max(120)).max(20).optional(),
  fields: z.record(z.string().max(60), z.unknown()).optional(),
  /** Whether Teams hears about this one. Asked per report; on unless somebody says no. */
  announce: z.boolean().optional(),
})
export type Choices = z.infer<typeof choicesSchema>

export type Filed =
  | { state: 'filed'; ref: jira.JiraIssueRef }
  /** Jira could not be reached. The ticket is queued, and the report is safe. */
  | { state: 'pending'; error: string }

const MINUTE = 60_000
/** Long enough for one attempt, attachments and all, so the timer does not start the same one again. */
const CLAIM_MS = 5 * MINUTE
const backoff = (attempts: number): number => Math.min(MINUTE * 2 ** attempts, 60 * MINUTE)

export interface FilingDeps {
  sql: Sql
  store: Store
  people: People
  projects: Projects
  access: JiraAccess
  activity: Activity
  teams: Teams
  publicUrl: string
}

/**
 * Tickets, by way of a queue. The row goes in before Jira is asked and comes out when
 * Jira has answered, so a Jira that is down, or a server that is restarted halfway,
 * delays a ticket and never loses one.
 */
export class Filing {
  private inflight = new Map<string, Promise<Filed>>()

  constructor(private deps: FilingDeps) {}

  /** Files now if Jira is there. Throws what Jira refused, because only a person can fix that. */
  async file(id: string, user: User | null, choices: Choices): Promise<Filed> {
    const { sql, store } = this.deps
    const already = (await store.summary(id))?.jira
    if (already?.key) return { state: 'filed', ref: already }
    const now = Date.now()
    await sql.query(
      `insert into jira_outbox (capsule_id, user_id, choices, next_at, created_at)
       values ($1, $2, $3::text::jsonb, $4, $5)
       on conflict (capsule_id) do update
         set choices = excluded.choices, user_id = excluded.user_id, next_at = excluded.next_at`,
      [id, user?.id ?? null, JSON.stringify(choices), now + CLAIM_MS, now],
    )
    return this.attempt(id)
  }

  private attempt(id: string): Promise<Filed> {
    return once(this.inflight, id, async () => {
      const { sql, store, people, projects, access, activity, teams, publicUrl } = this.deps
      const [row] = await sql.query('select * from jira_outbox where capsule_id = $1', [id])
      const capsule = await store.get(id)
      // Asked again now that nobody else can be filing it: whoever held the lock may have.
      if (capsule?.jira?.key) {
        await this.done(id)
        return { state: 'filed', ref: capsule.jira }
      }
      if (!row || !capsule) throw new Error(`Session ${id} is not waiting for a ticket`)

      const user = row.user_id === null ? null : await people.get(String(row.user_id))
      const project = capsule.projectId ? await projects.get(capsule.projectId) : null
      const attempts = Number(row.attempts)
      try {
        const choices = choicesSchema.parse(row.choices)
        const settings = await access.for(project)
        if (!settings.enabled) throw new Refused('Jira is turned off in Settings → Integrations.')
        if (!settings.projectKey) throw new Refused('This project has no Jira project yet. Choose one in its settings.')

        const assignee =
          choices.assignee ??
          (capsule.assigneeId ? ((await people.get(capsule.assigneeId))?.jiraUsername ?? undefined) : undefined)
        const context = {
          deployment: capsule.deployment,
          reportedBy: reportedBy(user, capsule.reporter),
        }
        const ref =
          (attempts ? await jira.findFiled(settings, id) : null) ??
          (await jira.createIssue(settings, capsule, publicUrl, { ...choices, assignee }, context))

        const latest = await store.summary(id)
        await store.update(id, { jira: ref, ...(latest?.status === 'open' ? { status: 'triaged' as const } : {}) })
        await this.done(id)
        const actor = { id: user?.id ?? null, name: user?.name ?? capsule.reporter }
        await activity.record(actor, 'ticket_filed', { capsuleId: id, data: { key: ref.key } })
        if (latest?.status === 'open') {
          await activity.record(actor, 'status', { capsuleId: id, data: { from: 'open', to: 'triaged' } })
        }
        if (choices.announce ?? true) {
          void teams.announceTicket(await store.settings(), settings, capsule.projectId, {
            ...ref,
            summary: capsule.title,
            severity: capsule.severity,
            sessionUrl: `${publicUrl}/c/${id}`,
            assignee,
          })
        }
        return { state: 'filed', ref }
      } catch (error) {
        const message = jira.describeError(error)
        if (!jira.isTemporary(error)) {
          // A first attempt has somebody watching, and the queue would only repeat the
          // refusal to nobody. A later one keeps its row: the session page shows why.
          if (!attempts) await this.done(id)
          else await this.postpone(id, attempts, message)
          throw error
        }
        console.warn(`[playbug] jira ticket for ${id} is waiting (attempt ${attempts + 1}): ${message}`)
        await this.postpone(id, attempts, message)
        return { state: 'pending', error: message }
      }
    })
  }

  private async done(id: string): Promise<void> {
    await this.deps.sql.query('delete from jira_outbox where capsule_id = $1', [id])
  }

  private async postpone(id: string, attempts: number, error: string): Promise<void> {
    await this.deps.sql.query('update jira_outbox set attempts = $2, next_at = $3, error = $4 where capsule_id = $1', [
      id,
      attempts + 1,
      Date.now() + backoff(attempts),
      error.slice(0, 1000),
    ])
  }

  /** Stops trying. The session stays. */
  async cancel(id: string): Promise<void> {
    await this.done(id)
  }

  /** Whatever is due. Runs on a timer and never throws. */
  async retryDue(now = Date.now()): Promise<{ filed: number; waiting: number }> {
    const rows = await this.deps.sql.query(
      `update jira_outbox set next_at = $2 where capsule_id in (
         select capsule_id from jira_outbox where next_at <= $1 order by next_at limit 20)
       returning capsule_id`,
      [now, now + CLAIM_MS],
    )
    let filed = 0
    for (const row of rows) {
      try {
        if ((await this.attempt(String(row.capsule_id))).state === 'filed') filed++
      } catch (error) {
        console.warn(`[playbug] jira refused the ticket for ${String(row.capsule_id)}:`, jira.describeError(error))
      }
    }
    return { filed, waiting: rows.length - filed }
  }
}

/**
 * Who the ticket says it came from. The token is the owner's, so for them Jira already names the
 * right person, and for anybody else the ticket has to.
 */
export const reportedBy = (user: User | null, reporter = ''): string | undefined =>
  user?.owner ? undefined : user?.name || reporter || undefined

/** Playbug's own no, before Jira is asked. */
export class Refused extends jira.JiraConfigError {
  constructor(message: string) {
    super(message, 'not-set-up')
  }
}

/** Whether a session is ready to be filed at all, for the button that offers it. */
export const isFiled = (capsule: Pick<CapsuleSummary, 'jira' | 'pendingTicket'>): boolean =>
  Boolean(capsule.jira?.key || capsule.pendingTicket)
