import type {
  AnswerChange,
  CapsuleDetail,
  Deployment,
  JiraConnection,
  JiraMapping,
  Prefs,
  ProjectInput,
  Settings,
  SetupStep,
  Severity,
  Site,
  Status,
} from '@playbug/core'
import type { Api } from '@playbug/server'
import { QueryCache, QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { hc } from 'hono/client'
import { mounted, openedAt } from './mount'
import { nameHeader, saveMyName } from './name'

/**
 * A refusal from the API, with the machine-readable half kept.
 *
 * `reason` is what lets a screen do something about the error rather than print it:
 * `no-token` becomes a link to the setting that fixes it. Still an `Error`, so a caller
 * that only wants `.message` is unaffected.
 */
export class ApiError extends Error {
  constructor(
    message: string,
    /** 0 when nothing answered at all. */
    readonly status: number,
    readonly reason?: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

export const reasonOf = (error: unknown): string | undefined => (error instanceof ApiError ? error.reason : undefined)
export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * An error Playbug did not write: a proxy in front of it answered instead, with an HTML
 * page this cannot show. Playbug's own errors are always JSON with an `error`, so a 502
 * that carries one (Jira failing) is not this.
 */
const GATEWAY_STATUS: Record<number, string> = {
  502: 'Something in front of Playbug could not reach it (502). Is Playbug still running?',
  503: 'Something in front of Playbug could not reach it (503). Is Playbug still running?',
  504: 'Something in front of Playbug stopped waiting for an answer (504).',
}

/** `fetch`, except that anything but a success throws an `ApiError` somebody can read. */
const asking: typeof fetch = async (input, init) => {
  const headers = new Headers(init?.headers)
  for (const [key, value] of Object.entries(nameHeader())) headers.set(key, value)
  const response = await fetch(input, { ...init, headers }).catch((error: unknown) => {
    // An abort is the caller's own, and goes back to it as it was.
    if (!(error instanceof TypeError)) throw error
    throw new ApiError(
      'Playbug could not be reached. Is it still running? Start it with playbug in a terminal.',
      0,
      'gateway',
    )
  })
  if (response.ok) return response
  // A proxy's error page is HTML, and has nothing to say that the status does not.
  const detail = (await response.json().catch(() => null)) as { error?: string; reason?: string } | null
  const gateway = GATEWAY_STATUS[response.status]
  if (!detail?.error && gateway) throw new ApiError(gateway, response.status, 'gateway')
  throw new ApiError(detail?.error ?? `Request failed (${response.status})`, response.status, detail?.reason)
}

const api = hc<Api>(mounted('/api'), { fetch: asking })

const read = async <R extends { json(): Promise<unknown> }>(
  answer: Promise<R>,
): Promise<Awaited<ReturnType<R['json']>>> => (await answer).json() as Promise<Awaited<ReturnType<R['json']>>>

/** What a call answers with, for the components that are handed it. */
type Answer<T extends (...args: never[]) => Promise<unknown>> = Awaited<ReturnType<T>>

/**
 * One client for the page. A query that hears the server does not know this person, such as
 * after its folder was replaced, asks who they are again rather than leaving one panel with an
 * error in it.
 */
export const createClient = (): QueryClient => {
  const unknown = (error: unknown, key?: unknown) => {
    if (reasonOf(error) === 'name' && key !== 'me') void client.invalidateQueries({ queryKey: ['me'] })
  }
  const client: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError: (error, query) => unknown(error, query.queryKey[0]) }),
    defaultOptions: {
      queries: {
        staleTime: 5_000,
        refetchOnWindowFocus: true,
        // Asking again only helps when nothing answered. A refusal is the answer.
        retry: (failures, error) => failures < 1 && (!(error instanceof ApiError) || error.reason === 'gateway'),
      },
      mutations: { onError: error => unknown(error) },
    },
  })
  return client
}

/** A change, and the lists that are out of date once it lands. */
function useChange<Input, Output>(work: (input: Input) => Promise<Output>, stale: (input: Input) => unknown[][]) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: work,
    onSuccess: (_output, input) =>
      Promise.all(stale(input).map(queryKey => client.invalidateQueries({ queryKey }))).then(() => {}),
  })
}

