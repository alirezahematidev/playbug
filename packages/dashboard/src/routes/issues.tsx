import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Link2,
  MessageSquarePlus,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Ticket,
  Trash2,
  TriangleAlert,
  Workflow,
} from 'lucide-react'
import { motion } from 'motion/react'
import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { Problem } from '../components/notice'
import { PersonPicker } from '../components/person-picker'
import { ProjectSelect } from '../components/project-select'
import { useSession } from '../components/session'
import {
  Badge,
  Button,
  badgeColumn,
  buttonClass,
  Card,
  Dialog,
  DropdownMenu,
  Empty,
  Field,
  Input,
  Select,
  Spinner,
  Textarea,
} from '../components/ui'
import { Confirm } from '../components/ui/confirm'
import { Picker } from '../components/ui/picker'
import {
  fetchTransitions,
  type IssueFilters,
  type IssueInput,
  type JiraIssue,
  type JiraMeta,
  messageOf,
  reasonOf,
  useCommentIssue,
  useCreateIssue,
  useDeleteIssue,
  useJira,
  useJiraIssues,
  useJiraMeta,
  useTransitionIssue,
  useUpdateIssue,
} from '../lib/api'
import { cn } from '../lib/cn'
import { useDebounced } from '../lib/debounce'
import { relativeTime } from '../lib/format'
import { useChosenProject } from '../lib/projects'

/** What the screen holds. Which project it is about is chosen elsewhere, and added on the way out. */
type Filters = Omit<IssueFilters, 'project'>

/** Jira's own status category, stable across custom workflow names. */
const categoryTone: Record<string, string> = {
  new: 'bg-[var(--surface-hover)] muted border-[var(--border)]',
  indeterminate: 'bg-info-wash text-info border-info/30',
  done: 'bg-leaf-wash text-leaf border-leaf/30',
}

const priorityTone: Record<string, string> = {
  Highest: 'text-danger',
  'Hightest (Blocker)': 'text-danger',
  Critical: 'text-danger',
  High: 'text-warning',
  Major: 'text-warning',
  Medium: 'muted',
  Normal: 'muted',
}

const SORTS = [
  { value: 'updated', label: 'Last updated' },
  { value: 'created', label: 'Created' },
  { value: 'priority', label: 'Priority' },
  { value: 'status', label: 'Status' },
  { value: 'key', label: 'Issue key' },
  { value: 'assignee', label: 'Assignee' },
]

/** Lifted out of `Issues`: inline, the filter bar alone pushed it past the
 *  cognitive-complexity ceiling, and it has no state of its own. */
