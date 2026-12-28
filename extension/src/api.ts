import type { Deployment, Failure, Severity, Status } from '@playbug/core'
import type { Api } from '@playbug/server'
import { hc } from 'hono/client'
import { type ExtensionConfig, readConfig } from './config'

/** The server said no, in words worth showing. `reason` is what code can act on. */
export class Refusal extends Error {
  constructor(
    message: string,
    /** 0 when nothing answered at all. */
    readonly status: number,
    readonly reason?: string,
  ) {
    super(message)
  }
}

/**
 * What a 502, 503 or 504 means when Playbug did not write it: the proxy in front of the
 * server answered with its own page. Reported as "the server refused that", it sends
 * people looking for what was wrong with their report.
 */
function describe(status: number, serverUrl: string): string {
  if (status === 502 || status === 503) {
    return `Something in front of Playbug could not reach it (${status}). Is Playbug still running?`
  }
  if (status === 504) return 'Something in front of Playbug stopped waiting for an answer (504).'
  // A proxy's own limit: Playbug never saw it.
  if (status === 413) return 'Something in front of Playbug refused the session as too large.'
  // nginx answers a POST to a static path with 405, which is what a wrong address looks like.
  if (status === 404 || status === 405) return `${serverUrl} is not a Playbug. Check the address in settings.`
  return `Playbug refused that (${status}).`
}

/** `fetch`, except that anything but a success throws a `Refusal` somebody can read. */
const asking =
  ({ serverUrl, name }: ExtensionConfig): typeof fetch =>
  async (input, init) => {
    const headers = new Headers(init?.headers)
    // Encoded, because a header holds no Persian.
    if (name) headers.set('x-playbug-name', encodeURIComponent(name))
    const response = await fetch(input, { ...init, headers }).catch((error: unknown) => {
      console.warn('[playbug] the server did not answer:', error)
      throw new Refusal(`Playbug is not answering at ${serverUrl}. Is it running there?`, 0)
    })
    if (response.ok) return response
    // A proxy's error page is HTML, and has nothing to say that `describe` does not.
    const body = (await response.json().catch(() => null)) as { error?: string; reason?: string } | null
    throw new Refusal(body?.error ?? describe(response.status, serverUrl), response.status, body?.reason)
  }

/** Long enough for a large session on a bad VPN. */
const UPLOAD_TIMEOUT_MS = 240_000

const client = (config: ExtensionConfig) => hc<Api>(`${config.serverUrl}/api`, { fetch: asking(config) })

/** Read on every call: the address and the name can change under an open panel. */
const connect = async () => client(await readConfig())

const read = async <T>(answer: Promise<{ json(): Promise<T> }>): Promise<T> => (await answer).json()

export interface TicketChoices {
  labels: string[]
  epicKey?: string
  sprintId?: number
  /** Jira usernames: who fixes it, and who checked it. */
  assignee?: string
  tester?: string
  /** Always sent. Left out, the server announces it. */
  announce?: boolean
}