/**
 * Saves a file from the API. Fetched rather than navigated to, so a failure is something
 * this page can say: an `<a download>` that the server answers with an error saves the
 * error body under a .json name and reports nothing.
 */
export async function download(path: string, filename: string): Promise<void> {
  const response = await asking(mounted(`/api${path}`))
  const url = URL.createObjectURL(await response.blob())
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  // Not revoked immediately: it can land before the browser has read the blob, and the
  // download then fails with nothing to show for it.
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

// ── who is here ───────────────────────────────────────────────────────────────

const fetchMe = () =>
  read(api.me.$get()).then(me => {
    openedAt(me.publicUrl)
    return me
  })
export type Me = Answer<typeof fetchMe>
export const useMe = () => useQuery({ queryKey: ['me'], queryFn: fetchMe, staleTime: 60_000 })

/** Says who this is, the first time. Every answer so far was for nobody, so the lot is asked again. */
export function useJoin() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (name: string) => {
      saveMyName(name)
      // The server makes the person the first time they do something, and this is that.
      return read(api.me.$patch({ json: {} }))
    },
    onSuccess: () => client.invalidateQueries(),
  })
}

export const useUpdateMe = () =>
  useChange(
    async (patch: { name?: string; jiraUsername?: string | null; prefs?: Prefs }) => {
      const answer = await read(api.me.$patch({ json: patch }))
      // Before anything else is asked, or the next request would come from the old name.
      if (!answer.user.owner) saveMyName(answer.user.name)
      return answer
    },
    () => [['me'], ['users']],
  )

// ── people ────────────────────────────────────────────────────────────────────

const fetchUsers = () => read(api.users.$get()).then(answer => answer.users)
export type Person = Answer<typeof fetchUsers>[number]
export const useUsers = () => useQuery({ queryKey: ['users'], queryFn: fetchUsers, staleTime: 60_000 })

// ── the workspace ─────────────────────────────────────────────────────────────

export const useSettings = () => useQuery({ queryKey: ['settings'], queryFn: () => read(api.settings.$get()) })
export const useSaveSettings = () =>
  useChange(
    (settings: Settings) => read(api.settings.$put({ json: settings })),
    // Shortening retention deletes sessions there and then.
    () => [['settings'], ['me'], ['capsules'], ['stats']],
  )

const fetchSetup = () => read(api.setup.$get())
export type Setup = Answer<typeof fetchSetup>
export const useSetup = (enabled = true, every: number | false = false) =>
  useQuery({ queryKey: ['setup'], queryFn: fetchSetup, enabled, refetchInterval: every })
export const useSaveSetup = () =>
  useChange(
    (state: { done: SetupStep[]; dismissed: boolean }) => read(api.setup.$put({ json: state })),
    () => [['setup']],
  )
export const useCheckUrl = () => useMutation({ mutationFn: () => read(api.setup['check-url'].$post()) })

const fetchProjects = () => read(api.projects.$get()).then(answer => answer.projects)
export type Project = Answer<typeof fetchProjects>[number]
export const useProjects = () => useQuery({ queryKey: ['projects'], queryFn: fetchProjects, staleTime: 60_000 })

/** Everything a project appears in: its sessions carry its name, and setup counts it. */
const aroundProjects = () => [['projects'], ['setup'], ['capsules'], ['stats'], ['access-requests'], ['place']]
export const useSaveProject = () =>
  useChange(
    async ({ id, input }: { id?: string; input: ProjectInput }) =>
      id
        ? (await read(api.projects[':id'].$put({ param: { id }, json: input }))).project
        : (await read(api.projects.$post({ json: input }))).project,
    aroundProjects,
  )
export const useDeleteProject = () =>
  useChange((id: string) => read(api.projects[':id'].$delete({ param: { id } })), aroundProjects)
export const useAddSite = () =>
  useChange(
    ({ id, site }: { id: string; site: Site }) => read(api.projects[':id'].sites.$post({ param: { id }, json: site })),
    aroundProjects,
  )