function FilterBar({
  project,
  filters,
  meta,
  onPatch,
}: {
  project: string
  filters: Filters
  meta?: JiraMeta
  onPatch: (next: Partial<Filters>) => void
}) {
  const patch = onPatch
  // Every character used to be a JQL call against somebody's Jira. The input is
  // controlled so typing is immediate; the filter it drives is not.
  const [text, setText] = useState(filters.search ?? '')
  const settled = useDebounced(text)
  useEffect(() => {
    const next = settled || undefined
    if (next !== filters.search) patch({ search: next })
  }, [settled, filters.search, patch])

  return (
    <Card className="grid gap-3 p-3">
      {/* Two rows with two jobs: find and order on top, narrow underneath. The
          sort pair keeps `ml-auto` so that when it wraps to a line of its own it
          sits against the right edge rather than stranded on the left. */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 subtle" />
          <Input
            value={text}
            onChange={event => setText(event.target.value)}
            placeholder="Search Jira summaries and comments…"
            className="w-full pl-9"
          />
        </div>
        {/* Full width once it has a line to itself, rather than hugging the right
            edge over a strip of dead space. */}
        <div className="flex w-full items-center gap-2 sm:ml-auto sm:w-auto">
          <Select
            value={filters.sort ?? 'updated'}
            onChange={value => patch({ sort: value })}
            aria-label="Sort by"
            className="min-w-0 flex-1 sm:w-40 sm:flex-none"
            options={SORTS}
          />
          <Button
            variant="default"
            onClick={() => patch({ direction: filters.direction === 'ASC' ? 'DESC' : 'ASC' })}
            aria-label={filters.direction === 'ASC' ? 'Sort ascending' : 'Sort descending'}
          >
            {filters.direction === 'ASC' ? (
              <ArrowUpNarrowWide className="size-3.5" />
            ) : (
              <ArrowDownWideNarrow className="size-3.5" />
            )}
            {filters.direction === 'ASC' ? 'Asc' : 'Desc'}
          </Button>
        </div>
      </div>

      {/* A grid, not a wrapping flex: equal columns mean the controls line up at
          every width instead of leaving a ragged edge and a half-empty last row.
          The widths live here, on the layout, so `w-full` is all each one needs. */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
        <Select
          value={filters.issueType ?? 'any'}
          onChange={value => patch({ issueType: value === 'any' ? undefined : value })}
          aria-label="Issue type"
          className="w-full"
          options={[
            { value: 'any', label: 'All types' },
            ...(meta?.issueTypes ?? []).map(type => ({ value: type, label: type })),
          ]}
        />
        <Select
          value={filters.status ?? 'any'}
          onChange={value => patch({ status: value === 'any' ? undefined : value })}
          aria-label="Status"
          className="w-full"
          options={[
            { value: 'any', label: 'Any status' },
            ...(meta?.statuses ?? []).map(status => ({ value: status, label: status })),
          ]}
        />
        <Select
          value={filters.priority ?? 'any'}
          onChange={value => patch({ priority: value === 'any' ? undefined : value })}
          aria-label="Priority"
          className="w-full"
          options={[
            { value: 'any', label: 'Any priority' },
            ...(meta?.priorities ?? []).map(priority => ({ value: priority, label: priority })),
          ]}
        />
        <PersonPicker
          project={project}
          value={filters.assignee ?? 'any'}
          onChange={value => patch({ assignee: value === 'any' ? undefined : value })}
          label="Assignee"
          pinned={[
            { value: 'any', label: 'Anyone' },
            { value: 'unassigned', label: 'Unassigned' },
          ]}
        />
        <Select
          value={filters.reproduction ?? 'any'}
          onChange={value => patch({ reproduction: value === 'any' ? undefined : (value as 'missing') })}
          aria-label="Reproduction"
          className="w-full"
          options={[
            { value: 'any', label: 'Any reproduction' },
            { value: 'missing', label: 'No reproduction' },
            { value: 'present', label: 'Has a session' },
          ]}
        />
      </div>
    </Card>
  )
}

/**
 * Previous/next rather than infinite scroll: this is a queue someone works
 * through, and "where was I" matters more than momentum. Both buttons keep their
 * space when disabled so the row does not reflow at the ends.
 */
function Pager({
  offset,
  limit,
  total,
  busy,
  onPage,
}: {
  offset: number
  limit: number
  total: number
  busy: boolean
  onPage: (offset: number) => void
}) {
  if (total <= limit) return null
  const last = Math.max(0, Math.ceil(total / limit) - 1) * limit
  return (
    <div className="flex items-center justify-between gap-3">
      <p className="text-2xs muted tabular-nums">
        {offset + 1}–{Math.min(offset + limit, total)} of {total}
      </p>
      <div className="flex items-center gap-2">
        <Button disabled={busy || offset === 0} onClick={() => onPage(Math.max(0, offset - limit))}>
          <ChevronLeft className="size-3.5" />
          Previous
        </Button>
        <Button disabled={busy || offset >= last} onClick={() => onPage(offset + limit)}>
          Next
          <ChevronRight className="size-3.5" />
        </Button>
      </div>
    </div>
  )
}

export function Issues() {
  const { user } = useSession()
  const jira = useJira()
  const { projects, project: chosen, choose, isLoading: loadingProjects } = useChosenProject()
  // Only projects with somewhere to file: the rest have no backlog to show.
  const mapped = projects.filter(entry => entry.config.jira.projectKey)
  const project = mapped.find(entry => entry.id === chosen?.id) ?? mapped[0]
  const configured = Boolean(jira.data?.connection.enabled && project)
  const mapping = project?.config.jira

  const [filters, setFilters] = useState<Filters>({ sort: 'updated', direction: 'DESC', limit: 50, offset: 0 })
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<JiraIssue | null>(null)

  const { data: meta } = useJiraMeta(project?.id ?? '', configured)
  const { data, isLoading, isFetching, error } = useJiraIssues({ ...filters, project: project?.id ?? '' }, configured)

  // Any change but the page itself puts you back on page one: staying on page 6
  // of a filter that now has two pages shows an empty list and looks broken.
  // Stable, because the filter bar's debounced search runs off it in an effect.
  const patch = useCallback((next: Partial<Filters>) => setFilters(current => ({ ...current, offset: 0, ...next })), [])

  const issues = data?.issues ?? []
  const backlog = data?.backlog
  const { limit, offset } = filters
  const shown = data?.total ?? 0

  if (jira.isLoading || loadingProjects) return <Spinner />
  if (!configured || !project) {
    const connected = jira.data?.connection.enabled
    return (
      <div className="mx-auto max-w-6xl p-4 sm:p-6">
        <Card>
          <Empty
            icon={<Ticket className="size-5" />}
            title={connected ? 'No project files into Jira yet' : 'Jira is not connected'}
            body={
              jira.error
                ? messageOf(jira.error)
                : user.owner
                  ? 'Set it up, and the backlog appears here, marked with which issues somebody has recorded.'
                  : 'Once whoever runs this Playbug sets it up, the backlog appears here, marked with which issues somebody has recorded.'
            }
            action={
              user.owner ? (
                <Link to={connected ? '/settings/projects' : '/settings/integrations'} className={buttonClass()}>
                  {connected ? 'Open projects' : 'Connect Jira'}
                </Link>
              ) : null
            }
          />
        </Card>
      </div>
    )
  }

  return (
    <div className="mx-auto grid max-w-6xl grid-shrink gap-5 p-4 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <h1 className="text-xl font-semibold">Issues</h1>
          <p className="text-sm muted">
            Live from <span className="font-mono">{mapping?.projectKey}</span>. Edits here are written straight to Jira.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ProjectSelect
            projects={mapped}
            value={project.id}
            onChange={id => {
              choose(id)
              // A status or a person from one Jira project means nothing in another.
              setFilters(({ sort, direction, limit: page }) => ({ sort, direction, limit: page, offset: 0 }))
            }}
            all={false}
            className="w-44"
          />
          <Button variant="primary" onClick={() => setCreating(true)}>
            <Plus className="size-3.5" />
            New issue
          </Button>
        </div>
      </header>

      {/* Counted across the whole backlog, not the page. A page of 50 out of 496
          made this a sample dressed up as an answer. */}
      {backlog && backlog.withoutSession > 0 ? (
        <Card className="flex items-center gap-3 border-warning/30 bg-warning-wash px-4 py-3">
          <TriangleAlert className="size-4 shrink-0 text-warning" />
          <p className="text-xs leading-relaxed">
            <span className="font-medium text-warning">
              {backlog.withoutSession}
              {backlog.capped ? '+' : ''} of {backlog.total}
              {backlog.capped ? '+' : ''} matching issues have no recorded session.
            </span>{' '}
            <span className="muted">
              Those are the ones a developer will ask QA about.
              {filters.reproduction === 'missing' ? '' : ' Filter to “No reproduction” to work through them.'}
            </span>
          </p>
        </Card>
      ) : null}

      <FilterBar key={project.id} project={project.id} filters={filters} meta={meta} onPatch={patch} />

      {isLoading ? (
        <Spinner />
      ) : error ? (
        <Card>
          {/* A missing token is not an unreachable Jira — nothing was sent — and it
              has one fix, so the way to it is right here. */}
          {reasonOf(error) === 'no-token' ? (
            <Empty
              icon={<Ticket className="size-5" />}
              title="There is no Jira token to ask with"
              body={messageOf(error)}
              action={
                user.owner ? (
                  <Link to="/settings/integrations" className={buttonClass()}>
                    Open Jira settings
                  </Link>
                ) : null
              }
            />
          ) : (
            <Empty icon={<Ticket className="size-5" />} title="Could not reach Jira" body={messageOf(error)} />
          )}
        </Card>
      ) : issues.length ? (
        <>
          <div className={cn('grid grid-shrink gap-2 transition-opacity', isFetching && 'opacity-60')}>
            {issues.map((issue, index) => (
              <IssueRow
                key={issue.key}
                project={project.id}
                issue={issue}
                index={index}
                onEdit={() => setEditing(issue)}
              />
            ))}
          </div>
          <Pager
            offset={offset}
            limit={limit}
            total={shown}
            busy={isFetching}
            onPage={next => setFilters(current => ({ ...current, offset: next }))}
          />
          <p className="text-2xs muted">
            <span className="font-mono">{data?.jql}</span>
          </p>
        </>
      ) : (
        <Card>
          <Empty icon={<Ticket className="size-5" />} title="Nothing matches those filters" />
        </Card>
      )}

      <IssueDialog
        open={creating}
        onOpenChange={setCreating}
        meta={meta}
        defaultType={mapping?.issueType}
        project={project.id}
        projectKey={mapping?.projectKey ?? ''}
      />
      <IssueDialog
        open={Boolean(editing)}
        onOpenChange={open => !open && setEditing(null)}
        meta={meta}
        issue={editing ?? undefined}
        project={project.id}
        projectKey={mapping?.projectKey ?? ''}
      />
    </div>
  )
}

function IssueRow({
  project,
  issue,
  index,
  onEdit,
}: {
  project: string
  issue: JiraIssue
  index: number
  onEdit: () => void
}) {
  const { user } = useSession()
  const remove = useDeleteIssue(project)
  const transition = useTransitionIssue(project)
  const comment = useCommentIssue(project)
  const [transitions, setTransitions] = useState<{ id: string; name: string; to: string }[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)
  const [commenting, setCommenting] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [note, setNote] = useState('')

  const loadTransitions = async () => {
    setLoadError(null)
    await fetchTransitions(project, issue.key).then(setTransitions, (error: Error) => setLoadError(error.message))
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: Math.min(index * 0.02, 0.2), ease: [0.22, 1, 0.36, 1] }}
    >
      <Card className="px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-baseline gap-2">
            <a
              href={issue.url}
              target="_blank"
              rel="noreferrer"
              className="shrink-0 font-mono text-xs text-[var(--accent)] hover:underline"
            >
              {issue.key}
            </a>
            {/* Summaries arrive in whatever language the team writes in; dir="auto"
                keeps Persian and Arabic from rendering backwards. No flex-1: a
                stretched box right-aligns an RTL summary, leaving it stranded
                against the status column with a gap after the key. */}
            <p dir="auto" className="min-w-0 truncate text-sm">
              {issue.summary}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {issue.priority ? (
              <span className={cn('text-2xs font-medium', priorityTone[issue.priority] ?? 'subtle')}>
                {issue.priority}
              </span>
            ) : null}
            {/* The status pill is the column every row is read down; a ragged left
                edge made the list look misaligned. */}
            <Badge className={cn(categoryTone[issue.category] ?? categoryTone.new, badgeColumn)}>{issue.status}</Badge>

            <DropdownMenu
              onOpen={() => void loadTransitions()}
              trigger={
                <Button size="icon" variant="ghost" aria-label={`Actions for ${issue.key}`}>
                  <MoreHorizontal className="size-4" />
                </Button>
              }
              items={[
                { label: 'Edit issue', icon: <Pencil className="size-3.5" />, onSelect: onEdit },
                {
                  label: 'Add a comment',
                  icon: <MessageSquarePlus className="size-3.5" />,
                  onSelect: () => setCommenting(true),
                },
                ...(loadError
                  ? [{ label: `Could not list statuses: ${loadError}`, disabled: true, onSelect: () => {} }]
                  : []),
                ...transitions.map(t => ({
                  label: `Move to ${t.to}`,
                  icon: <Workflow className="size-3.5" />,
                  disabled: t.to === issue.status,
                  onSelect: () =>
                    transition.mutate({ key: issue.key, id: t.id }, { onSuccess: () => setTransitions([]) }),
                })),
                'separator' as const,
                {
                  label: 'Open in Jira',
                  icon: <ExternalLink className="size-3.5" />,
                  onSelect: () => window.open(issue.url, '_blank'),
                },
                ...(user.owner
                  ? [
                      {
                        label: 'Delete in Jira',
                        icon: <Trash2 className="size-3.5" />,
                        destructive: true,
                        onSelect: () => setDeleting(true),
                      },
                    ]
                  : []),
              ]}
            />

            {/* Not `confirm()`: this deletes an issue in Jira, for everyone, and
                the browser's dialog says "a page at playbug says" in the corner of
                the screen with an OK button that could mean anything. */}
            <Confirm
              open={deleting}
              onOpenChange={setDeleting}
              title={`Delete ${issue.key}?`}
              body={
                <>
                  This deletes the issue in Jira for everyone, along with its comments and attachments. Any session
                  linked to it is unlinked here. It cannot be undone.
                </>
              }
              action={`Delete ${issue.key}`}
              pending={remove.isPending}
              onConfirm={() => {
                remove.mutate(issue.key)
                setDeleting(false)
              }}
            />
          </div>
        </div>

        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs muted">
          {issue.type ? <span>{issue.type}</span> : null}
          {issue.assignee ? <span>{issue.assignee}</span> : <span className="subtle">unassigned</span>}
          {issue.updated ? <span>updated {relativeTime(Date.parse(issue.updated))}</span> : null}
          {issue.labels.slice(0, 3).map(label => (
            <span key={label} className="font-mono subtle">
              {label}
            </span>
          ))}
          <span className="flex-1" />
          {issue.sessions.length ? (
            <span className="flex flex-wrap items-center gap-1.5">
              {issue.sessions.map(session => (
                <Link
                  key={session.id}
                  to={`/c/${session.id}`}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--accent)]/30 bg-[var(--accent)]/10 px-2 py-0.5 text-[var(--accent)] transition-colors hover:bg-[var(--accent)]/20"
                >
                  <Link2 className="size-3" />
                  {session.title.slice(0, 28)}
                  {session.title.length > 28 ? '…' : ''}
                </Link>
              ))}
            </span>
          ) : (
            <span className="subtle">no reproduction</span>
          )}
        </div>

        <Problem error={remove.error ?? transition.error} className="mt-2" />

        <Dialog
          open={commenting}
          onOpenChange={setCommenting}
          title={`Comment on ${issue.key}`}
          description="Posted to Jira as you."
          footer={
            <>
              <Button onClick={() => setCommenting(false)}>Cancel</Button>
              <Button
                variant="primary"
                loading={comment.isPending}
                disabled={!note.trim()}
                onClick={() =>
                  comment.mutate(
                    { key: issue.key, body: note.trim() },
                    {
                      onSuccess: () => {
                        setNote('')
                        setCommenting(false)
                      },
                    },
                  )
                }
              >
                Post comment
              </Button>
            </>
          }
        >
          <Textarea
            value={note}
            onChange={event => setNote(event.target.value)}
            placeholder="What should the assignee know?"
            dir="auto"
          />
          <Problem error={comment.error} className="mt-2" />
        </Dialog>
      </Card>
    </motion.div>
  )
}

