import {
  broke,
  endpointOf,
  type Exchange,
  type Finding,
  findingsIn,
  groupBy,
  isAsset,
  type Observed,
  unrecordedCalls,
} from '@playbug/core'
import { ArrowDown, ArrowUp, CircleHelp, Eye, GitCompareArrows, Layers, Pencil, Search, Wifi, X } from 'lucide-react'
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ExchangeDetail } from '../components/exchange'
import { Button, cn, Disclosure, Empty, SearchField, Tooltip } from '../components/ui'
import { bytes, duration, pathOf } from '../lib/format'
import { filterExchanges, hostOf, parseQuery, sortExchanges } from '../lib/network-query'
import { ComparedWith, PickSession } from '../network/compared'
import { ExchangeRow, type Group, GroupRow, ListHeader, type Sort, useLiveRow } from '../network/list'
import { Overview, type Range } from '../network/overview'
import { useOpenSession } from '../session/context'
import { usePlaybackValue } from '../session/playback'

/** What each quick filter types for you. They are the query, so the two can never disagree. */
const quick = [
  { term: 'is:failed', label: 'Failed', test: broke },
  { term: 'status:5xx', label: '5xx', test: (e: Exchange) => !e.failed && e.status >= 500 },
  { term: 'status:4xx', label: '4xx', test: (e: Exchange) => !e.failed && e.status >= 400 && e.status < 500 },
  { term: 'is:slow', label: 'Slow', test: (e: Exchange) => e.duration >= 1000 },
] as const

const withTerm = (query: string, term: string): string =>
  query.split(/\s+/).includes(term)
    ? query
        .split(/\s+/)
        .filter(word => word !== term)
        .join(' ')
    : `${query.trim()} ${term}`.trim()

/**
 * Everything the app asked its servers for, and the one that broke it.
 *
 * The list answers to the keyboard, the video and the address bar at once, so a request can
 * be found by scrolling, by watching or from a link, and it is the same request.
 */