export const useUploadKey = (id: string, enabled = true) =>
  useQuery({
    queryKey: ['upload-key', id],
    queryFn: () => read(api.projects[':id']['ingest-key'].$get({ param: { id } })).then(answer => answer.key),
    enabled: enabled && Boolean(id),
  })
export const useRotateUploadKey = () =>
  useChange(
    (id: string) => read(api.projects[':id']['ingest-key'].$post({ param: { id } })),
    id => [['upload-key', id]],
  )

export const usePlace = (url: string) =>
  useQuery({
    queryKey: ['place', url],
    queryFn: () => read(api.place.$get({ query: { url } })),
    enabled: Boolean(url),
    placeholderData: previous => previous,
  })

export const useAccessRequests = (enabled: boolean) =>
  useQuery({
    queryKey: ['access-requests'],
    queryFn: () => read(api['access-requests'].$get()).then(answer => answer.requests),
    enabled,
  })
export const useDismissRequest = () =>
  useChange(
    (id: string) => read(api['access-requests'][':id'].$delete({ param: { id } })),
    () => [['access-requests']],
  )

export const useActivity = () =>
  useQuery({ queryKey: ['activity'], queryFn: () => read(api.activity.$get()).then(answer => answer.activity) })

/** What this deploy is offering QA, if it shipped a packaged extension at all. */
export const usePackagedExtension = () =>
  useQuery({ queryKey: ['extension'], queryFn: () => read(api.extension.$get()), staleTime: 600_000 })

export const useSourceMaps = () =>
  useQuery({ queryKey: ['sourcemaps'], queryFn: () => read(api.sourcemaps.$get()).then(answer => answer.builds) })
export const useDeleteSourceMaps = () =>
  useChange(
    (build: string) => read(api.sourcemaps[':build'].$delete({ param: { build } })),
    () => [['sourcemaps'], ['stacks']],
  )

// ── Teams ─────────────────────────────────────────────────────────────────────

export const useTeams = (project?: string) =>
  useQuery({ queryKey: ['teams', project ?? null], queryFn: () => read(api.teams.$get({ query: { project } })) })
export const useSaveTeams = () =>
  useChange(
    (input: { project?: string; webhook: string | null }) => read(api.teams.$put({ json: input })),
    () => [['teams'], ['setup'], ['jira-meta']],
  )
export const useTestTeams = () =>
  useMutation({
    mutationFn: (input: { project?: string; webhook?: string }) => read(api.teams.test.$post({ json: input })),
  })

// ── sessions ──────────────────────────────────────────────────────────────────

export interface CapsuleQuery {
  project?: string
  deployment?: Deployment[]
  status?: Status[]
  severity?: Severity[]
  search?: string
  /** A user's id, or a name for a session from somebody Playbug does not know. */
  reporter?: string
  /** A user's id, or `unassigned`. */
  assignee?: string
  /** Every session that failed the same way: see `failureSignature` in core. */
  signature?: string
  hasJira?: boolean
  /** False leaves out the ones somebody said are the same bug as another. */
  merged?: boolean
  limit?: number
}

/** As the address says it. An undefined one is left out. */
const asCapsuleQuery = (query: CapsuleQuery) => ({
  project: query.project,
  deployment: query.deployment?.join(',') || undefined,
  status: query.status?.join(',') || undefined,
  severity: query.severity?.join(',') || undefined,
  search: query.search || undefined,
  reporter: query.reporter,
  assignee: query.assignee,
  signature: query.signature,
  hasJira: query.hasJira === undefined ? undefined : (String(query.hasJira) as 'true' | 'false'),
  merged: query.merged === undefined ? undefined : (String(query.merged) as 'true' | 'false'),
  limit: String(query.limit ?? 100),
  offset: '0',
})

const fetchCapsules = (query: CapsuleQuery) => read(api.capsules.$get({ query: asCapsuleQuery(query) }))
export type CapsuleRow = Answer<typeof fetchCapsules>['capsules'][number]