/**
 * Sprint and epic link. Their own component because they are the pair that reads
 * differently when editing — neither can be *cleared* here, only set, since the
 * dialog never loads the issue's current sprint or epic to clear back to.
 */
function AgileFields({
  meta,
  form,
  editing,
  onChange,
}: {
  meta?: JiraMeta
  form: IssueInput
  editing: boolean
  onChange: (form: IssueInput) => void
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field
        label="Sprint"
        hint={
          meta?.errors?.sprints
            ? `Jira refused the sprint list: ${meta.errors.sprints}`
            : editing
              ? 'Picking one moves the issue into it. Leaving it alone changes nothing.'
              : meta?.sprints?.length
                ? 'Open sprints, active ones first.'
                : 'No open sprints — this project has no scrum board.'
        }
      >
        <Select
          value={form.sprintId ? String(form.sprintId) : 'none'}
          onChange={value => onChange({ ...form, sprintId: value === 'none' ? undefined : Number(value) })}
          className="w-full"
          options={[
            { value: 'none', label: 'No sprint' },
            ...(meta?.sprints ?? []).map(sprint => ({
              value: String(sprint.id),
              label: sprint.state === 'active' ? `${sprint.name} — active` : sprint.name,
              hint: sprint.board || undefined,
            })),
          ]}
        />
      </Field>

      <Field
        label="Epic link"
        hint={
          meta?.errors?.epics
            ? `Jira refused the epic list: ${meta.errors.epics}`
            : editing
              ? 'Picking one moves the issue under it. Leaving it alone changes nothing.'
              : meta?.epics?.length
                ? 'Open epics in this project.'
                : 'No open epics in this project.'
        }
      >
        <Select
          value={form.epicKey ?? 'none'}
          onChange={value => onChange({ ...form, epicKey: value === 'none' ? undefined : value })}
          className="w-full"
          options={[
            { value: 'none', label: 'No epic' },
            ...(meta?.epics ?? []).map(epic => ({ value: epic.key, label: epic.summary, hint: epic.key })),
          ]}
        />
      </Field>
    </div>
  )
}

