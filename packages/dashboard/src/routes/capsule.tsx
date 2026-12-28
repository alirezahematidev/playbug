import {
  type AnswerChange,
  type CapsuleDetail,
  describeEnvironment,
  environmentLabels,
  findCauses,
  isAsset,
  isReplayable,
  statusLabels,
  streamConnections,
  type Surprise,
  VERIFY_TAG,
} from '@playbug/core'
import {
  ArrowLeft,
  Check,
  ClipboardCopy,
  Download,
  LayoutList,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRight,
  Play,
  ScanSearch,
  ShieldCheck,
  Trash2,
  UserRound,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { Notice, Problem } from '../components/notice'
import { useSession } from '../components/session'
import { Split } from '../components/split'
import { Button, DropdownMenu, Empty, Spinner, Tabs, Tooltip } from '../components/ui'
import { Confirm } from '../components/ui/confirm'
import { Dialog } from '../components/ui/dialog'
import {
  ApiError,
  download,
  type FailureHistory,
  messageOf,
  type Runs,
  useCapsule,
  useComments,
  useDeleteCapsule,
  useFailureHistory,
  usePatchCapsule,
  useProjects,
  useRuns,
  useSurprises,
} from '../lib/api'
import { copyText } from '../lib/clipboard'
import { type Command, useCommands } from '../lib/commands'
import { relativeTime } from '../lib/format'
import { summaryToPaste } from '../lib/paste'
import { describeSteps } from '../lib/timeline'
import { ConsolePanel } from '../panels/console-panel'
import { DetailsPanel } from '../panels/details-panel'
import { DiscussionPanel } from '../panels/discussion-panel'
import { JiraPanel } from '../panels/jira-panel'
import { NetworkPanel } from '../panels/network-panel'
import { ShotsPanel } from '../panels/shots-panel'
import { StepsPanel } from '../panels/steps-panel'
import { StreamsPanel } from '../panels/streams-panel'
import { Answer } from '../session/ask-screen'
import { Clues } from '../session/clues'
import { type Ask, type OpenSession, SessionContext, type TabId, tabIds, type Target } from '../session/context'
import { Following } from '../session/following'
import { cluesIn, firstTrouble, momentsOf } from '../session/moments'
import { lengthOf, Playback, PlaybackContext } from '../session/playback'
import { Reproduce } from '../session/reproduce'
import { Stage } from '../session/stage'
import { Facts, StatusActions } from '../session/status'
import { Transport } from '../session/transport'

export function CapsuleView() {
  const { id = '' } = useParams()
  const { data: capsule, isLoading, error, refetch } = useCapsule(id)
  // Asked beside the session and far smaller, so what it adds is there when the page is.
  const history = useFailureHistory(id)
  const surprises = useSurprises(id)
  const runs = useRuns(id)
  if (isLoading || (capsule && [history, surprises, runs].some(query => query.isLoading)))
    return <Spinner className="min-h-dvh" />
  if (!capsule) {
    // Deleted and unreachable are different news, and only one of them is worth a retry.
    const gone = error instanceof ApiError && error.status === 404
    return (
      <Empty
        icon={<LayoutList className="size-5" />}
        title={gone ? 'Session not found' : 'This session did not load'}
        body={gone ? 'It was deleted, or it is older than this workspace keeps sessions.' : <Problem error={error} />}
        action={
          gone ? (
            <Link to="/" className="text-xs text-accent underline underline-offset-2">
              Back to the inbox
            </Link>
          ) : (
            <Button onClick={() => void refetch()}>Try again</Button>
          )
        }
      />
    )
  }
  // Keyed: another session is another recording, with nothing kept from this one.
  return (
    <SessionPage
      key={capsule.id}
      capsule={capsule}
      history={history.data ?? null}
      surprises={surprises.data ?? NONE}
      walk={runs.data?.walks[0]}
    />
  )
}

/** One list, or the clues would be worked out again on every render. */
const NONE: never[] = []

/** Where links from before this page had one screen for everything still lead. */
const moved: Record<string, TabId> = { overview: 'details', replay: 'network', handoff: 'network' }

/** The tab with something in it: most sessions have requests, and some are one screenshot. */
const firstTab = (capsule: CapsuleDetail): TabId =>
  capsule.exchanges.length ? 'network' : capsule.shots.length ? 'shots' : capsule.logs.length ? 'console' : 'details'

const VIDEO_KEY = 'playbug.session.video'

function SessionPage({
  capsule,
  history,
  surprises,
  walk,
}: {
  capsule: CapsuleDetail
  history: FailureHistory | null
  surprises: Surprise[]
  walk: Runs['walks'][number] | undefined
}) {
  const { user } = useSession()
  const patch = usePatchCapsule(capsule.id)
  const comments = useComments(capsule.id)
  // In the address, so a link can open a session on the field that broke it, and a reload
  // keeps what somebody was reading.
  const [params, setParams] = useSearchParams()
  const asked = params.get('tab') ?? ''
  const tab: TabId = (tabIds as readonly string[]).includes(asked)
    ? (asked as TabId)
    : (moved[asked] ?? firstTab(capsule))
  const query = params.get('q') ?? (params.get('status') === 'failed' ? 'is:failed' : '')
  const [reproducing, setReproducing] = useState(asked === 'handoff' || params.has('reproduce'))
  const [edits, setEdits] = useState<ReadonlyMap<string, AnswerChange>>(new Map())
  const [video, setVideo] = useState(() => {
    try {
      return localStorage.getItem(VIDEO_KEY) !== 'hidden'
    } catch {
      return true
    }
  })

  const [ask, setAsk] = useState<Ask>({ asking: false, picked: null, finding: null })
  const [playback] = useState(() => new Playback(lengthOf(capsule)))
  const causes = useMemo(() => findCauses(capsule), [capsule])
  const clues = useMemo(() => cluesIn(capsule, history, surprises, walk), [capsule, history, surprises, walk])
  const moments = useMemo(() => momentsOf(capsule), [capsule])
  const steps = useMemo(() => describeSteps(capsule.actions), [capsule.actions])
  const trouble = useMemo(() => firstTrouble(clues), [clues])

  /** What a tab is looking at goes when the tab does. */
  const open = useCallback(
    (next: TabId, target: Target = {}) => {
      const search = new URLSearchParams({ tab: next })
      if (target.req) search.set('req', target.req)
      if (target.path) search.set('path', target.path)
      if (target.log !== undefined) search.set('log', String(target.log))
      if (target.q) search.set('q', target.q)
      setParams(search)
    },
    [setParams],
  )
  const change = useCallback(
    (values: Record<string, string | null>) =>
      setParams(
        current => {
          const search = new URLSearchParams(current)
          for (const [name, value] of Object.entries(values)) {
            if (value) search.set(name, value)
            else search.delete(name)
          }
          return search
        },
        // Walking down a list with the arrows is not forty pages to go back through.
        { replace: true },
      ),
    [setParams],
  )
  const showVideo = useCallback((show: boolean) => {
    setVideo(show)
    try {
      localStorage.setItem(VIDEO_KEY, show ? 'shown' : 'hidden')
    } catch (error) {
      console.warn('[playbug] this browser will not remember the layout:', error)
    }
  }, [])
  /** Clicking on a page that is running asks about something that has moved. */
  const changeAsk = useCallback(
    (next: Partial<Ask>) => {
      if ((next.asking || next.finding) && playback.get().playing) playback.toggle()
      setAsk(current => ({ ...current, ...next }))
    },
    [playback],
  )
  const session = useMemo<OpenSession>(
    () => ({
      capsule,
      causes,
      open,
      edits,
      edit: (id, answer) =>
        setEdits(current => {
          const next = new Map(current)
          if (answer) next.set(id, answer)
          else next.delete(id)
          return next
        }),
      discardEdits: () => setEdits(new Map()),
      reproduce: () => setReproducing(true),
      ask,
      setAsk: changeAsk,
      findOnPage:
        capsule.domEvents.length > 1
          ? value => {
              showVideo(true)
              changeAsk({ finding: { value }, asking: false })
            }
          : undefined,
    }),
    [capsule, causes, open, edits, ask, changeAsk, showVideo],
  )
  const select = useCallback((id: string | null) => change({ tab: 'network', req: id, path: null }), [change])

  const { asking, finding } = ask
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement
      // The button that starts it keeps the focus, so these two work from a button as well.
      if (!target.closest('input, textarea, [contenteditable], [role=dialog], [role=menu]')) {
        if (event.code === 'Escape' && (asking || finding)) return changeAsk({ asking: false, finding: null })
        if (event.code === 'KeyI' && capsule.domEvents.length > 1) {
          showVideo(true)
          return changeAsk({ asking: !asking })
        }
      }
      if (target.closest('input, textarea, select, button, a, [contenteditable], [role=dialog], [role=menu]')) return
      if (event.code === 'Space') playback.toggle()
      else if (event.code === 'ArrowLeft') playback.seek(playback.get().now - 5000)
      else if (event.code === 'ArrowRight') playback.seek(playback.get().now + 5000)
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [playback, capsule, asking, finding, changeAsk, showVideo])

  const commands = useMemo<Command[]>(
    () => [
      {
        id: 'reproduce',
        label: 'Reproduce locally',
        words: 'replay dev server test agent',
        icon: <Play className="size-4" />,
        run: () => setReproducing(true),
      },
      ...(capsule.domEvents.length > 1
        ? [
            {
              id: 'inspect',
              label: 'Inspect the page',
              words: 'where come from field element trace origin',
              icon: <ScanSearch className="size-4" />,
              run: () => {
                showVideo(true)
                changeAsk({ asking: true })
              },
            },
          ]
        : []),
      ...(['network', 'console', 'steps', 'discussion', 'jira', 'details'] as const).map(id => ({
        id: `tab-${id}`,
        label: `Show ${id === 'jira' ? 'Jira' : id}`,
        words: 'tab open',
        icon: <PanelRight className="size-4" />,
        run: () => open(id),
      })),
      {
        id: 'take',
        label: 'Assign to me',
        words: 'mine own take',
        icon: <UserRound className="size-4" />,
        run: () => patch.mutate({ assigneeId: user.id }),
      },
      // The ones that need no sentence with them.
      ...(['triaged', 'in_progress', 'fixed', 'verified'] as const)
        .filter(status => status !== capsule.status)
        .map(status => ({
          id: `status-${status}`,
          label: `Mark as ${statusLabels[status].toLowerCase()}`,
          words: 'status move',
          icon: <Check className="size-4" />,
          run: () => patch.mutate({ status }),
        })),
    ],
    // oxlint-disable-next-line react/exhaustive-deps -- what they call is made again on every render and does the same.
    [capsule.id, capsule.status],
  )
  useCommands('This session', commands)

  const tabs = [
    // Files are the page's own business. What is counted is what the list opens on.
    {
      id: 'network' as const,
      label: 'Network',
      count: capsule.exchanges.filter(exchange => !isAsset(exchange)).length,
    },
    { id: 'console' as const, label: 'Console', count: capsule.logs.length },
    { id: 'steps' as const, label: 'Steps', count: capsule.actions.length },
    ...(capsule.frames.length
      ? [{ id: 'streams' as const, label: 'Streams', count: streamConnections(capsule.frames).length }]
      : []),
    ...(capsule.shots.length ? [{ id: 'shots' as const, label: 'Screens', count: capsule.shots.length }] : []),
    { id: 'discussion' as const, label: 'Discussion', count: comments.data?.length || undefined },
    { id: 'jira' as const, label: 'Jira' },
    { id: 'details' as const, label: 'Details' },
  ]

  return (
    <SessionContext value={session}>
      <PlaybackContext value={playback}>
        <div className="flex min-h-0 flex-col lg:h-dvh">
          <header className="flex flex-wrap items-center gap-x-3 gap-y-3 border-b border-line px-4 py-3 sm:px-5">
            <Link
              to="/"
              aria-label="Back to the inbox"
              className="grid size-8 shrink-0 place-items-center rounded-[var(--radius-control)] transition-colors hover:bg-hover"
            >
              <ArrowLeft className="size-4" />
            </Link>
            <div className="grid min-w-52 flex-1 gap-1">
              <h1 dir="auto" className="line-clamp-2 text-lg font-semibold break-words sm:text-xl">
                {capsule.title}
              </h1>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                <Facts capsule={capsule} patch={patch} />
                <Meta capsule={capsule} />
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <StatusActions capsule={capsule} patch={patch} />
              <Button variant="primary" onClick={() => setReproducing(true)}>
                <Play className="size-3.5" />
                Reproduce locally
              </Button>
              <Actions capsule={capsule} patch={patch} />
            </div>
            <Problem error={patch.error} className="w-full" />
            {patch.data?.jiraNotice ? (
              <Notice tone="warning" className="w-full">
                {patch.data.jiraNotice}
              </Notice>
            ) : null}
          </header>

          <Clues clues={clues} />
          <Transport moments={moments} start={trouble} />

          <Split
            name="session"
            left={
              video ? (
                <div className="flex min-h-0 flex-1 flex-col gap-3 p-3 sm:px-5">
                  <Stage capsule={capsule} className="max-h-[46dvh] lg:max-h-[72%] lg:shrink-0" />
                  {ask.picked ? <Answer className="max-h-72 lg:max-h-none" /> : <Following steps={steps} />}
                </div>
              ) : null
            }
            right={
              <>
                <div className="sticky top-0 z-20 flex items-stretch border-b border-line bg-canvas lg:static">
                  <Tooltip label={video ? 'Hide the video' : 'Show the video'}>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="my-auto ml-2 hidden size-7 lg:inline-flex"
                      aria-label={video ? 'Hide the video' : 'Show the video'}
                      onClick={() => showVideo(!video)}
                    >
                      {video ? <PanelLeftClose className="size-4" /> : <PanelLeftOpen className="size-4" />}
                    </Button>
                  </Tooltip>
                  <Tabs tabs={tabs} value={tab} onChange={next => open(next)} className="min-w-0 flex-1 border-b-0" />
                </div>
                {tab === 'network' ? (
                  <NetworkPanel
                    selected={params.get('req') ?? undefined}
                    reveal={params.get('path') ?? undefined}
                    query={query}
                    against={params.get('with') ?? undefined}
                    onSelect={select}
                    onQuery={next => change({ q: next, status: null })}
                    onAgainst={next => change({ with: next, req: null })}
                  />
                ) : tab === 'discussion' ? (
                  <DiscussionPanel capsule={capsule} />
                ) : tab === 'details' ? (
                  <DetailsPanel />
                ) : (
                  <div className="min-h-0 flex-1 overflow-y-auto">
                    {tab === 'console' ? (
                      <ConsolePanel focus={params.has('log') ? Number(params.get('log')) : undefined} />
                    ) : tab === 'steps' ? (
                      <StepsPanel actions={capsule.actions} exchanges={capsule.exchanges} logs={capsule.logs} />
                    ) : tab === 'streams' ? (
                      <StreamsPanel frames={capsule.frames} />
                    ) : tab === 'shots' ? (
                      <ShotsPanel shots={capsule.shots} />
                    ) : (
                      <JiraPanel capsule={capsule} />
                    )}
                  </div>
                )}
              </>
            }
          />
        </div>
        <Reproduce open={reproducing} onOpenChange={setReproducing} />
      </PlaybackContext>
    </SessionContext>
  )
}