export function useCapsules(query: CapsuleQuery, enabled = true) {
  return useQuery({
    queryKey: ['capsules', asCapsuleQuery(query)],
    queryFn: () => fetchCapsules(query),
    enabled,
    refetchInterval: 15_000,
    // Typing in a filter should not blank the list under it.
    placeholderData: previous => previous,
  })
}

/** How many there are, for the number beside a view's name. */
export function useCapsuleCount(query: CapsuleQuery) {
  const one = { ...query, limit: 1 }
  return useQuery({
    queryKey: ['capsules', asCapsuleQuery(one)],
    queryFn: () => fetchCapsules(one),
    select: answer => answer.total,
    refetchInterval: 60_000,
    placeholderData: previous => previous,
  })
}

const fetchGlance = (id: string) => read(api.capsules[':id'].glance.$get({ param: { id } }))
export type Glance = Answer<typeof fetchGlance>
/** What went wrong in a session, without the recording. */
export const useGlance = (id: string | undefined) =>
  useQuery({
    queryKey: ['glance', id],
    queryFn: () => fetchGlance(id as string),
    enabled: Boolean(id),
    staleTime: 300_000,
  })

const fetchFailureHistory = (id: string) => read(api.capsules[':id'].history.$get({ param: { id } }))
export type FailureHistory = NonNullable<Answer<typeof fetchFailureHistory>['history']>
/** Which build broke it, and whether it was fixed before. Null when this is the first anybody saw of it. */
export const useFailureHistory = (id: string) =>
  useQuery({
    queryKey: ['failure-history', id],
    queryFn: () => fetchFailureHistory(id),
    select: answer => answer.history,
    staleTime: 60_000,
  })

export const useCapsule = (id: string) =>
  useQuery({
    queryKey: ['capsule', id],
    // The one answer typed by hand. A session holds rrweb events and recorded bodies,
    // and inferring those through JSON costs the type checker more than it can say.
    queryFn: () => read(api.capsules[':id'].$get({ param: { id } })) as Promise<unknown> as Promise<CapsuleDetail>,
  })

/** Apart from the session: source maps are megabytes, and most sessions are read without the console. */
export const useStacks = (id: string, enabled: boolean) =>
  useQuery({
    queryKey: ['stacks', id],
    queryFn: () => read(api.capsules[':id'].stacks.$get({ param: { id } })),
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
  })

export const useStats = (project?: string) =>
  useQuery({
    queryKey: ['stats', project ?? null],
    queryFn: () => read(api.stats.$get({ query: { project } })),
    refetchInterval: 30_000,
  })

/** A session's own page, and every list and count it appears in. */
const aroundCapsule = (id: string) => [['capsule', id], ['capsules'], ['stats'], ['jira-issues'], ['history', id]]

export interface CapsulePatch {
  status?: Status
  reason?: string
  severity?: Severity
  title?: string
  note?: string
  tags?: string[]
  assigneeId?: string | null
}
export const usePatchCapsule = (id: string) =>
  useChange(
    (patch: CapsulePatch) => read(api.capsules[':id'].$patch({ param: { id }, json: patch })),
    () => aroundCapsule(id),
  )
/** The same change to several. All are tried, and what failed is said once for the lot. */
const each = async (ids: string[], work: (id: string) => Promise<unknown>) => {
  const answers = await Promise.allSettled(ids.map(work))
  const failed = answers.filter(answer => answer.status === 'rejected')
  if (failed[0]) {
    throw new Error(
      failed.length === ids.length
        ? messageOf(failed[0].reason)
        : `${failed.length} of ${ids.length} did not change: ${messageOf(failed[0].reason)}`,
    )
  }
}
export function usePatchCapsules() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ ids, patch }: { ids: string[]; patch: CapsulePatch }) =>
      each(ids, id => read(api.capsules[':id'].$patch({ param: { id }, json: patch }))),
    // Settled, because some of them may have changed before one was refused.
    onSettled: () =>
      Promise.all(
        ['capsule', 'capsules', 'stats', 'history', 'failure-history'].map(key =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      ),
  })
}
/** Says these are the same bug as `into`. They stay, and point at it. */
export function useMergeCapsules() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ ids, into }: { ids: string[]; into: string | null }) =>
      each(ids, id => read(api.capsules[':id'].merge.$post({ param: { id }, json: { into } }))),
    onSettled: () =>
      Promise.all(
        ['capsule', 'capsules', 'stats', 'history', 'failure-history'].map(key =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      ),
  })
}
export const useDeleteCapsule = () =>
  useChange(
    (id: string) => read(api.capsules[':id'].$delete({ param: { id } })),
    () => [['capsules'], ['stats'], ['jira-issues'], ['setup']],
  )