/** Everything the extension asks the server. */
export const api = {
  /** Makes the person this browser's name belongs to, if they are new here. */
  join: async () => read((await connect()).me.$patch({ json: {} })),
  rename: async (name: string) => read((await connect()).me.$patch({ json: { name } })),

  workspace: async () => read((await connect()).extension.config.$get()),
  enableSite: async (projectId: string, site: { pattern: string; environment: Deployment }) =>
    read((await connect()).projects[':id'].sites.$post({ param: { id: projectId }, json: site })),
  requestAccess: async (url: string, note: string) =>
    read((await connect())['access-requests'].$post({ json: { url, note } })),

  jiraMeta: async (project: string) => read((await connect()).jira.meta.$get({ query: { project } })),
  jiraLabels: async (_project: string, query: string) =>
    (await read((await connect()).jira.labels.$get({ query: { query } }))).labels,
  jiraPeople: async (project: string, query: string) =>
    (await read((await connect()).jira.users.$get({ query: { project, query } }))).users,
  fileTicket: async (id: string, choices: TicketChoices) =>
    read((await connect()).capsules[':id'].jira.$post({ param: { id }, json: choices })),

  // ── before a report, and after it ──────────────────────────────────────────

  /** Who else hit this, by what failed and by page. */
  known: async (url: string, route: string, signature?: string, failure?: Failure | null) =>
    read(
      (await connect()).known.$get({
        query: {
          url,
          route,
          signature,
          ...(failure?.kind === 'request'
            ? { failedPath: failure.label, failedStatus: String(failure.status ?? 0) }
            : { failedText: failure?.label }),
        },
      }),
    ),
  users: async () => (await read((await connect()).users.$get())).users,
  change: async (
    id: string,
    patch: { status?: Status; reason?: string; assigneeId?: string | null; severity?: Severity },
  ) => read((await connect()).capsules[':id'].$patch({ param: { id }, json: patch })),
  /** Another sighting of a bug that is already here. */
  merge: async (id: string, into: string): Promise<void> =>
    void (await (await connect()).capsules[':id'].merge.$post({ param: { id }, json: { into } })),

  sessions: async (query: { reporter?: string; assignee?: string; status?: string; search?: string }) =>
    (await read((await connect()).capsules.$get({ query: { ...query, limit: '20', offset: '0' } }))).capsules,
  written: async (id: string) => read((await connect()).capsules[':id'].written.$get({ param: { id } })),
  activity: async (id: string) =>
    (await read((await connect()).capsules[':id'].activity.$get({ param: { id } }))).activity,
  comments: async (id: string) =>
    (await read((await connect()).capsules[':id'].comments.$get({ param: { id } }))).comments,
  comment: async (id: string, body: string) =>
    read((await connect()).capsules[':id'].comments.$post({ param: { id }, json: { body, toJira: false } })),
  notifications: async () => (await read((await connect()).notifications.$get())).items,
  heard: async (id: number) => read((await connect()).notifications.read.$post({ json: { id } })),

  testAccounts: async (projectId: string) =>
    (await read((await connect()).projects[':id']['test-accounts'].$get({ param: { id: projectId } }))).accounts,
  /** Real credentials, handed over for the page they are about to be used on and kept nowhere. */
  useTestAccount: async (id: string, url: string) =>
    read((await connect())['test-accounts'][':id'].apply.$post({ param: { id }, json: { url } })),

  /** Already packed, and usually compressed: sent as it is rather than through the typed client. */
  upload: async (body: string | ArrayBuffer): Promise<{ id: string; url: string }> => {
    const config = await readConfig()
    const response = await asking(config)(`${config.serverUrl}/api/capsules`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(typeof body === 'string' ? {} : { 'content-encoding': 'gzip' }),
      },
      body,
      // A proxy that takes the connection and never answers would hold up every report
      // behind this one.
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    })
    return response.json()
  },

  /** Which build of the server this is. The two ship as a pair, and this is how to tell they are one. */
  serverBuild: async (): Promise<string> => {
    const config = await readConfig()
    const health = (await (await asking(config)(`${config.serverUrl}/health`)).json()) as { build?: string }
    return health.build ?? 'unknown'
  },
}

export type Summary = Awaited<ReturnType<typeof api.sessions>>[number]
export type Person = Awaited<ReturnType<typeof api.users>>[number]
export type JiraMeta = Awaited<ReturnType<typeof api.jiraMeta>>
export type JiraPerson = Awaited<ReturnType<typeof api.jiraPeople>>[number]

/**
 * The last lists each project's pickers showed. Opening the form is on the path of every
 * bug filed, and labels and sprints change every few weeks, so the form paints from here
 * and the real request runs anyway.
 */
const META_CACHE = 'jiraMetaCache'
/** Past this it is not worth showing: a sprint list a day old is fiction. */
const META_MAX_AGE = 8 * 3_600_000

type MetaCache = Record<string, { at: number; meta: JiraMeta }>

const metaCache = async (): Promise<MetaCache> =>
  ((await chrome.storage.local.get(META_CACHE))[META_CACHE] as MetaCache | undefined) ?? {}

export async function cachedJiraMeta(project: string): Promise<JiraMeta | null> {
  const kept = (await metaCache())[project]
  return kept && Date.now() - kept.at < META_MAX_AGE ? kept.meta : null
}

export async function freshJiraMeta(project: string): Promise<JiraMeta> {
  const meta = await api.jiraMeta(project)
  // Losing the cache costs a round trip next time, so it must not fail the pickers.
  await chrome.storage.local
    .set({ [META_CACHE]: { ...(await metaCache()), [project]: { at: Date.now(), meta } } })
    .catch((error: unknown) => console.warn('[playbug] could not keep the Jira lists', error))
  return meta
}