export function NetworkPanel({
  selected,
  reveal,
  query,
  against,
  onSelect,
  onQuery,
  onAgainst,
}: {
  /** The open request, from the address. */
  selected?: string
  /** A field in its answer to show. */
  reveal?: string
  query: string
  /** Another session to hold this one against. */
  against?: string
  onSelect: (id: string | null) => void
  onQuery: (query: string) => void
  onAgainst: (id: string | null) => void
}) {
  const { capsule, edits, discardEdits, reproduce } = useOpenSession()
  const { exchanges } = capsule
  const [assets, setAssets] = useState(false)
  const [grouped, setGrouped] = useState(false)
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set())
  const [sort, setSort] = useState<Sort>({ key: 'time', descending: false })
  const [range, setRange] = useState<Range | null>(null)
  const [finding, setFinding] = useState<Finding | null>(null)
  const [picking, setPicking] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)

  const assetCount = useMemo(() => exchanges.filter(isAsset).length, [exchanges])
  const findings = useMemo(() => findingsIn(exchanges), [exchanges])
  // An asset that failed is a real answer to "why is the page blank", so it is never the
  // part that is hidden.
  const listed = useMemo(
    () => (assets ? exchanges : exchanges.filter(exchange => !isAsset(exchange) || broke(exchange))),
    [exchanges, assets],
  )
  const terms = useMemo(() => parseQuery(query), [query])
  const find = terms.find(term => term.field === 'text' && !term.not)?.value
  const rows = useMemo(() => {
    const only = finding && new Set(finding.ids)
    const within = listed.filter(
      exchange =>
        (!only || only.has(exchange.id)) &&
        (!range || (exchange.t + exchange.duration >= range[0] && exchange.t <= range[1])),
    )
    return sortExchanges(filterExchanges(within, terms), sort.key, sort.descending)
  }, [listed, finding, range, terms, sort])
  const groups = useMemo<Group[]>(
    () =>
      grouped
        ? [...groupBy(rows, endpointOf)].map(([endpoint, group]) => ({
            endpoint,
            exchanges: group,
            broken: group.filter(broke).length,
            slowest: Math.max(...group.map(exchange => exchange.duration)),
          }))
        : [],
    [grouped, rows],
  )
  /** What the arrows walk through: a closed group has nothing in it to stop at. */
  const visible = useMemo(
    () => (grouped ? groups.flatMap(group => (openGroups.has(group.endpoint) ? group.exchanges : [])) : rows),
    [grouped, groups, openGroups, rows],
  )

  const end = usePlaybackValue(state => state.end)
  const start = useMemo(() => Math.min(0, ...exchanges.map(exchange => exchange.t)), [exchanges])
  const pageHost = hostOf(capsule.environment.url)
  const open = exchanges.find(exchange => exchange.id === selected)
  const at = visible.findIndex(exchange => exchange.id === selected)

  useLiveRow(list, exchanges)

  // Sent here from somewhere else, to a row the filters may be hiding.
  const arrived = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!open || arrived.current === open.id) return
    arrived.current = open.id
    if (isAsset(open) && !broke(open)) setAssets(true)
    if (grouped) setOpenGroups(current => new Set([...current, endpointOf(open)]))
    requestAnimationFrame(() =>
      list.current?.querySelector(`[data-request="${CSS.escape(open.id)}"]`)?.scrollIntoView({ block: 'nearest' }),
    )
  }, [open, grouped])

  const select = useCallback(
    (id: string) => {
      arrived.current = id
      onSelect(id)
    },
    [onSelect],
  )
  const step = (by: number) => {
    const next = visible[at === -1 ? (by > 0 ? 0 : visible.length - 1) : at + by]
    if (!next) return
    select(next.id)
    list.current?.querySelector(`[data-request="${CSS.escape(next.id)}"]`)?.scrollIntoView({ block: 'nearest' })
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const typing = event.target instanceof HTMLElement && event.target.matches('input, textarea, [contenteditable]')
    if (event.key === 'Escape') {
      if (typing) (event.target as HTMLElement).blur()
      else if (selected) onSelect(null)
      else return
    } else if (typing) return
    else if (event.key === 'j' || event.key === 'ArrowDown') step(1)
    else if (event.key === 'k' || event.key === 'ArrowUp') step(-1)
    else if (event.key === '/') search.current?.focus()
    else return
    event.preventDefault()
  }

  const clear = () => {
    onQuery('')
    setRange(null)
    setFinding(null)
  }
  const narrowed = Boolean(query.trim() || range || finding)
  const words = query.split(/\s+/)

  if (!exchanges.length) return <NothingRecorded observed={capsule.observed ?? []} />

  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the keys work from anywhere in here; each control is also reachable by itself.
    <div onKeyDown={onKeyDown} className="@container flex min-h-0 flex-1 flex-col">
      <div className="grid gap-2 border-b border-line px-4 py-3">
        <div className="flex items-center gap-2">
          <SearchField
            ref={search}
            value={query}
            onChange={onQuery}
            label="Search requests"
            placeholder="Search addresses and bodies"
            className="flex-1"
            after={
              <button
                type="button"
                aria-label="How to search"
                data-tip="Words search addresses and bodies. Narrow with status:5xx, method:post, host:api, type:json, is:slow, or a minus to leave out: -method:get. Press / to search, j and k to move."
                className="grid size-6 shrink-0 place-items-center rounded-md subtle transition-colors hover:text-fg"
              >
                <CircleHelp className="size-3.5" />
              </button>
            }
          />
          <Tooltip label="Compare with a session that worked">
            <Button
              size="icon"
              className="size-9"
              aria-label="Compare with another session"
              onClick={() => setPicking(true)}
            >
              <GitCompareArrows className="size-4" />
            </Button>
          </Tooltip>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {quick.map(({ term, label, test }) => {
            const count = listed.filter(test).length
            const on = words.includes(term)
            return count || on ? (
              <Chip key={term} on={on} onClick={() => onQuery(withTerm(query, term))} alarm={term === 'is:failed'}>
                {label} <span className="tabular-nums opacity-70">{count}</span>
              </Chip>
            ) : null
          })}
          <span className="flex-1" />
          <Chip on={grouped} onClick={() => setGrouped(current => !current)}>
            <Layers className="size-3" />
            By endpoint
          </Chip>
          {assetCount ? (
            <Chip on={assets} onClick={() => setAssets(current => !current)}>
              Assets <span className="tabular-nums opacity-70">{assetCount}</span>
            </Chip>
          ) : null}
        </div>
      </div>

      {against ? (
        <ComparedWith
          id={against}
          onStop={() => onAgainst(null)}
          onRequest={id => {
            onAgainst(null)
            select(id)
          }}
        />
      ) : (
        <>
          {/* A request open under the list needs the room these two take. Beside it, they stay. */}
          <div className={cn(open && 'lg:hidden @4xl:block')}>
            {findings.length ? (
              <Findings
                findings={findings}
                active={finding}
                onPick={next => {
                  setFinding(next)
                  if (next?.ids[0]) select(next.ids[0])
                }}
              />
            ) : null}
            <Overview exchanges={listed} range={range} onRange={setRange} />
          </div>
          <div
            className={cn(
              'flex min-h-0 flex-1 flex-col',
              open && '@4xl:grid @4xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] @4xl:grid-rows-[minmax(0,1fr)]',
            )}
          >
            <div
              className={cn(
                '@container flex min-h-0 flex-col',
                open ? 'lg:max-h-[38%] lg:shrink-0 @4xl:max-h-none @4xl:border-r @4xl:border-line' : 'flex-1',
              )}
            >
              <ListHeader sort={sort} onSort={setSort} />
              {/* oxlint-disable-next-line jsx-a11y/interactive-supports-focus -- it is focusable, through tabIndex. */}
              <div
                ref={list}
                role="listbox"
                aria-label="Requests"
                aria-activedescendant={selected ? `request-${selected}` : undefined}
                tabIndex={0}
                className="min-h-0 flex-1 outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--accent)] lg:overflow-y-auto"
              >
                {grouped
                  ? groups.map(group => (
                      <div key={group.endpoint} role="presentation">
                        <GroupRow
                          group={group}
                          open={openGroups.has(group.endpoint)}
                          onToggle={endpoint =>
                            setOpenGroups(current => {
                              const next = new Set(current)
                              if (!next.delete(endpoint)) next.add(endpoint)
                              return next
                            })
                          }
                        />
                        {openGroups.has(group.endpoint) ? group.exchanges.map(row) : null}
                      </div>
                    ))
                  : rows.map(row)}
                {rows.length ? null : (
                  <Empty
                    icon={<Search className="size-5" />}
                    title={narrowed ? 'No request matches' : 'No API calls'}
                    body={
                      narrowed
                        ? `${listed.length} requests are hidden by what you chose.`
                        : `All ${exchanges.length} requests were scripts, images and other files.`
                    }
                    action={
                      <Button size="sm" onClick={narrowed ? clear : () => setAssets(true)}>
                        {narrowed ? 'Show all of them' : 'Show the files'}
                      </Button>
                    }
                  />
                )}
                <Unrecorded observed={capsule.observed ?? []} exchanges={exchanges} assets={assets} />
              </div>
              <p
                className={cn(
                  'flex items-center gap-2 border-t border-line px-4 py-1.5 text-2xs muted',
                  open && 'lg:hidden',
                )}
              >
                <span className="tabular-nums">
                  {narrowed ? `${rows.length} of ${listed.length}` : listed.length} requests ·{' '}
                  {bytes(rows.reduce((sum, exchange) => sum + (exchange.resBody?.length ?? 0), 0))}
                </span>
                {narrowed ? (
                  <button type="button" onClick={clear} className="text-accent hover:underline">
                    Show all
                  </button>
                ) : null}
              </p>
            </div>

            {open ? (
              <aside
                aria-label="Request"
                className={cn(
                  'min-h-0 bg-canvas p-4',
                  // A phone has no room beside or under the list, so the request takes the screen.
                  'fixed inset-0 z-40 overflow-y-auto lg:static lg:z-auto lg:flex-1 lg:border-t lg:border-line @4xl:lg:border-t-0',
                )}
              >
                <ExchangeDetail
                  key={open.id}
                  exchange={open}
                  reveal={reveal}
                  actions={
                    <span className="flex shrink-0 items-center">
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-7"
                        aria-label="Previous request"
                        disabled={at <= 0}
                        onClick={() => step(-1)}
                      >
                        <ArrowUp className="size-4" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-7"
                        aria-label="Next request"
                        disabled={at >= visible.length - 1}
                        onClick={() => step(1)}
                      >
                        <ArrowDown className="size-4" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="size-7"
                        aria-label="Close the request"
                        onClick={() => onSelect(null)}
                      >
                        <X className="size-4" />
                      </Button>
                    </span>
                  }
                />
              </aside>
            ) : null}
          </div>
        </>
      )}

      {edits.size ? (
        <div className="flex flex-wrap items-center gap-2 border-t border-line bg-accent-wash px-4 py-2 text-xs">
          <Pencil className="size-3.5 text-accent" />
          <span className="flex-1">
            {edits.size === 1 ? 'One answer is' : `${edits.size} answers are`} edited for the next replay.
          </span>
          <Button size="sm" variant="ghost" onClick={discardEdits}>
            Discard
          </Button>
          <Button size="sm" variant="primary" onClick={reproduce}>
            Replay with {edits.size === 1 ? 'it' : 'them'}
          </Button>
        </div>
      ) : null}

      <PickSession
        open={picking}
        onOpenChange={setPicking}
        onPick={id => {
          setPicking(false)
          onAgainst(id)
        }}
      />
    </div>
  )

  function row(exchange: Exchange) {
    return (
      <ExchangeRow
        key={exchange.id}
        exchange={exchange}
        pageHost={pageHost}
        start={start}
        span={Math.max(1, end - start)}
        selected={exchange.id === selected}
        edited={edits.has(exchange.id)}
        find={find}
        onSelect={select}
      />
    )
  }
}

