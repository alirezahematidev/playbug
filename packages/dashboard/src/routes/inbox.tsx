import {
  environments,
  environmentLabels,
  severities,
  severityLabels,
  statuses,
  statusLabels,
  type Status,
} from '@playbug/core'
import { Inbox as InboxIcon, Layers, Search, ServerOff, SlidersHorizontal, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { FilterChip } from '../components/filter-chip'
import { Notice } from '../components/notice'
import { useSession } from '../components/session'
import { SetupChecklist } from '../components/setup-checklist'
import { Button, buttonClass, cn, Empty, Input, Spinner } from '../components/ui'
import { Bulk } from '../inbox/bulk'
import { Preview } from '../inbox/preview'
import { InboxRow, TableHeader } from '../inbox/row'
import { DeleteView, SaveView, ViewTabs } from '../inbox/views'
import { type CapsuleRow, messageOf, usePatchCapsules, useCapsules, useStats, useUsers, useViews } from '../lib/api'
import { type Command, useCommands } from '../lib/commands'
import { useDebounced } from '../lib/debounce'
import { asCapsules, builtIn, everything, type InboxQuery, readInbox, type View, writeInbox } from '../lib/inbox-query'
import { useMedia } from '../lib/media'
import { useChosenProject } from '../lib/projects'

/** One screen's worth, and how far "Load more" will go — the server caps at the same 500. */
const PAGE = 100
const MAX_PAGE = 500

/** Whether a key press is somebody typing, or meant for something with keys of its own. */
const elsewhere = (event: KeyboardEvent): boolean =>
  event.metaKey ||
  event.ctrlKey ||
  event.altKey ||
  (event.target instanceof Element &&
    Boolean(
      event.target.closest('input:not([type=checkbox]), textarea, select, [role=dialog], [role=menu], [role=listbox]'),
    ))

export function Inbox() {
  const { user } = useSession()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const { data: saved } = useViews()
  const { data: people } = useUsers()
  const { projects, project, choose } = useChosenProject()
  const views = useMemo<View[]>(() => [...builtIn, ...(saved ?? []), everything], [saved])

  // Set by "show the others" on a session; it spans every status, so no view applies.
  const signature = params.get('signature') ?? undefined
  const viewId = params.get('view') ?? 'open'
  const view = signature ? everything : (views.find(entry => entry.id === viewId) ?? (builtIn[0] as View))
  /** A view, until something about it is changed. Then the address says all of it. */
  const changed = signature ? false : params.has('custom')
  const address = changed ? writeInbox(readInbox(params)) : view.query
  const query = useMemo(() => readInbox(new URLSearchParams(address)), [address])

  const [search, setSearch] = useState(query.search)
  const settled = useDebounced(search, 250)
  const [limit, setLimit] = useState(PAGE)
  const [filtering, setFiltering] = useState(false)
  const [at, setAt] = useState<string | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const box = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const wide = useMedia('(min-width: 1180px)')

  const change = (patch: Partial<InboxQuery>) => {
    const next = writeInbox({ ...query, search, ...patch })
    const to = new URLSearchParams(next)
    if (next !== view.query) to.set('custom', '1')
    to.set('view', view.id)
    setParams(to, { replace: true })
  }
  const show = (next: View) => {
    setParams(next.id === 'open' ? {} : { view: next.id })
    setSearch(readInbox(new URLSearchParams(next.query)).search)
  }
  // The box keeps every keystroke; the address waits for the typing to stop.
  useEffect(() => {
    if (settled !== query.search && settled === search && !signature) change({ search: settled })
    // oxlint-disable-next-line react/exhaustive-deps -- typing is the trigger, and nothing else is.
  }, [settled])
  // Somewhere else asked for another list: the palette, a link, or the back button.
  // oxlint-disable-next-line react/exhaustive-deps -- only a new address, never each letter typed.
  useEffect(() => setSearch(query.search), [address])

  const { data, isLoading, isFetching, error, refetch } = useCapsules({
    ...(signature ? { project: project?.id, signature } : asCapsules(query, user.id, project?.id)),
    // Merged ones are answered for by the one they point at. Where everything is shown, they are too.
    merged: signature || view.id === 'all' ? undefined : false,
    limit,
  })
  // Another list starts at its top, with nothing ticked that is no longer on screen.
  // oxlint-disable-next-line react/exhaustive-deps -- the list is the trigger.
  useEffect(() => {
    setLimit(PAGE)
    setPicked(new Set())
    setAt(null)
  }, [address, signature, project?.id])

  const stats = useStats(project?.id)
  const rows = useMemo(() => data?.capsules ?? [], [data])
  const current = rows.find(row => row.id === at) ?? (wide ? rows[0] : undefined)
  const chosen = rows.filter(row => picked.has(row.id))
  const names = new Map((people ?? []).map(person => [person.id, person.name]))
  const patch = usePatchCapsules()
  const pick = (id: string) =>
    setPicked(before => {
      const after = new Set(before)
      if (!after.delete(id)) after.add(id)
      return after
    })

  useKeys({
    rows,
    current,
    move: row => {
      setAt(row.id)
      list.current?.querySelector(`[data-id="${CSS.escape(row.id)}"]`)?.scrollIntoView({ block: 'nearest' })
    },
    open: row => void navigate(`/c/${row.id}`),
    pick: row => pick(row.id),
    take: row => patch.mutate({ ids: [row.id], patch: { assigneeId: user.id } }),
    find: () => box.current?.focus(),
  })

  const commands = useMemo<Command[]>(
    () =>
      views.map(entry => ({
        id: `view-${entry.id}`,
        label: entry.name,
        words: 'inbox view list show',
        icon: <InboxIcon className="size-4" />,
        run: () => void navigate(`/?view=${encodeURIComponent(entry.id)}`),
      })),
    [views, navigate],
  )
  useCommands('Inbox', commands)

  const own = saved?.find(entry => entry.id === view.id && entry.mine)
  const active =
    query.status.length +
    query.severity.length +
    query.deployment.length +
    (query.assignee ? 1 : 0) +
    (query.ticket ? 1 : 0)
  const empty = data && !rows.length

  return (
    <div className="lg:flex lg:h-dvh lg:flex-col">
      <header className="flex min-h-16 flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 sm:px-5">
        <h1 className="flex-1 text-xl font-semibold">Inbox</h1>
        {changed ? <SaveView query={address} /> : null}
        {own && !changed ? <DeleteView id={own.id} name={own.name} onDeleted={() => show(builtIn[0] as View)} /> : null}
        {signature ? null : (
          <Button className="sm:hidden" aria-expanded={filtering} onClick={() => setFiltering(!filtering)}>
            <SlidersHorizontal className="size-3.5" />
            Filter{changed && active ? ` · ${active}` : ''}
          </Button>
        )}
      </header>

      {signature ? (
        <div className="flex flex-wrap items-center gap-3 border-y border-line bg-accent-wash px-4 py-2.5 sm:px-5">
          <Layers className="size-4 shrink-0 text-accent" />
          <p className="grid min-w-48 flex-1">
            <span className="text-sm font-medium">Sessions that failed the same way</span>
            <code className="truncate font-mono text-2xs muted">{signature}</code>
          </p>
          <Button size="sm" onClick={() => setParams({})}>
            Back to the inbox
          </Button>
        </div>
      ) : (
        <>
          <ViewTabs
            views={views}
            current={view.id}
            onChange={show}
            ask={entry => ({
              ...asCapsules(readInbox(new URLSearchParams(entry.query)), user.id, project?.id),
              merged: entry.id === 'all' ? undefined : false,
            })}
          />
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5 sm:px-5">
            <div className="relative min-w-56 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 subtle" />
              <Input
                ref={box}
                value={search}
                onChange={event => setSearch(event.target.value)}
                onKeyDown={event => event.key === 'Escape' && event.currentTarget.blur()}
                placeholder="Search titles, notes, or a request: /api/checkout 500"
                aria-label="Search sessions"
                dir="auto"
                className="pr-9 pl-9"
              />
              {search ? (
                <button
                  type="button"
                  aria-label="Clear the search"
                  onClick={() => {
                    setSearch('')
                    change({ search: '' })
                  }}
                  className="absolute inset-y-0 right-0 grid w-9 place-items-center subtle hover:text-fg"
                >
                  <X className="size-3.5" />
                </button>
              ) : null}
            </div>
            <div className={cn('flex-wrap gap-2 sm:flex', filtering ? 'flex' : 'hidden')}>
              <FilterChip
                label="Environment"
                options={environments.map(value => ({ value, label: environmentLabels[value] }))}
                value={query.deployment}
                onChange={deployment => change({ deployment })}
              />
              <FilterChip
                label="Severity"
                options={severities.map(value => ({ value, label: severityLabels[value] }))}
                value={query.severity}
                onChange={severity => change({ severity })}
              />
              {/* The view already says it. A chip repeating "Open and 3 more" on every tab says nothing. */}
              <FilterChip
                label="Status"
                options={statuses.map(value => ({ value, label: statusLabels[value] }))}
                value={sameStatus(query.status, view) ? [] : query.status}
                onChange={status => change({ status })}
              />
              <FilterChip
                label="Assignee"
                single
                options={[
                  { value: 'me', label: 'Me' },
                  { value: 'unassigned', label: 'Nobody' },
                  ...(people ?? [])
                    .filter(person => person.id !== user.id)
                    .map(person => ({ value: person.id, label: person.name })),
                ]}
                value={query.assignee && !(view.id === 'mine' && query.assignee === 'me') ? [query.assignee] : []}
                onChange={([assignee]) => change({ assignee: assignee ?? '' })}
              />
              <FilterChip
                label="Ticket"
                single
                options={[
                  { value: 'yes' as const, label: 'Has a ticket' },
                  { value: 'no' as const, label: 'No ticket' },
                ]}
                value={query.ticket ? [query.ticket] : []}
                onChange={([ticket]) => change({ ticket: ticket ?? '' })}
              />
            </div>
          </div>
        </>
      )}

      <Bulk picked={chosen} people={people ?? []} onClear={() => setPicked(new Set())} />

      <div className={cn('min-h-0 flex-1 lg:grid', wide && current && 'grid-cols-[minmax(0,1fr)_19.5rem]')}>
        <div className="@container min-w-0 lg:overflow-y-auto">
          <div className="grid gap-3 px-4 py-3 empty:hidden sm:px-5">
            <SetupChecklist />
            <Adrift count={stats.data?.unplaced ?? 0} />
          </div>
          {isLoading ? (
            <Spinner />
          ) : rows.length ? (
            <>
              <TableHeader
                all={chosen.length === rows.length}
                onAll={() => setPicked(chosen.length === rows.length ? new Set() : new Set(rows.map(row => row.id)))}
              />
              <ul ref={list} aria-label="Sessions">
                {rows.map(row => (
                  <InboxRow
                    key={row.id}
                    capsule={row}
                    project={
                      !project && projects.length > 1
                        ? projects.find(entry => entry.id === row.projectId)?.name
                        : undefined
                    }
                    assignee={row.assigneeId ? names.get(row.assigneeId) : undefined}
                    current={row.id === current?.id}
                    picked={picked.has(row.id)}
                    onPick={() => pick(row.id)}
                    onLook={wide ? () => setAt(row.id) : undefined}
                  />
                ))}
              </ul>
              {/* It used to stop at a hundred and say nothing, and a list that quietly hides
                  two hundred sessions reads as a list that is complete. */}
              {data && data.total > rows.length ? (
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
                  <p className="text-xs muted tabular-nums">
                    Showing {rows.length} of {data.total}
                  </p>
                  {limit < MAX_PAGE ? (
                    <Button onClick={() => setLimit(value => value + PAGE)} loading={isFetching}>
                      Load more
                    </Button>
                  ) : (
                    <p className="text-xs muted">Search or filter to see the rest.</p>
                  )}
                </div>
              ) : null}
            </>
          ) : error ? (
            <Empty
              icon={<ServerOff className="size-5" />}
              title="The inbox did not load"
              body={messageOf(error)}
              action={
                <Button loading={isFetching} onClick={() => void refetch()}>
                  Try again
                </Button>
              }
            />
          ) : empty ? (
            // No sessions at all is a setup problem, and no matching ones is a filter
            // nobody remembers turning on. Told apart, because the way out differs.
            (stats.data?.total ?? 0) > 0 ? (
              <NothingHere view={view} changed={changed} onAll={() => show(everything)} onView={() => show(view)} />
            ) : project ? (
              <Empty
                icon={<InboxIcon className="size-5" />}
                title={`Nothing reported on ${project.name} yet`}
                action={
                  projects.length > 1 ? (
                    <Button onClick={() => choose(undefined)}>Show every project</Button>
                  ) : (
                    <Start />
                  )
                }
              />
            ) : (
              <Empty
                icon={<InboxIcon className="size-5" />}
                title="Nothing here yet"
                body="Install the extension, open a site one of your projects lists, and press Record. The session lands here as soon as it is sent."
                action={<Start />}
              />
            )
          ) : null}
        </div>
        {wide && current ? <Preview key={current.id} capsule={current} /> : null}
      </div>
    </div>
  )
}

const sameStatus = (status: Status[], view: View): boolean =>
  view.id !== 'all' && readInbox(new URLSearchParams(view.query)).status.join() === status.join()

/** The list from the keyboard, for somebody going through forty of them. */
function useKeys({
  rows,
  current,
  move,
  open,
  pick,
  take,
  find,
}: {
  rows: CapsuleRow[]
  current: CapsuleRow | undefined
  move: (row: CapsuleRow) => void
  open: (row: CapsuleRow) => void
  pick?: (row: CapsuleRow) => void
  take?: (row: CapsuleRow) => void
  find: () => void
}) {
  // oxlint-disable-next-line react/exhaustive-deps -- listens again on every render, so it never acts on an old list.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (elsewhere(event)) return
      const index = current ? rows.indexOf(current) : -1
      const next = (by: number) => rows[Math.min(rows.length - 1, Math.max(0, index + by))]
      const row =
        event.key === 'j' || event.key === 'ArrowDown'
          ? next(1)
          : event.key === 'k' || event.key === 'ArrowUp'
            ? next(-1)
            : undefined
      if (row) move(row)
      else if (event.key === '/') find()
      // On a button or a link, Enter is that button's.
      else if (event.key === 'Enter' && current && !(event.target as Element).closest('a, button')) open(current)
      else if (event.key === 'x' && current && pick) pick(current)
      else if (event.key === 'a' && current && take) take(current)
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
}

function NothingHere({
  view,
  changed,
  onAll,
  onView,
}: {
  view: View
  changed: boolean
  onAll: () => void
  onView: () => void
}) {
  if (changed) {
    return (
      <Empty
        icon={<Search className="size-5" />}
        title="Nothing matches"
        body={`Not in “${view.name}” with this search and these filters.`}
        action={
          <span className="flex flex-wrap justify-center gap-2">
            {view.id === everything.id ? null : <Button onClick={onView}>Clear the filters</Button>}
            <Button onClick={onAll}>Show everything</Button>
          </span>
        }
      />
    )
  }
  const words: Record<string, string> = {
    open: 'Nothing is open',
    triage: 'Everything has been looked at',
    mine: 'Nothing is yours right now',
    verify: 'Nothing is waiting to be checked',
  }
  return (
    <Empty
      icon={<InboxIcon className="size-5" />}
      title={words[view.id] ?? `Nothing in “${view.name}”`}
      action={<Button onClick={onAll}>Show everything</Button>}
    />
  )
}

function Start() {
  const { user } = useSession()
  return (
    <Link to={user.owner ? '/setup' : '/settings/install'} className={buttonClass({ variant: 'primary' })}>
      {user.owner ? 'Continue setting up' : 'Install the extension'}
    </Link>
  )
}

/** Sessions carried over from before projects existed. They are here, and belong to nothing yet. */
function Adrift({ count }: { count: number }) {
  const { user } = useSession()
  if (!count || !user.owner) return null
  return (
    <Notice tone="warning">
      {count} older session{count === 1 ? ' has' : 's have'} no project. Add the site{' '}
      {count === 1 ? 'it was' : 'they were'} recorded on to a project in{' '}
      <Link to="/settings/projects" className="text-accent underline underline-offset-2">
        Settings
      </Link>
      , and {count === 1 ? 'it moves' : 'they move'} there.
    </Notice>
  )
}
