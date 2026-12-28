import { bodySize, type Exchange } from '@playbug/core'
import { ArrowDown, ArrowUp, ChevronRight } from 'lucide-react'
import { memo, type RefObject, useEffect, useMemo } from 'react'
import { barTone, methodTone, statusTone } from '../components/exchange-look'
import { Highlighted } from '../components/highlighted'
import { Badge, cn } from '../components/ui'
import { bytes, duration } from '../lib/format'
import { excerpt, hostOf, readable, type SortKey, whereFound } from '../lib/network-query'
import { usePlayback, usePlaybackValue } from '../session/playback'

/** Columns come and go with the room the list has, not with the window. */
const columns = cn(
  'grid items-center gap-x-3 px-4',
  'grid-cols-[3.25rem_minmax(0,1fr)_3.25rem_3.5rem]',
  '@lg:grid-cols-[3.25rem_minmax(0,1fr)_3.25rem_3.5rem_6rem]',
  '@3xl:grid-cols-[3rem_3.25rem_minmax(0,1fr)_3.25rem_4rem_3.5rem_9rem]',
)
const bars: Record<string, string> = {
  danger: 'bg-danger',
  warning: 'bg-warning',
  info: 'bg-info',
  leaf: 'bg-leaf',
}

export interface Sort {
  key: SortKey
  descending: boolean
}

export function ListHeader({ sort, onSort }: { sort: Sort; onSort: (sort: Sort) => void }) {
  const head = (key: SortKey, label: string, className?: string) => {
    const on = sort.key === key
    const Arrow = sort.descending ? ArrowDown : ArrowUp
    return (
      <button
        type="button"
        aria-label={`Sort by ${label.toLowerCase()}`}
        aria-pressed={on}
        // The largest and the slowest are what a sort by them is for, so those come first.
        onClick={() =>
          onSort({ key, descending: on ? !sort.descending : key === 'duration' || key === 'size' || key === 'status' })
        }
        className={cn('flex items-center gap-1 text-left transition-colors hover:text-fg', on && 'text-fg', className)}
      >
        {label}
        {on ? <Arrow className="size-3" /> : null}
      </button>
    )
  }
  return (
    <div className={cn(columns, 'h-8 border-b border-line bg-surface text-xs muted')}>
      {head('time', 'At', 'hidden @3xl:flex')}
      <span>Method</span>
      {head('path', 'Path')}
      {head('status', 'Status', 'justify-end')}
      {head('size', 'Size', 'hidden justify-end @3xl:flex')}
      {head('duration', 'Time', 'justify-end')}
      {head('time', 'When', 'hidden @lg:flex')}
    </div>
  )
}

export interface Group {
  endpoint: string
  exchanges: Exchange[]
  broken: number
  slowest: number
}

export const GroupRow = memo(function GroupRow({
  group,
  open,
  onToggle,
}: {
  group: Group
  open: boolean
  onToggle: (endpoint: string) => void
}) {
  const [method = '', ...path] = group.endpoint.split(' ')
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => onToggle(group.endpoint)}
      className="flex w-full items-center gap-2 border-b border-line bg-sunken px-4 py-2 text-left font-mono text-xs transition-colors hover:bg-hover"
    >
      <ChevronRight className={cn('size-3 shrink-0 subtle transition-transform', open && 'rotate-90')} />
      <span className={methodTone(method)}>{method}</span>
      <span className="min-w-0 flex-1 truncate">{path.join(' ')}</span>
      {group.broken ? <Badge tone="error">{group.broken} failed</Badge> : null}
      <span className="shrink-0 tabular-nums muted">×{group.exchanges.length}</span>
      <span className="w-14 shrink-0 text-right tabular-nums subtle" data-tip="The slowest of them">
        {duration(group.slowest)}
      </span>
    </button>
  )
})