export const useReplayLinks = (id: string) =>
  useQuery({
    queryKey: ['replay-links', id],
    queryFn: () => read(api.capsules[':id'].links.$get({ param: { id } })).then(answer => answer.links),
  })
export const useCreateReplayLink = (id: string) =>
  useChange(
    ({ mode = 'open', ...input }: { hours: number; changes: AnswerChange[]; mode?: 'open' | 'walk' | 'storm' }) =>
      read(api.capsules[':id'].links.$post({ param: { id }, json: { ...input, mode } })),
    () => [
      ['replay-links', id],
      ['runs', id],
    ],
  )
const fetchRuns = (id: string) => read(api.capsules[':id'].runs.$get({ param: { id } }))
export type Runs = Answer<typeof fetchRuns>
/** What came back from the walks and the storms. `live` while one of them is under way in another tab. */
export const useRuns = (id: string, live = false) =>
  useQuery({
    queryKey: ['runs', id],
    queryFn: () => fetchRuns(id),
    refetchInterval: live ? 1_500 : false,
    // The app it runs in has the focus, and this is watched beside it.
    refetchIntervalInBackground: live,
    staleTime: live ? 0 : 30_000,
  })
/** What this session's answers did that no other session's did. */
export const useSurprises = (id: string) =>
  useQuery({
    queryKey: ['surprises', id],
    queryFn: () => read(api.capsules[':id'].surprises.$get({ param: { id } })),
    select: answer => answer.surprises,
    staleTime: 60_000,
  })

const fetchShapes = (project?: string) => read(api.shapes.$get({ query: { project } }))
export type Shapes = Answer<typeof fetchShapes>
/** Every endpoint anybody recorded, and what lately changed in what they answer. */
export const useShapes = (project?: string) =>
  useQuery({ queryKey: ['shapes', project ?? null], queryFn: () => fetchShapes(project) })
export const useEndpoint = (project: string | undefined, endpoint: string | undefined) =>
  useQuery({
    queryKey: ['endpoint', project, endpoint],
    queryFn: () =>
      read(api.shapes.endpoint.$get({ query: { project: project as string, endpoint: endpoint as string } })),
    enabled: Boolean(project && endpoint),
  })
export const useRevokeReplayLink = (id: string) =>
  useChange(
    (linkId: string) => read(api.capsules[':id'].links[':linkId'].$delete({ param: { id, linkId } })),
    () => [['replay-links', id]],
  )

export const useComments = (id: string) =>
  useQuery({
    queryKey: ['comments', id],
    queryFn: () => read(api.capsules[':id'].comments.$get({ param: { id } })).then(answer => answer.comments),
    // Two people talking about a bug are both looking at it.
    refetchInterval: 20_000,
  })
export const useComment = (id: string) =>
  useChange(
    (input: { body: string; toJira: boolean }) =>
      read(api.capsules[':id'].comments.$post({ param: { id }, json: input })),
    () => [
      ['comments', id],
      ['history', id],
      ['failure-history', id],
    ],
  )
const fetchHistory = (id: string) =>
  read(api.capsules[':id'].activity.$get({ param: { id } })).then(answer => answer.activity)
export type HistoryEntry = Answer<typeof fetchHistory>[number]
export const useHistory = (id: string) => useQuery({ queryKey: ['history', id], queryFn: () => fetchHistory(id) })

// ── what is addressed to one person ───────────────────────────────────────────