function Chip({
  on,
  onClick,
  alarm,
  children,
}: {
  on: boolean
  onClick: () => void
  alarm?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cn(
        'inline-flex h-6 items-center gap-1.5 rounded-md border px-2 text-xs transition-colors',
        on
          ? 'border-accent bg-accent-wash text-accent'
          : 'border-line muted hover:border-line-strong hover:bg-hover hover:text-fg',
        alarm && !on && 'text-danger hover:text-danger',
      )}
    >
      {children}
    </button>
  )
}

/** What is odd about the traffic that nobody asked about. */
function Findings({
  findings,
  active,
  onPick,
}: {
  findings: Finding[]
  active: Finding | null
  onPick: (finding: Finding | null) => void
}) {
  return (
    <div className="flex items-center gap-2 border-b border-line pl-4 text-xs">
      <Eye className="size-3.5 shrink-0 text-warning" aria-hidden />
      <ul aria-label="Worth a look" className="no-scrollbar flex min-w-0 flex-1 gap-1.5 overflow-x-auto py-1.5 pr-4">
        {findings.map(finding => {
          const on = active === finding
          return (
            <li key={`${finding.kind} ${finding.text}`} className="shrink-0">
              <button
                type="button"
                aria-pressed={on}
                data-tip={on ? 'Show the other requests again' : 'Show only these requests'}
                onClick={() => onPick(on ? null : finding)}
                className={cn(
                  'inline-flex h-6 items-center gap-1.5 rounded-md px-2 whitespace-nowrap transition-colors',
                  on ? 'bg-accent-wash text-accent' : 'bg-sunken hover:bg-hover',
                )}
              >
                {finding.text}
                {on ? <X className="size-3" /> : null}
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function NothingRecorded({ observed }: { observed: Observed[] }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <Empty
        icon={<Wifi className="size-5" />}
        title="No requests were recorded"
        body={
          observed.length
            ? 'This was sent without a recording. The browser still kept a list of what the page asked for, without the bodies, and there is nothing to replay.'
            : 'Nothing was being recorded while the page talked to its server, or the page never asked for anything.'
        }
      />
      {observed.length ? <ObservedTable observed={observed} /> : null}
    </div>
  )
}

/** Apart from the list: these have no bodies, and beside the others they would promise a replay. */
function Unrecorded({ observed, exchanges, assets }: { observed: Observed[]; exchanges: Exchange[]; assets: boolean }) {
  const missed = useMemo(
    () => unrecordedCalls(observed, exchanges).filter(entry => assets || !isAsset(entry)),
    [observed, exchanges, assets],
  )
  if (!missed.length) return null
  return (
    <Disclosure
      className="border-b border-line"
      open={missed.some(entry => (entry.status ?? 0) >= 400)}
      summaryClass="px-4 py-2 text-xs muted"
      summary={`${missed.length} more seen by the browser but not recorded, so they have no bodies`}
    >
      <ObservedTable observed={missed} />
    </Disclosure>
  )
}

function ObservedTable({ observed }: { observed: Observed[] }) {
  return (
    <div className="overflow-x-auto border-t border-line">
      <table className="w-full font-mono text-xs">
        <thead className="sr-only">
          <tr>
            <th>At</th>
            <th>Address</th>
            <th>Status</th>
            <th>Time</th>
          </tr>
        </thead>
        <tbody>
          {observed.map((entry, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- a finished recording never reorders.
            <tr key={index} className="border-t border-line first:border-t-0">
              <td className="w-16 px-4 py-1.5 tabular-nums subtle">{duration(entry.t)}</td>
              <td className="py-1.5 break-all" data-tip={entry.url}>
                {pathOf(entry.url)}
              </td>
              {/* Another origin's response hides its status. Saying so beats showing a 0. */}
              <td className={cn('px-2 py-1.5 text-right tabular-nums', (entry.status ?? 0) >= 400 && 'text-danger')}>
                {entry.status ?? 'hidden'}
              </td>
              <td className="px-4 py-1.5 text-right tabular-nums muted">{duration(entry.duration)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