export const ExchangeRow = memo(function ExchangeRow({
  exchange,
  pageHost,
  span,
  start,
  selected,
  edited,
  find,
  onSelect,
}: {
  exchange: Exchange
  pageHost: string
  /** The session, for the bar that says when. */
  span: number
  start: number
  selected: boolean
  edited: boolean
  /** What was typed, to show where it is. */
  find?: string
  onSelect: (id: string) => void
}) {
  const host = hostOf(exchange.url)
  const broken = exchange.failed || exchange.status >= 400
  const found = find ? whereFound(exchange, find) : null
  const body = found === 'response' ? exchange.resBody : found === 'request' ? exchange.reqBody : undefined
  const near = body && find ? excerpt(body, find) : null
  return (
    <div
      role="option"
      id={`request-${exchange.id}`}
      data-request={exchange.id}
      aria-selected={selected}
      tabIndex={-1}
      onClick={() => onSelect(exchange.id)}
      onKeyDown={undefined}
      className={cn(
        columns,
        'min-h-9 cursor-pointer border-b border-line py-1.5 font-mono text-xs transition-colors',
        '[contain-intrinsic-size:auto_2.25rem] [content-visibility:auto]',
        'data-[live]:shadow-[inset_2px_0_0_var(--mark)]',
        broken ? 'bg-danger-wash/60 hover:bg-danger-wash' : 'hover:bg-hover',
        selected && 'bg-accent-wash hover:bg-accent-wash',
        selected && broken && 'bg-danger-wash outline outline-1 -outline-offset-1 outline-danger/40',
      )}
    >
      <span className="hidden tabular-nums subtle @3xl:block">{duration(exchange.t)}</span>
      <span className={methodTone(exchange.method)}>{exchange.method}</span>
      <span className="grid min-w-0">
        <span className="flex min-w-0 items-center gap-2">
          <Path url={exchange.url} find={found === 'address' ? find : undefined} />
          {/* A call to another host is often the one that matters, and a path alone hides it. */}
          {host && host !== pageHost ? (
            <span className="hidden max-w-40 shrink-0 truncate text-2xs subtle @2xl:inline" data-cut={host}>
              {host}
            </span>
          ) : null}
          {edited ? <Badge tone="accent">Edited</Badge> : null}
        </span>
        {near ? (
          <span className="truncate text-2xs muted">
            {found === 'request' ? 'Sent ' : ''}
            {near.before}
            <mark>{near.hit}</mark>
            {near.after}
          </span>
        ) : null}
      </span>
      <span className={cn('text-right tabular-nums', statusTone(exchange))}>
        {exchange.failed ? 'failed' : exchange.status}
      </span>
      <span className="hidden text-right tabular-nums muted @3xl:block">{bytes(bodySize(exchange.resBody))}</span>
      <span className={cn('text-right tabular-nums', exchange.duration >= 1000 ? 'text-warning' : 'muted')}>
        {duration(exchange.duration)}
      </span>
      <span className="relative hidden h-1 rounded-full bg-hover @lg:block">
        <span
          className={cn('absolute inset-y-0 min-w-1 rounded-full', bars[barTone(exchange)])}
          style={{
            left: `${Math.max(0, Math.min(98, ((exchange.t - start) / span) * 100))}%`,
            width: `${Math.max(0, Math.min(100, (exchange.duration / span) * 100))}%`,
            maxWidth: `${Math.max(2, 100 - ((exchange.t - start) / span) * 100)}%`,
          }}
        />
      </span>
    </div>
  )
})

/** The end of a path is what tells two apart, so it is the part that stays bright. */
function Path({ url, find }: { url: string; find?: string }) {
  const [path, query] = useMemo(() => {
    try {
      const parsed = new URL(url)
      return [readable(parsed.pathname), readable(parsed.search)]
    } catch {
      return [url, '']
    }
  }, [url])
  return (
    <span className="min-w-0 truncate" data-cut={readable(url)}>
      <Highlighted text={path} find={find} />
      <span className="subtle">
        <Highlighted text={query} find={find} />
      </span>
    </span>
  )
}

/**
 * Marks the request the video is at. Written onto the row directly: a session has
 * thousands of them, and this moves several times a second.
 */
export function useLiveRow(list: RefObject<HTMLElement | null>, exchanges: Exchange[]): void {
  const playback = usePlayback()
  const playing = usePlaybackValue(state => state.playing)
  useEffect(() => {
    if (!playback) return
    const inOrder = [...exchanges].sort((a, b) => a.t - b.t)
    let row: Element | null = null
    const follow = () => {
      const { now } = playback.get()
      let live: Exchange | undefined
      for (const exchange of inOrder) {
        if (exchange.t > now) break
        live = exchange
      }
      const next = live ? (list.current?.querySelector(`[data-request="${CSS.escape(live.id)}"]`) ?? null) : null
      if (next === row) return
      row?.removeAttribute('data-live')
      next?.setAttribute('data-live', '')
      row = next
      if (playing) next?.scrollIntoView({ block: 'nearest' })
    }
    follow()
    const stop = playback.subscribe(follow)
    return () => {
      stop()
      row?.removeAttribute('data-live')
    }
  }, [playback, exchanges, list, playing])
}
