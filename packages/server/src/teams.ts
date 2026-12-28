/**
 * Says things in Teams, because nobody watches a dashboard.
 *
 * Outbound HTTP and nothing else: the URL belongs to a Power Automate workflow
 * ("Send webhook alerts to a channel") which already knows which channel it posts
 * into, so Playbug registers no app and has no idea where the message lands.
 *
 * The URL carries its own signature, so it is a credential and lives in the vault: a
 * project's own webhook first, the workspace's otherwise.
 *
 * Nothing here may fail what it is announcing. Every failure degrades to a warning
 * naming what was not sent.
 */
import { type JiraSettings, type Settings, type TeamsEvent } from '@playbug/core'
import { describeError, lookupUser } from './jira.js'
import type { Vault } from './vault.js'

/** A workflow that is unreachable must not hold a promise open for the default socket timeout. */
const TIMEOUT_MS = 8000

/**
 * Teams' own limit on what the workflow accepts. A card built from a title and
 * two links is a fraction of it, so this is a guard against a field nobody
 * expected to grow rather than a budget — and refusing here is how the failure
 * says *why*, instead of the workflow answering with whatever it answers.
 */
const MAX_PAYLOAD_BYTES = 256 * 1024

export interface Mention {
  /** Exactly as it appears inside `<at>…</at>` in the card body. */
  name: string
  /**
   * The UPN or Entra object id Teams resolves the mention against. Jira's stored
   * email is the best guess available and is usually the same string; when it is
   * not, Teams renders the name as plain text rather than failing the post.
   */
  id: string
}

export interface TicketNotice {
  key: string
  url: string
  summary: string
  severity?: string
  /** The Playbug session the ticket was filed from, when it came from one. */
  sessionUrl?: string
  assignee?: Mention
  /** Fallback when there is no mention to make: a display name, or a username. */
  assigneeName?: string
}

/**
 * The Adaptive Card, as the workflow's "Post card in a chat or channel" step
 * expects it.
 *
 * The mention is the fiddly half: Teams only renders one when `<at>Name</at>`
 * in the body matches an entity in `msteams.entities` exactly, so the two are
 * built from one string. Without an id there is no entity and no `<at>`, or the
 * channel gets a literal `<at>` tag in its message.
 */
export function ticketCard(notice: TicketNotice): unknown {
  const { key, url, summary, severity, sessionUrl, assignee, assigneeName } = notice
  const assigned = assignee
    ? `Assigned to <at>${assignee.name}</at>`
    : assigneeName
      ? `Assigned to **${assigneeName}**`
      : 'Unassigned'

  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body: [
            { type: 'TextBlock', text: 'New bug filed', weight: 'Bolder', size: 'Medium', wrap: true },
            { type: 'TextBlock', text: summary, wrap: true },
            {
              type: 'TextBlock',
              // The URL in the text as well as on the button: a card that cannot
              // render its actions still has to carry the one link it exists for.
              text: severity ? `[${key}](${url}) · ${severity}` : `[${key}](${url})`,
              wrap: true,
              spacing: 'Small',
            },
            { type: 'TextBlock', text: assigned, wrap: true, spacing: 'Small' },
          ],
          actions: [
            { type: 'Action.OpenUrl', title: `Open ${key} in Jira`, url },
            ...(sessionUrl ? [{ type: 'Action.OpenUrl', title: 'Watch the session', url: sessionUrl }] : []),
          ],
          ...(assignee
            ? {
                msteams: {
                  entities: [
                    {
                      type: 'mention',
                      text: `<at>${assignee.name}</at>`,
                      mentioned: { id: assignee.id, name: assignee.name },
                    },
                  ],
                },
              }
            : {}),
        },
      },
    ],
  }
}

/** A card for everything that is not a new ticket: one line of what happened, and where to look. */
export function eventCard(notice: { title: string; text: string; url?: string; link?: string }): unknown {
  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body: [
            { type: 'TextBlock', text: notice.title, weight: 'Bolder', size: 'Medium', wrap: true },
            { type: 'TextBlock', text: notice.text, wrap: true },
          ],
          actions: notice.url
            ? [{ type: 'Action.OpenUrl', title: notice.link ?? 'Open in Playbug', url: notice.url }]
            : [],
        },
      },
    ],
  }
}

/** Posts one card, or throws with what the workflow said. The URL is never in the error. */
export async function post(url: string, card: unknown): Promise<void> {
  const body = JSON.stringify(card)
  const bytes = Buffer.byteLength(body)
  if (bytes > MAX_PAYLOAD_BYTES)
    throw new Error(`the card is ${Math.round(bytes / 1024)} KB, over the 256 KB Teams accepts`)

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) {
    // The body is where the workflow says what it disliked; a status alone has
    // sent people looking at the wrong thing.
    const answer = await response.text().catch(() => '')
    throw new Error(`${response.status} ${response.statusText}${answer ? ` — ${answer.slice(0, 300)}` : ''}`)
  }
}

/** Who to mention, from a Jira username. Jira is the only place that knows the person's email. */
async function mentionFor(settings: JiraSettings, username: string | undefined): Promise<Mention | null> {
  if (!username) return null
  const user = await lookupUser(settings, username).catch((error: unknown) => {
    console.warn(`[playbug] teams: ${username} is named, not mentioned — ${describeError(error)}`)
    return null
  })
  if (!user?.email) return null
  return { name: user.displayName || username, id: user.email }
}

export class Teams {
  constructor(private vault: Vault) {}

  /** The channel this project's news goes to, when there is one. */
  private async webhook(projectId: string | null): Promise<string | null> {
    const own = projectId ? await this.vault.read(`project:${projectId}`, 'teams') : null
    return own ?? (await this.vault.read('workspace', 'teams'))
  }

  /** Whether anything would be posted, so the panel can offer the switch only when it does something. */
  async configured(projectId: string | null): Promise<boolean> {
    const infos = await Promise.all([
      this.vault.info('workspace', 'teams'),
      projectId ? this.vault.info(`project:${projectId}`, 'teams') : null,
    ])
    return infos.some(info => info?.configured)
  }

  /** Never throws and never makes the caller wait on Azure: call it with `void`. */
  async announce(settings: Settings, event: TeamsEvent, projectId: string | null, card: () => unknown): Promise<void> {
    if (!settings.teams.events.includes(event)) return
    try {
      const url = await this.webhook(projectId)
      if (url) await post(url, await card())
    } catch (error) {
      console.warn(`[playbug] teams: "${event}" was not announced — ${(error as Error).message}`)
    }
  }

  async announceTicket(
    settings: Settings,
    jira: JiraSettings,
    projectId: string | null,
    notice: Omit<TicketNotice, 'assignee' | 'assigneeName'> & { assignee?: string },
  ): Promise<void> {
    await this.announce(settings, 'filed', projectId, async () => {
      const mention = await mentionFor(jira, notice.assignee)
      return ticketCard({
        ...notice,
        assignee: mention ?? undefined,
        assigneeName: mention ? undefined : notice.assignee,
      })
    })
  }

  /** A real card, marked as a test. Throws, so the settings page can say why. */
  async test(projectId: string | null, url?: string): Promise<void> {
    const target = url ?? (await this.webhook(projectId))
    if (!target) throw new Error('No Teams webhook is saved yet')
    await post(target, eventCard({ title: 'Playbug', text: 'Test message — this channel will hear about new bugs.' }))
  }
}