function IssueDialog({
  open,
  onOpenChange,
  meta,
  issue,
  defaultType,
  project,
  projectKey,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  meta?: JiraMeta
  issue?: JiraIssue
  defaultType?: string
  project: string
  projectKey: string
}) {
  const create = useCreateIssue(project)
  const update = useUpdateIssue(project)
  const editing = Boolean(issue)

  const [form, setForm] = useState<IssueInput>({ summary: '', issueType: defaultType })
  const [seeded, setSeeded] = useState<string | null>(null)

  // Seed once per issue rather than in an effect, so reopening the dialog on a
  // different row does not clobber what is being typed.
  if (open && issue && seeded !== issue.key) {
    setSeeded(issue.key)
    setForm({
      summary: issue.summary,
      issueType: issue.type,
      priority: issue.priority,
      labels: issue.labels,
      assignee: issue.assignee,
    })
  }
  if (open && !issue && seeded !== 'new') {
    setSeeded('new')
    setForm({ summary: '', issueType: defaultType })
  }
  if (!open && seeded !== null) setSeeded(null)

  const pending = create.isPending || update.isPending
  const error = create.error ?? update.error

  // Its failure is drawn under the form, with everything typed still in it.
  const done = { onSuccess: () => onOpenChange(false) }
  const submit = () => {
    if (!issue) return create.mutate(form, done)
    const { summary, priority, labels, assignee, epicKey, sprintId } = form
    update.mutate({ key: issue.key, patch: { summary, priority, labels, assignee, epicKey, sprintId } }, done)
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      wide
      title={editing ? `Edit ${issue?.key}` : `New issue in ${projectKey}`}
      description={editing ? 'Changes are written to Jira immediately.' : 'Created directly in Jira.'}
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" loading={pending} disabled={!form.summary.trim()} onClick={submit}>
            {editing ? 'Save changes' : 'Create issue'}
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        <Field label="Summary">
          <Input
            dir="auto"
            value={form.summary}
            onChange={event => setForm({ ...form, summary: event.target.value })}
            placeholder="What is wrong, in one line"
          />
        </Field>

        {editing ? null : (
          <Field label="Description">
            <Textarea
              dir="auto"
              value={form.description ?? ''}
              onChange={event => setForm({ ...form, description: event.target.value })}
              placeholder="Steps, expected, actual. Jira wiki markup works."
              className="min-h-28"
            />
          </Field>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          {editing ? null : (
            <Field label="Type">
              <Select
                value={form.issueType ?? defaultType ?? ''}
                onChange={value => setForm({ ...form, issueType: value })}
                className="w-full"
                options={(meta?.issueTypes ?? []).map(type => ({ value: type, label: type }))}
              />
            </Field>
          )}
          <Field label="Priority">
            <Select
              value={form.priority ?? 'none'}
              onChange={value => setForm({ ...form, priority: value === 'none' ? undefined : value })}
              className="w-full"
              options={[
                { value: 'none', label: 'Leave unset' },
                ...(meta?.priorities ?? []).map(priority => ({ value: priority, label: priority })),
              ]}
            />
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Assignee">
            <PersonPicker
              project={project}
              value={form.assignee || 'none'}
              onChange={value => setForm({ ...form, assignee: value === 'none' ? '' : value })}
              label="Assignee"
              pinned={[{ value: 'none', label: 'Unassigned' }]}
            />
          </Field>
          <Field
            label="Labels"
            hint={
              meta?.labels?.length
                ? `${meta.labels.length} already in this project. Typing a new one offers to add it.`
                : 'Typing one offers to add it. Spaces become dashes, as Jira requires.'
            }
          >
            <Picker
              label="Labels"
              placeholder="None"
              options={(meta?.labels ?? []).map(name => ({ value: name, label: name }))}
              value={form.labels ?? []}
              onChange={labels => setForm({ ...form, labels })}
              onCreate={name => setForm({ ...form, labels: [...(form.labels ?? []), name] })}
              empty="No labels in this project yet"
            />
          </Field>
        </div>

        <AgileFields meta={meta} form={form} editing={editing} onChange={setForm} />

        <Problem error={error} />
      </div>
    </Dialog>
  )
}