/** Who, where and when, in one line. */
function Meta({ capsule }: { capsule: CapsuleDetail }) {
  const { data: projects } = useProjects()
  const project = projects?.find(entry => entry.id === capsule.projectId)
  const facts = describeEnvironment(capsule.environment, capsule.deployment)
  const parts = [
    capsule.reporter || 'Somebody',
    project && capsule.deployment ? `${project.name} ${environmentLabels[capsule.deployment].toLowerCase()}` : null,
    capsule.environment.build,
    facts.browser,
    relativeTime(capsule.createdAt),
  ].filter(Boolean)
  return (
    <>
      <span className="muted" dir="auto">
        {parts.join(' · ')}
      </span>
      {capsule.jira ? (
        <a
          href={capsule.jira.url}
          target="_blank"
          rel="noreferrer"
          className="font-mono text-accent hover:underline"
          data-tip={capsule.jira.status}
        >
          {capsule.jira.key}
        </a>
      ) : null}
    </>
  )
}

function Actions({ capsule, patch }: { capsule: CapsuleDetail; patch: ReturnType<typeof usePatchCapsule> }) {
  const navigate = useNavigate()
  const { user } = useSession()
  const remove = useDeleteCapsule()
  const [deleting, setDeleting] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const verifying = capsule.tags.includes(VERIFY_TAG)
  // The server's own rule, so nobody is offered a delete it would refuse.
  const deletable = user.owner || capsule.reporterId === user.id

  // Fetched and not navigated to, so a failure can say so somewhere.
  const save = (what: 'export' | 'har') => {
    const name = what === 'har' ? `playbug-${capsule.id}.har` : `playbug-${capsule.id}.json`
    void download(`/capsules/${capsule.id}/${what}`, name).catch((error: unknown) =>
      setFailed(`The download did not start. ${messageOf(error)}`),
    )
  }
  const copy = () => {
    void copyText(summaryToPaste(capsule)).catch((error: unknown) =>
      setFailed(`Nothing was copied. ${messageOf(error)}`),
    )
  }
  return (
    <>
      <DropdownMenu
        trigger={
          <Button size="icon" className="size-9" aria-label="More actions">
            <MoreHorizontal className="size-4" />
          </Button>
        }
        items={[
          {
            label: 'Copy a summary',
            hint: 'For a pull request or a chat',
            icon: <ClipboardCopy className="size-3.5" />,
            onSelect: copy,
          },
          ...(isReplayable(capsule)
            ? [
                {
                  label: 'Download HAR',
                  hint: 'Every request, for a browser’s network tab',
                  icon: <Download className="size-3.5" />,
                  onSelect: () => save('har'),
                },
              ]
            : []),
          {
            label: 'Download JSON',
            hint: 'The report without the bodies',
            icon: <Download className="size-3.5" />,
            onSelect: () => save('export'),
          },
          {
            label: verifying ? 'Remove from regression runs' : 'Include in regression runs',
            hint: '`pnpm verify:sessions` replays these against your dev server and says which errors still happen.',
            icon: <ShieldCheck className="size-3.5" />,
            onSelect: () =>
              patch.mutate({
                tags: verifying ? capsule.tags.filter(tag => tag !== VERIFY_TAG) : [...capsule.tags, VERIFY_TAG],
              }),
          },
          ...(deletable
            ? [
                'separator' as const,
                {
                  label: 'Delete session',
                  icon: <Trash2 className="size-3.5" />,
                  destructive: true,
                  onSelect: () => setDeleting(true),
                },
              ]
            : []),
        ]}
      />

      <Dialog
        open={Boolean(failed)}
        onOpenChange={() => setFailed(null)}
        title="That did not work"
        footer={<Button onClick={() => setFailed(null)}>Close</Button>}
      >
        {failed}
      </Dialog>

      {/* This may be the only recording of a bug nobody can reproduce, so it asks. */}
      <Confirm
        open={deleting}
        onOpenChange={setDeleting}
        title="Delete this session?"
        body={
          <>
            The recording, the requests, the screenshots and the discussion go with it. If nobody can reproduce the bug
            again, this is the only copy.
            {capsule.jira ? (
              <>
                {' '}
                <span className="font-mono">{capsule.jira.key}</span> stays in Jira, but its link will lead to nothing.
              </>
            ) : null}
            <Problem error={remove.error} className="mt-2" />
          </>
        }
        action="Delete the session"
        pending={remove.isPending}
        onConfirm={() => remove.mutate(capsule.id, { onSuccess: () => void navigate('/') })}
      />
    </>
  )
}
