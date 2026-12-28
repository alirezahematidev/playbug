import { type Status, statusLabels } from '@playbug/core'
import { Problem } from '../components/notice'
import { Spinner } from '../components/ui'
import { useActivity } from '../lib/api'
import { relativeTime } from '../lib/format'

type Entry = NonNullable<ReturnType<typeof useActivity>['data']>[number]

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

function describe({ kind, data }: Entry): string {
  switch (kind) {
    case 'uploaded':
      return 'reported a session'
    case 'status':
      return `marked a session ${statusLabels[data.to as Status]?.toLowerCase() ?? 'changed'}`
    case 'assigned':
      return data.to ? `gave a session to ${text(data.to)}` : 'took a session off somebody'
    case 'edited':
      return 'edited a session'
    case 'commented':
      return 'commented on a session'
    case 'merged':
      return 'marked a session as a duplicate'
    case 'deleted':
      return `deleted the session “${text(data.title)}”`
    case 'ticket_filed':
      return `filed ${text(data.key) || 'a ticket'}`
    case 'ticket_linked':
      return `linked a session to ${text(data.key)}`
    case 'ticket_unlinked':
      return `unlinked a session from ${text(data.key) || 'its ticket'}`
    case 'replay_link_created':
      return 'made a replay link'
    case 'replay_link_revoked':
      return 'revoked a replay link'
    case 'project_changed':
      return data.deleted
        ? `deleted the project ${text(data.deleted)}`
        : data.created
          ? 'added a project'
          : 'changed a project'
    case 'site_enabled':
      return `enabled ${text(data.pattern)}`
    case 'settings_changed':
      return 'changed the workspace settings'
    case 'secret_changed':
      return `changed the ${text(data.name)}`
    case 'test_account_applied':
      return `signed in with the test account ${text(data.name)}`
    case 'test_account_changed':
      return `saved the test account ${text(data.name)}`
    // Written by a version that had accounts, such as somebody signing in.
    default:
      return 'did something this version no longer has'
  }
}

/** Who did what. For the question that starts with "why did this stop working". */
export function ActivityLog() {
  const { data, error } = useActivity()
  if (!data) return error ? <Problem error={error} className="p-5" /> : <Spinner />
  if (!data.length) return <p className="p-5 text-xs muted">Nothing has happened yet.</p>
  return (
    <ul className="grid divide-y divide-[var(--border)]">
      {data.map(entry => (
        <li key={entry.id} className="flex flex-wrap items-baseline gap-x-2 px-5 py-2.5 text-xs">
          <span dir="auto" className="font-medium">
            {entry.actor || 'Somebody'}
          </span>
          <span className="min-w-0 flex-1 break-words">{describe(entry)}</span>
          <time dateTime={new Date(entry.at).toISOString()} className="shrink-0 muted">
            {relativeTime(entry.at)}
          </time>
        </li>
      ))}
    </ul>
  )
}
