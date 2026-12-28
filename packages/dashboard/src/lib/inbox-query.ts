import { type Deployment, type Severity, type Status, environments, severities, statuses } from '@playbug/core'
import type { CapsuleQuery } from './api'

/**
 * What the inbox is showing, as its address says it. In the address, so a list can be sent
 * to somebody, a reload keeps it, and a saved view is nothing but a name for one.
 */
export interface InboxQuery {
  search: string
  status: Status[]
  severity: Severity[]
  deployment: Deployment[]
  /** A user's id, `me` or `unassigned`. `me` stays a word: a shared view is each reader's own. */
  assignee: string
  ticket: 'yes' | 'no' | ''
}

const listOf = <T extends string>(value: string | null, known: readonly T[]): T[] =>
  (value ?? '').split(',').filter((entry): entry is T => (known as readonly string[]).includes(entry))

export const readInbox = (params: URLSearchParams): InboxQuery => {
  const ticket = params.get('ticket')
  return {
    search: params.get('q') ?? '',
    status: listOf(params.get('status'), statuses),
    severity: listOf(params.get('severity'), severities),
    deployment: listOf(params.get('env'), environments),
    assignee: params.get('assignee') ?? '',
    ticket: ticket === 'yes' || ticket === 'no' ? ticket : '',
  }
}

/** Only what is set, in one order, so two addresses for the same list are the same text. */
export const writeInbox = (query: InboxQuery): string => {
  const params = new URLSearchParams()
  if (query.search.trim()) params.set('q', query.search.trim())
  if (query.status.length) params.set('status', query.status.join(','))
  if (query.severity.length) params.set('severity', query.severity.join(','))
  if (query.deployment.length) params.set('env', query.deployment.join(','))
  if (query.assignee) params.set('assignee', query.assignee)
  if (query.ticket) params.set('ticket', query.ticket)
  return params.toString()
}

export const asCapsules = (query: InboxQuery, me: string, project?: string): CapsuleQuery => ({
  project,
  search: query.search.trim() || undefined,
  status: query.status.length ? query.status : undefined,
  severity: query.severity.length ? query.severity : undefined,
  deployment: query.deployment.length ? query.deployment : undefined,
  assignee: query.assignee === 'me' ? me : query.assignee || undefined,
  hasJira: query.ticket ? query.ticket === 'yes' : undefined,
})

export interface View {
  id: string
  name: string
  /** As `writeInbox` writes it. */
  query: string
}

const waiting: Status[] = ['open', 'reopened', 'triaged', 'in_progress']
const none: InboxQuery = { search: '', status: [], severity: [], deployment: [], assignee: '', ticket: '' }

/**
 * The first is what the inbox opens on, and it is everything not closed. Filing a ticket
 * moves a session on from `open`, so an inbox of only those looks empty to whoever filed.
 */
export const builtIn: View[] = [
  { id: 'open', name: 'Open', query: writeInbox({ ...none, status: waiting }) },
  { id: 'triage', name: 'Needs triage', query: writeInbox({ ...none, status: ['open', 'reopened'] }) },
  { id: 'mine', name: 'Mine', query: writeInbox({ ...none, status: waiting, assignee: 'me' }) },
  { id: 'verify', name: 'To verify', query: writeInbox({ ...none, status: ['fixed'] }) },
]
export const everything: View = { id: 'all', name: 'Everything', query: '' }
