import { environmentLabels, severityLabels, statusLabels } from '@playbug/core'
import { Copy, Layers } from 'lucide-react'
import { useNavigate, Link } from 'react-router'
import { Initial } from '../components/shell'
import { Badge, Check, cn, Tooltip } from '../components/ui'
import type { CapsuleRow } from '../lib/api'
import { ago } from '../lib/format'

/** One set of columns, so the names over them line up. Below `lg` a row is two lines and no columns. */
const columns =
  '@2xl:grid-cols-[1.25rem_minmax(0,1fr)_4.25rem_6.25rem_5rem_1.5rem_2.5rem] @2xl:gap-x-3 @2xl:items-center'

export const TableHeader = ({ all, onAll }: { all: boolean; onAll?: () => void }) => (
  <div
    className={cn(
      'sticky top-0 z-10 hidden border-b border-line bg-canvas px-4 py-2 text-xs muted sm:px-5 @2xl:grid',
      columns,
    )}
  >
    {onAll ? <Tick checked={all} onChange={onAll} label="Select all of these" /> : <span />}
    <span>Session</span>
    <span>Severity</span>
    <span>Status</span>
    <span>Ticket</span>
    <span>
      <span className="sr-only">Assignee</span>
    </span>
    <span>When</span>
  </div>
)

const Tick = ({ checked, onChange, label }: { checked: boolean; onChange: () => void; label: string }) => (
  <Check checked={checked} onChange={onChange} aria-label={label} />
)

export function InboxRow({
  capsule,
  project,
  assignee,
  current,
  picked,
  onPick,
  onLook,
}: {
  capsule: CapsuleRow
  /** Its name, when there is more than one to tell apart. */
  project?: string
  assignee?: string
  current: boolean
  picked: boolean
  /** Absent for somebody who can change nothing. */
  onPick?: () => void
  /** With the preview beside the list, a click looks. Without it, a click opens. */
  onLook?: () => void
}) {
  const navigate = useNavigate()
  const ticket = capsule.jira ? (
    <span className="font-mono text-xs">{capsule.jira.key}</span>
  ) : capsule.pendingTicket ? (
    <Tooltip label={capsule.pendingTicket.error ?? 'Its ticket is waiting for Jira'}>
      <Badge tone="major">Waiting</Badge>
    </Tooltip>
  ) : null

  return (
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- the title inside is the link, and j, k and Enter do this from the keyboard.
    <li
      data-id={capsule.id}
      onClick={() => (onLook ? onLook() : void navigate(`/c/${capsule.id}`))}
      onDoubleClick={() => void navigate(`/c/${capsule.id}`)}
      className={cn(
        'relative grid cursor-pointer gap-y-2 border-b border-line px-4 py-2.5 transition-colors sm:px-5',
        columns,
        picked || (current && onLook) ? 'bg-accent-wash' : 'hover:bg-hover',
      )}
    >
      {current && onLook ? <span className="absolute inset-y-0 left-0 w-0.5 bg-accent" /> : null}
      <span className="hidden @2xl:block">
        {onPick ? <Tick checked={picked} onChange={onPick} label={`Select ${capsule.title}`} /> : null}
      </span>
      <div className="grid min-w-0 gap-0.5">
        <span className="flex min-w-0 items-center gap-2">
          <Link
            to={`/c/${capsule.id}`}
            onClick={event => event.stopPropagation()}
            dir="auto"
            className="min-w-0 truncate text-sm font-medium hover:underline hover:underline-offset-2"
          >
            {capsule.title}
          </Link>
          {/* One fix closes all of them. Worth seeing before opening any. */}
          {capsule.cluster > 1 ? (
            <Tooltip label={`${capsule.cluster} sessions failed this way`}>
              <Badge>
                <Layers className="size-3" />
                {capsule.cluster}
              </Badge>
            </Tooltip>
          ) : null}
          {capsule.duplicateOf ? (
            <Tooltip label="Somebody said this is the same bug as another session">
              <Badge>
                <Copy className="size-3" />
                Duplicate
              </Badge>
            </Tooltip>
          ) : null}
        </span>
        <span className="truncate text-xs muted">
          <span className="font-mono">{capsule.environment.route}</span>
          {[project, capsule.deployment && capsule.deployment !== 'production' && environmentLabels[capsule.deployment]]
            .filter(Boolean)
            .map(word => ` · ${word}`)}
          {/* The only place where a real customer may be looking at it too. */}
          {capsule.deployment === 'production' ? (
            <span className="text-danger"> · {environmentLabels.production}</span>
          ) : null}
          {` · ${capsule.reporter || 'Anonymous'}`}
        </span>
      </div>
      <span className="flex flex-wrap items-center gap-1.5 @2xl:contents">
        <span>
          <Badge tone={capsule.severity}>{severityLabels[capsule.severity]}</Badge>
        </span>
        <span>
          <Badge tone={capsule.status}>{statusLabels[capsule.status]}</Badge>
        </span>
        <span className="flex empty:hidden @2xl:empty:flex">{ticket}</span>
        <span className="hidden @2xl:block">
          {assignee ? (
            <Tooltip label={assignee}>
              <span>
                <Initial name={assignee} />
              </span>
            </Tooltip>
          ) : null}
        </span>
        <span className="ml-auto text-xs whitespace-nowrap muted tabular-nums @2xl:ml-0">
          <time
            dateTime={new Date(capsule.createdAt).toISOString()}
            data-tip={new Date(capsule.createdAt).toLocaleString()}
          >
            {ago(capsule.createdAt)}
          </time>
        </span>
      </span>
    </li>
  )
}