const fetchNotifications = () => read(api.notifications.$get())
export type Notification = Answer<typeof fetchNotifications>['items'][number]
export const useNotifications = () =>
  useQuery({ queryKey: ['notifications'], queryFn: fetchNotifications, refetchInterval: 30_000 })
export const useMarkRead = () =>
  useChange(
    (id: number | undefined) => read(api.notifications.read.$post({ json: { id } })),
    () => [['notifications']],
  )

const fetchViews = () => read(api.views.$get()).then(answer => answer.views)
export type SavedView = Answer<typeof fetchViews>[number]
export const useViews = () => useQuery({ queryKey: ['views'], queryFn: fetchViews, staleTime: 60_000 })
export const useSaveView = () =>
  useChange(
    (input: { name: string; query: string; shared: boolean }) => read(api.views.$post({ json: input })),
    () => [['views']],
  )
export const useDeleteView = () =>
  useChange(
    (id: string) => read(api.views[':id'].$delete({ param: { id } })),
    () => [['views']],
  )

// ── a session's ticket ────────────────────────────────────────────────────────

/** What a ticket can say besides what the session does. All of it optional. */
export type TicketChoices = NonNullable<Parameters<(typeof api.capsules)[':id']['jira']['$post']>[0]>['json']
export const useFileTicket = (id: string) =>
  useChange(
    (choices: TicketChoices) => read(api.capsules[':id'].jira.$post({ param: { id }, json: choices })),
    () => aroundCapsule(id),
  )
/** The ticket before there is one. Asked again only when a choice changes what it says. */
export const useTicketPreview = (id: string, { labels }: TicketChoices) =>
  useQuery({
    queryKey: ['ticket-preview', id, labels],
    queryFn: () => read(api.capsules[':id'].jira.preview.$post({ param: { id }, json: { labels } })),
    staleTime: 60_000,
    placeholderData: previous => previous,
  })
export const useCancelTicket = (id: string) =>
  useChange(
    () => read(api.capsules[':id'].jira.pending.$delete({ param: { id } })),
    () => aroundCapsule(id),
  )
export const useSyncJira = (id: string) =>
  useChange(
    () => read(api.capsules[':id'].jira.sync.$post({ param: { id } })),
    () => aroundCapsule(id),
  )
export const useLinkJira = (id: string) =>
  useChange(
    (key: string) => read(api.capsules[':id'].jira.link.$post({ param: { id }, json: { key } })),
    () => aroundCapsule(id),
  )
export const useUnlinkJira = (id: string) =>
  useChange(
    () => read(api.capsules[':id'].jira.$delete({ param: { id } })),
    () => aroundCapsule(id),
  )

// ── Jira ──────────────────────────────────────────────────────────────────────

export const useJira = () => useQuery({ queryKey: ['jira'], queryFn: () => read(api.jira.$get()) })
export const useSaveJira = () =>
  useChange(
    (input: { connection: JiraConnection; token?: string }) => read(api.jira.$put({ json: input })),
    // A different Jira has different lists in it, and a token is for one host.
    () => [
      ['jira'],
      ['settings'],
      ['setup'],
      ['me'],
      ['jira-projects'],
      ['jira-meta'],
      ['jira-issues'],
      ['jira-people'],
    ],
  )
/** Tests what is in the form, saved or not. The server lends the saved token only to the host it is for. */
export const useTestJira = () =>
  useMutation({
    mutationFn: (input: { connection: JiraConnection; token?: string }) => read(api.jira.test.$post({ json: input })),
  })
export const useJiraProjects = (enabled: boolean) =>
  useQuery({
    queryKey: ['jira-projects'],
    queryFn: () => read(api.jira.projects.$get()).then(answer => answer.projects),
    enabled,
    staleTime: 600_000,
  })
/** Whether a mapping would file a ticket, asked before it is saved. */
export const useCheckMapping = () =>
  useMutation({ mutationFn: (mapping: JiraMapping) => read(api.jira.check.$post({ json: { mapping } })) })

