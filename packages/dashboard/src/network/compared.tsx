import { type CapsuleSummary, type Compared, compareSessions, shapeChanges } from '@playbug/core'
import { ChevronRight, GitCompareArrows, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { Changes } from '../components/exchange'
import { methodTone, statusLine, statusTone } from '../components/exchange-look'
import { Problem } from '../components/notice'
import { Badge, Button, cn, Empty, Input, Spinner } from '../components/ui'
import { Dialog } from '../components/ui/dialog'
import { useCapsule, useCapsules } from '../lib/api'
import { useDebounced } from '../lib/debounce'
import { relativeTime } from '../lib/format'
import { useOpenSession } from '../session/context'

const words: Record<Compared['difference'], { title: string; body: string }> = {
  outcome: { title: 'Answered differently', body: 'One failed and the other did not.' },
  shape: { title: 'Fields are missing or empty', body: 'Both answered, and this one lacks something.' },
  'only-here': { title: 'Only in this session', body: 'The other one never asked.' },
  'only-there': { title: 'Only in the other session', body: 'This one never asked.' },
  values: { title: 'Same fields, other data', body: 'Usually just another cart or another day.' },
  none: { title: 'The same', body: '' },
}

/** Two recordings of one page: the one that broke, and one that did not. */
export function ComparedWith({
  id,
  onStop,
  onRequest,
}: {
  id: string
  onStop: () => void
  onRequest: (id: string) => void
}) {
  const { capsule } = useOpenSession()
  const { data: other, error, isLoading } = useCapsule(id)
  const rows = useMemo(() => (other ? compareSessions(capsule, other) : []), [capsule, other])
  const [open, setOpen] = useState<string | null>(null)

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-line bg-accent-wash px-4 py-2 text-xs">
        <GitCompareArrows className="size-3.5 shrink-0 text-accent" />
        <span className="min-w-0 flex-1 truncate" dir="auto">
          Compared with{' '}
          {other ? (
            <Link to={`/c/${other.id}`} className="font-medium underline underline-offset-2">
              {other.title}
            </Link>
          ) : (
            'another session'
          )}
        </span>
        <Button size="sm" variant="ghost" onClick={onStop}>
          <X className="size-3.5" />
          Stop comparing
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {isLoading ? <Spinner /> : null}
        {error ? <Problem error={error} className="p-4" /> : null}
        {other && !rows.length ? (
          <Empty
            icon={<GitCompareArrows className="size-5" />}
            title="Nothing to compare"
            body="Neither session recorded an API call."
          />
        ) : null}
        {(Object.keys(words) as Compared['difference'][]).map(difference => {
          const group = rows.filter(row => row.difference === difference)
          if (!group.length) return null
          return (
            <section key={difference}>
              <h3 className="sticky top-0 z-[1] flex items-baseline gap-2 border-b border-line bg-surface px-4 py-2 text-xs font-semibold">
                {words[difference].title}
                <span className="tabular-nums subtle">{group.length}</span>
                <span className="font-normal muted">{words[difference].body}</span>
              </h3>
              {group.map(row => (
                <Row
                  key={row.endpoint}
                  row={row}
                  open={open === row.endpoint}
                  onToggle={() => setOpen(open === row.endpoint ? null : row.endpoint)}
                  onRequest={onRequest}
                />
              ))}
            </section>
          )
        })}
      </div>
    </div>
  )
}

function Row({
  row,
  open,
  onToggle,
  onRequest,
}: {
  row: Compared
  open: boolean
  onToggle: () => void
  onRequest: (id: string) => void
}) {
  const [method = '', ...path] = row.endpoint.split(' ')
  const first = shapeChanges(row.changes)[0]
  const loud = row.difference === 'outcome' || row.difference === 'shape'
  return (
    <div className={cn('border-b border-line', loud && 'bg-danger-wash/50')}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-4 py-2 text-left font-mono text-xs transition-colors hover:bg-hover"
      >
        <ChevronRight className={cn('size-3 shrink-0 subtle transition-transform', open && 'rotate-90')} />
        <span className={methodTone(method)}>{method}</span>
        <span className="min-w-0 flex-1 truncate">
          {path.join(' ')}
          {first ? <span className="ml-2 text-danger">{first.path}</span> : null}
        </span>
        {row.there ? (
          <span className={statusTone(row.there)}>{row.there.failed ? 'failed' : row.there.status}</span>
        ) : null}
        {row.here && row.there ? <span className="subtle">→</span> : null}
        {row.here ? <span className={statusTone(row.here)}>{row.here.failed ? 'failed' : row.here.status}</span> : null}
      </button>
      {open ? (
        <div className="grid grid-shrink gap-3 border-t border-line bg-surface px-4 py-3">
          {row.here && row.there ? (
            <>
              <p className="text-xs muted">
                It answered <span className={cn('font-mono', statusTone(row.there))}>{statusLine(row.there)}</span>{' '}
                there and <span className={cn('font-mono', statusTone(row.here))}>{statusLine(row.here)}</span> here.
              </p>
              <Changes before={row.there.resBody} after={row.here.resBody} />
            </>
          ) : null}
          {row.here ? (
            <Button size="sm" className="w-fit" onClick={() => onRequest(row.here?.id ?? '')}>
              Open this request
            </Button>
          ) : (
            <p className="text-xs muted">The other session called this, and this one never did.</p>
          )}
        </div>
      ) : null}
    </div>
  )
}

/** The best to compare with is the same page, with nothing wrong. Those come first. */
export function PickSession({
  open,
  onOpenChange,
  onPick,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onPick: (id: string) => void
}) {
  const { capsule } = useOpenSession()
  const [text, setText] = useState('')
  const search = useDebounced(text.trim(), 250)
  const { data, isLoading, error } = useCapsules(
    { project: capsule.projectId ?? undefined, search: search || undefined, limit: 100 },
    open,
  )
  const score = (row: CapsuleSummary) =>
    (row.environment.route === capsule.environment.route ? 2 : 0) + (row.failedRequests || row.errorCount ? 0 : 1)
  const rows = (data?.capsules ?? [])
    .filter(row => row.id !== capsule.id && row.counts.exchanges > 0)
    .sort((a, b) => score(b) - score(a) || b.createdAt - a.createdAt)
    .slice(0, 30)

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Compare with a session that worked"
      description="Playbug puts the two side by side and shows which answers differ. Record the same steps where they work, or pick one of these."
      wide
    >
      <div className="grid grid-shrink gap-3">
        <Input
          value={text}
          onChange={event => setText(event.target.value)}
          placeholder="Search sessions"
          aria-label="Search sessions"
        />
        <Problem error={error} />
        {isLoading ? <Spinner /> : null}
        {data && !rows.length ? (
          <p className="py-6 text-center text-xs muted">
            {search ? 'No session matches that.' : 'There is no other session with requests in this project yet.'}
          </p>
        ) : null}
        <ul className="grid grid-shrink gap-px">
          {rows.map(row => (
            <li key={row.id}>
              <button
                type="button"
                onClick={() => onPick(row.id)}
                className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 rounded-[var(--radius-control)] px-3 py-2 text-left transition-colors hover:bg-hover"
              >
                <span className="truncate text-sm" dir="auto">
                  {row.title}
                </span>
                {row.failedRequests || row.errorCount ? <span /> : <Badge tone="fixed">Nothing failed</Badge>}
                <span className="truncate font-mono text-2xs muted">{row.environment.route}</span>
                <span className="text-right text-2xs subtle">{relativeTime(row.createdAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  )
}