const fetchMeta = (project: string) => read(api.jira.meta.$get({ query: { project } }))
export type JiraMeta = Answer<typeof fetchMeta>
export const useJiraMeta = (project: string, enabled = true) =>
  useQuery({
    queryKey: ['jira-meta', project],
    queryFn: () => fetchMeta(project),
    enabled: enabled && Boolean(project),
    staleTime: 600_000,
  })

/** People a ticket can be given to, searched in Jira. Keeps the last answer up while the next one loads. */
export const useJiraPeople = (project: string, query: string) =>
  useQuery({
    queryKey: ['jira-people', project, query],
    queryFn: () => read(api.jira.users.$get({ query: { project, query } })).then(answer => answer.users),
    enabled: Boolean(project),
    placeholderData: previous => previous,
    staleTime: 300_000,
  })

export interface IssueFilters {
  project: string
  search?: string
  status?: string
  priority?: string
  assignee?: string
  issueType?: string
  sort?: string
  direction?: 'ASC' | 'DESC'
  /** Answered by the server in JQL, so it holds across pages. */
  reproduction?: 'present' | 'missing'
  offset: number
  limit: number
}

const fetchIssues = ({ offset, limit, ...filters }: IssueFilters) =>
  read(
    api.jira.issues.$get({
      query: {
        ...Object.fromEntries(Object.entries(filters).filter(([, value]) => value)),
        offset: String(offset),
        limit: String(limit),
      },
    }),
  )
export type JiraIssue = Answer<typeof fetchIssues>['issues'][number]
export const useJiraIssues = (filters: IssueFilters, enabled = true) =>
  useQuery({
    queryKey: ['jira-issues', filters],
    queryFn: () => fetchIssues(filters),
    // Paging should not blank the list and jump the page to the top.
    placeholderData: previous => previous,
    enabled: enabled && Boolean(filters.project),
    // A search on someone else's server: do not hammer it.
    staleTime: 60_000,
  })

export interface IssueInput {
  summary: string
  description?: string
  issueType?: string
  priority?: string
  labels?: string[]
  assignee?: string
  /** Key of the epic this sits under. */
  epicKey?: string
  /** Id of the sprint it goes into. */
  sprintId?: number
}

/** A project's own Jira settings answer for its issues, so every call names it. */
function useIssueChange<Input>(project: string, work: (input: Input, query: { project: string }) => Promise<unknown>) {
  return useChange(
    (input: Input) => work(input, { project }),
    () => [['jira-issues'], ['capsules']],
  )
}
export const useCreateIssue = (project: string) =>
  useIssueChange(project, (input: IssueInput, query) => read(api.jira.issues.$post({ query, json: input })))
export const useUpdateIssue = (project: string) =>
  useIssueChange(project, ({ key, patch }: { key: string; patch: Partial<IssueInput> }, query) =>
    read(api.jira.issues[':key'].$patch({ param: { key }, query, json: patch })),
  )
export const useDeleteIssue = (project: string) =>
  useIssueChange(project, (key: string, query) => read(api.jira.issues[':key'].$delete({ param: { key }, query })))
export const useTransitionIssue = (project: string) =>
  useIssueChange(project, ({ key, id }: { key: string; id: string }, query) =>
    read(api.jira.issues[':key'].transitions.$post({ param: { key }, query, json: { id } })),
  )
export const useCommentIssue = (project: string) =>
  useIssueChange(project, ({ key, body }: { key: string; body: string }, query) =>
    read(api.jira.issues[':key'].comment.$post({ param: { key }, query, json: { body } })),
  )
export const fetchTransitions = (project: string, key: string) =>
  read(api.jira.issues[':key'].transitions.$get({ param: { key }, query: { project } })).then(
    answer => answer.transitions,
  )

// ── numbers ───────────────────────────────────────────────────────────────────

const fetchMetrics = (project: string | undefined, days: number) =>
  read(api.metrics.$get({ query: { project, days: String(days) } }))
export type Metrics = Answer<typeof fetchMetrics>
export const useMetrics = (project: string | undefined, days: number) =>
  useQuery({
    queryKey: ['metrics', project ?? null, days],
    queryFn: () => fetchMetrics(project, days),
    placeholderData: previous => previous,
  })
