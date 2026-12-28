import {
  type Capsule,
  type Deployment,
  describeEnvironment,
  describeJourney,
  describeSession,
  type JiraSettings,
  type Severity,
  severities,
} from '@playbug/core'
import { Version2Client } from 'jira.js'

/**
 * Version 2 of the REST API on purpose: Jira Cloud still serves it, and it takes
 * a plain-text description. Version 3 would force ADF document trees for no gain,
 * and Server/Data Center — what "local Jira" usually means — only speaks v2.
 *
 * jira.js is pinned to 4.x, and not because nobody looked: 5.x drops
 * `personalAccessToken` from its auth union, which is how Server/Data Center
 * authenticates and the mode this was verified against; 6.x removes
 * `Version2Client` altogether and ships a Cloud-first client set. Moving off 4.x
 * means hand-rolling PAT auth against a Cloud-shaped library — or dropping
 * Server support, which is a product decision rather than a dependency bump.
 */
export async function client(settings: JiraSettings): Promise<Version2Client> {
  if (!settings.baseUrl) throw new JiraConfigError('Jira base URL is not configured', 'no-url')
  // Refused here rather than sent: Jira does not reject a request with no token,
  // it answers it as an anonymous visitor — and an anonymous visitor cannot see
  // the project, so every call comes back as "The value 'SHOP' does not exist for
  // the field 'project'". That is what restore, the Issues tab and the metrics
  // sync all said on a deploy whose database had been replaced, and it sends
  // people to check the project key. The token is what is missing.
  if (!settings.apiToken) {
    throw new JiraConfigError(
      `This Playbug server has no Jira token, so Jira answers it as an anonymous visitor who cannot see ${
        settings.projectKey || 'the project'
      }. Add one in Settings → Integrations.`,
      'no-token',
    )
  }
  return new Version2Client({
    host: await jiraBase(settings),
    authentication: authOf(settings),
    // axios waits for ever by default, and somebody is looking at a spinner.
    baseRequestConfig: { timeout: 30_000 },
  })
}

const authOf = (settings: JiraSettings): Authentication =>
  settings.authMode === 'pat'
    ? { personalAccessToken: settings.apiToken }
    : { basic: { email: settings.email, apiToken: settings.apiToken } }

type Authentication = ConstructorParameters<typeof Version2Client>[0]['authentication']

/**
 * Where Jira actually answers, which is not always where it was configured.
 *
 * One deployment is configured with `http://jira.example.com`, and the
 * load balancer in front of Jira answers every plain-http request with a 302 to
 * `https://`. Following that is harmless for a GET — which is why the pickers,
 * the Issues tab and restore all worked — but a 302 turns a POST into a GET and
 * drops its body on the way, so creating an issue arrived at Jira as
 * `GET /rest/api/2/issue` and came back 405. Every write was broken and every
 * read looked fine.
 *
 * So the configured URL is asked once, with redirects off, where it really
 * lives; when the answer is the same path on another origin, every request goes
 * there instead. Through jira.js and with the same credential, so the probe
 * takes the path every other call takes. Remembered per process; a probe that
 * could not get an answer is not remembered, and falls back to the configured
 * URL, so the request it was for reports its own error.
 */
const resolvedBase = new Map<string, Promise<string>>()
const PROBE_PATH = '/rest/api/2/serverInfo'

export function jiraBase(settings: JiraSettings): Promise<string> {
  const configured = settings.baseUrl.replace(/\/$/, '')
  let resolved = resolvedBase.get(configured)
  if (!resolved) {
    resolved = probeBase(configured, authOf(settings))
    resolvedBase.set(configured, resolved)
  }
  return resolved
}

async function probeBase(configured: string, authentication: Authentication): Promise<string> {
  try {
    const response = await new Version2Client({ host: configured, authentication }).sendRequestFullResponse({
      url: PROBE_PATH,
      method: 'GET',
      maxRedirects: 0,
      validateStatus: () => true,
      timeout: 10_000,
    })
    const location = response.headers.location
    if (response.status < 300 || response.status >= 400 || typeof location !== 'string') return configured
    const target = new URL(location, `${configured}/`)
    if (!target.pathname.endsWith(PROBE_PATH)) return configured
    const base = `${target.origin}${target.pathname.slice(0, -PROBE_PATH.length)}`
    console.log(`[playbug] jira: ${configured} redirects to ${base} — sending every request there`)
    return base
  } catch (error) {
    resolvedBase.delete(configured)
    console.warn(
      `[playbug] jira: could not ask ${configured} where it lives, using it as configured:`,
      describeError(error),
    )
    return configured
  }
}

/** Exported for the test: the probe is remembered for the life of the process. */
export function forgetResolvedBases(): void {
  resolvedBase.clear()
}

/**
 * Jira is not set up well enough on this server to be asked anything.
 *
 * Its own type so a route can answer 400 with the `reason` rather than a 502:
 * nothing upstream failed, and the dashboard turns `no-token` into a link to the
 * setting that fixes it instead of printing a sentence and leaving it there.
 */
export class JiraConfigError extends Error {
  constructor(
    message: string,
    readonly reason: 'no-url' | 'no-token' | 'not-set-up',
  ) {
    super(message)
    this.name = 'JiraConfigError'
  }
}

export interface JiraUser {
  /** The username Jira wants in an `assignee` field. */
  name: string
  displayName: string
}

/**
 * Who a personal access token belongs to. This is also how the server authenticates
 * the extension: the panel ships to QA, who have Jira accounts and no business
 * holding a shared ingest token, so their own PAT is the credential.
 *
 * Verified against Jira itself and cached, because otherwise every upload pays a
 * round trip. A failure is cached briefly too — a wrong token must not turn into a
 * request per keystroke, and a Jira blip must not lock the team out for five
 * minutes. `null` means refuse: this is an auth boundary and it does not fail open.
 */
const identityCache = new Map<string, { at: number; user: JiraUser | null }>()
const IDENTITY_TTL = 300_000
const IDENTITY_FAIL_TTL = 30_000

/**
 * Why the last identity lookup failed, when it failed for a reason that is not
 * "that token is wrong".
 *
 * A refused PAT and a Jira this server cannot open a socket to are the same `null`
 * to the caller, and therefore the same 401 — which the panel, correctly for the
 * common case, renders as "Jira did not accept that token". That sentence sent a
 * person to rotate a perfectly good token while the real answer was
 * `connect ECONNREFUSED` from inside the container, a fact the server already had
 * and threw away. Kept here so the refusal can say which it was.
 *
 * Not the token, ever, and not a stack: a hostname and a syscall error.
 */
let lastTransportFailure: { at: number; reason: string } | null = null
/** Older than this and it is history, not an explanation for the refusal in hand. */
const FAILURE_TTL = 60_000

export function whyJiraRefused(settings: JiraSettings): string | undefined {
  if (!settings.enabled) return 'this Playbug server has Jira turned off in Settings'
  if (!settings.baseUrl) return 'this Playbug server has no Jira URL configured in Settings'
  if (lastTransportFailure && Date.now() - lastTransportFailure.at < FAILURE_TTL) {
    return `this Playbug server cannot reach ${settings.baseUrl} — ${lastTransportFailure.reason}`
  }
  return undefined
}

/**
 * A refusal from Jira means the token is wrong; anything else means we never got
 * an answer, and that is a fact about the deployment rather than about the person
 * holding the token.
 */
function isTransportFailure(error: unknown): boolean {
  const text = describeError(error)
  return /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|EHOSTUNREACH|ENETUNREACH|certificate|self.signed|socket hang up|timeout|aborted/i.test(
    text,
  )
}

/** Whose token this is. */
async function identify(settings: JiraSettings): Promise<JiraUser | null> {
  const { apiToken: pat } = settings
  if (!pat || !settings.enabled || !settings.baseUrl) return null
  const key = `${settings.baseUrl}|${pat}`
  const hit = identityCache.get(key)
  if (hit && Date.now() - hit.at < (hit.user ? IDENTITY_TTL : IDENTITY_FAIL_TTL)) return hit.user

  let user: JiraUser | null = null
  try {
    const me = await (await client(settings)).myself.getCurrentUser()
    const name = me.name ?? me.accountId ?? ''
    if (name) user = { name, displayName: me.displayName ?? name }
    // An answer of any kind proves the socket opens, so an older failure must not
    // go on excusing the next wrong token as an outage.
    lastTransportFailure = null
  } catch (error) {
    // Never the token itself, and never silently: a token that stops working is
    // the panel going dead for one person with nothing anywhere saying why.
    const reason = describeError(error)
    console.warn('[playbug] jira could not identify a token:', reason)
    // Remembered only when it is *not* a credential problem, so a wrong token
    // never gets excused as an outage.
    if (isTransportFailure(error)) lastTransportFailure = { at: Date.now(), reason }
  }
  identityCache.set(key, { at: Date.now(), user })
  return user
}

export interface JiraIssueRef {
  key: string
  url: string
  status?: string
  /**
   * Denormalised onto the session, the same way `status` is, so the inbox can
   * filter by who is working on it without a Jira call per row. As fresh as the
   * last sync — the badge beside it has always worked that way.
   */
  assignee?: string
  /**
   * The ticket's summary as Jira has it now. Not stored on the ref — the sync
   * writes it onto the session's own title, so one rename in Jira reaches the
   * inbox, the search index and the Issues tab at once instead of three surfaces
   * disagreeing about what the bug is called.
   */
  summary?: string
  /**
   * The ticket's description with Playbug's own generated block stripped back off.
   * Not stored on the ref either — the sync writes it onto the session's `note`,
   * for the same reason `summary` becomes the title.
   */
  note?: string
  /**
   * The ticket's priority name, as Jira spells it. Not stored either — the sync
   * runs it back through `priorityMap` onto the session's own severity, which is
   * what the inbox badges and filters on.
   */
  priority?: string
  /** The ticket's labels. The sync writes them onto the session's tags. */
  labels?: string[]
  syncedAt: number
}

export async function testConnection(
  settings: JiraSettings,
): Promise<{ ok: true; user: string; deployment?: string; version?: string } | { ok: false; error: string }> {
  try {
    const jira = await client(settings)
    const me: unknown = await jira.myself.getCurrentUser()
    // Only a user Jira names counts. A proxy's login page, or an SSO portal
    // answering 200 in Jira's place, is not a 4xx — and "Connected as unknown"
    // was what a test with a token Jira never saw used to say.
    const person =
      me && typeof me === 'object'
        ? (me as { name?: string; accountId?: string; displayName?: string; emailAddress?: string })
        : null
    if (!person?.name && !person?.accountId) {
      return {
        ok: false,
        error: `${settings.baseUrl} answered, but not with a Jira user — check the base URL, and that nothing in front of Jira is answering for it.`,
      }
    }
    // Knowing Server vs Cloud tells the user which auth mode they should pick.
    const info = await jira
      .sendRequest<{ deploymentType?: string; version?: string }>(
        { url: '/rest/api/2/serverInfo', method: 'GET' },
        undefined as never,
      )
      .catch(() => ({}) as { deploymentType?: string; version?: string })
    return {
      ok: true,
      user: person.displayName ?? person.name ?? person.emailAddress ?? person.accountId ?? 'unknown',
      deployment: info.deploymentType,
      version: info.version,
    }
  } catch (error) {
    return { ok: false, error: describeError(error) }
  }
}

/**
 * `/project/search` — what jira.js `searchProjects` calls — is Cloud-only and 404s
 * on Server and Data Center. `/project` is served by both, so it is the one that
 * actually works everywhere.
 */
export async function listProjects(settings: JiraSettings): Promise<{ key: string; name: string }[]> {
  const projects = await (
    await client(settings)
  ).sendRequest<{ key?: string; name?: string }[]>({ url: '/rest/api/2/project', method: 'GET' }, undefined as never)
  return projects
    .map(project => ({ key: project.key ?? '', name: project.name ?? '' }))
    .filter(project => project.key)
    .sort((a, b) => a.key.localeCompare(b.key))
}

export async function listIssueTypes(settings: JiraSettings): Promise<string[]> {
  // Project-scoped types when we know the project: a Jira instance can define
  // ninety issue types globally and offer five in the project that matters.
  if (settings.projectKey) {
    const scoped = await projectIssueTypes(settings).catch(() => [])
    if (scoped.length) return scoped.map(type => type.name)
  }
  const types = await (await client(settings)).issueTypes.getIssueAllTypes()
  return [...new Set(types.map(type => type.name ?? '').filter(Boolean))].sort()
}

/**
 * Jira 9 deprecated and Jira 10 removed `/issue/createmeta`; the replacement is
 * per-project. Both shapes are tried so this works across deployed versions.
 */
async function projectIssueTypes(settings: JiraSettings): Promise<{ id: string; name: string }[]> {
  const jira = await client(settings)
  const modern = await jira
    .sendRequest<{ values?: { id?: string; name?: string }[] }>(
      {
        url: `/rest/api/2/issue/createmeta/${settings.projectKey}/issuetypes`,
        method: 'GET',
        params: { maxResults: 100 },
      },
      undefined as never,
    )
    .catch(() => null)

  if (modern?.values?.length) {
    return modern.values.map(type => ({ id: type.id ?? '', name: type.name ?? '' })).filter(type => type.name)
  }

  const legacy = await jira
    .sendRequest<{ projects?: { issuetypes?: { id?: string; name?: string }[] }[] }>(
      { url: '/rest/api/2/issue/createmeta', method: 'GET', params: { projectKeys: settings.projectKey } },
      undefined as never,
    )
    .catch(() => null)

  return (legacy?.projects?.[0]?.issuetypes ?? [])
    .map(type => ({ id: type.id ?? '', name: type.name ?? '' }))
    .filter(type => type.name)
}

interface MetaField {
  fieldId?: string
  key?: string
  name?: string
  required?: boolean
  hasDefaultValue?: boolean
  schema?: { type?: string }
  allowedValues?: { id?: string; name?: string; value?: string }[]
}

/** Every field on the create screen, in both the shape Jira 9+ serves and the one before it. */
async function createFields(settings: JiraSettings, type: { id: string; name: string }): Promise<MetaField[]> {
  const jira = await client(settings)
  const modern = await jira
    .sendRequest<{ values?: MetaField[] }>(
      {
        url: `/rest/api/2/issue/createmeta/${encodeURIComponent(settings.projectKey)}/issuetypes/${type.id}`,
        method: 'GET',
        params: { maxResults: 200 },
      },
      undefined as never,
    )
    .catch(() => null)
  if (modern?.values) return modern.values
  const legacy = await jira.sendRequest<{ projects?: { issuetypes?: { fields?: Record<string, MetaField> }[] }[] }>(
    {
      url: '/rest/api/2/issue/createmeta',
      method: 'GET',
      params: {
        projectKeys: settings.projectKey,
        issuetypeNames: type.name,
        expand: 'projects.issuetypes.fields',
      },
    },
    undefined as never,
  )
  return Object.entries(legacy.projects?.[0]?.issuetypes?.[0]?.fields ?? {}).map(([id, field]) => ({
    fieldId: id,
    ...field,
  }))
}

/** Filled in by Playbug on every ticket, so Jira requiring one is not a question for anybody. */
const SUPPLIED = new Set(['project', 'issuetype', 'summary', 'description', 'reporter', 'labels', 'priority'])

/**
 * Asks Jira which fields this project and issue type require that Playbug does not
 * send, so setup can ask for a default and filing never fails over one.
 */
export async function validateProject(
  settings: JiraSettings,
): Promise<{ issueTypeFound: boolean; issueTypes: string[]; required: RequiredField[]; missing: string[] }> {
  const types = await projectIssueTypes(settings)
  const issueTypes = types.map(type => type.name)
  const match = types.find(type => type.name.toLowerCase() === settings.issueType.toLowerCase())
  if (!match) return { issueTypeFound: false, issueTypes, required: [], missing: [] }

  const required = (await createFields(settings, match))
    .map(field => ({ ...field, id: field.fieldId ?? field.key ?? '' }))
    .filter(field => field.id && field.required && !field.hasDefaultValue && !SUPPLIED.has(field.id))
    .map(field => ({
      id: field.id,
      name: field.name ?? field.id,
      type: field.schema?.type ?? 'string',
      options: (field.allowedValues ?? []).flatMap(value =>
        value.id ? [{ id: value.id, name: value.name ?? value.value ?? value.id }] : [],
      ),
    }))
  const covered = (id: string) =>
    settings.fieldDefaults[id] !== undefined || (id === 'components' && settings.components.length > 0)
  return { issueTypeFound: true, issueTypes, required, missing: required.filter(f => !covered(f.id)).map(f => f.name) }
}

const LABEL_PAGE = 1000
/** 20k labels is past what any picker is, and this must not walk a Jira forever. */
const LABEL_PAGE_LIMIT = 20

/**
 * Labels already used in this Jira, so filing a bug is picking from what the team
 * already spells one way rather than inventing a third spelling of "checkout".
 *
 * `/rest/api/2/label` is Cloud and recent Data Center; older Server only has the
 * suggest endpoint the label picker itself uses. Both are tried, same as issue
 * types above, so this works across deployed versions instead of returning
 * nothing on half of them.
 *
 * Paginated, and the paginated endpoint goes first. `/labels/suggest` answers a
 * blank query with a couple of dozen suggestions and takes no `maxResults` — so
 * a project with three hundred labels filled the picker with twenty of them and
 * looked complete, which is the failure mode this product is not allowed to have.
 * It is the fallback now, for the Servers that have nothing else.
 */
export async function listLabels(settings: JiraSettings): Promise<string[]> {
  const jira = await client(settings)
  const labels = new Set<string>()

  for (let page = 0; page < LABEL_PAGE_LIMIT; page++) {
    const result = await jira
      .sendRequest<{ values?: string[]; isLast?: boolean }>(
        { url: '/rest/api/2/label', method: 'GET', params: { startAt: page * LABEL_PAGE, maxResults: LABEL_PAGE } },
        undefined as never,
      )
      .catch(error => {
        // A first page that fails is an older Jira, and the fallback below covers
        // it. A later one that fails is a partial list, which looks exactly like a
        // complete one — so say so rather than returning it silently.
        if (page)
          console.warn(`[playbug] jira labels: page ${page + 1} failed, list may be short:`, describeError(error))
        return null
      })
    if (!result) break
    const values = (result.values ?? []).filter(Boolean)
    for (const label of values) labels.add(label)
    // `isLast` on Cloud; a short page is how Server says the same thing.
    if (result.isLast || values.length < LABEL_PAGE) break
  }
  if (labels.size) return [...labels].sort()

  // What Jira's own label field is backed by, and the one that answers on older
  // Server and Data Center. Capped by Jira, hence second. A failure here is the
  // picker having no options, which the caller already handles; the search route
  // wants the error, so the catch is here rather than inside.
  return suggestLabels(settings, '').catch(() => [])
}

/**
 * The labels Jira offers for what is being typed — the endpoint Jira's own label
 * field types against.
 *
 * Fuzzy, and capped by Jira at a couple of dozen, which is why `listLabels` only
 * falls back to it. As a *search* it is the right one and the full list is not:
 * an instance with four hundred labels answers a blank query with twenty, so a
 * picker filtering that locally cannot find the other three hundred and eighty,
 * while looking complete.
 */
export async function suggestLabels(settings: JiraSettings, query: string): Promise<string[]> {
  const suggested = await (
    await client(settings)
  ).sendRequest<{ suggestions?: { label?: string }[] }>(
    { url: '/rest/api/1.0/labels/suggest', method: 'GET', params: { query } },
    undefined as never,
  )
  return (suggested?.suggestions ?? [])
    .map(entry => entry.label ?? '')
    .filter(Boolean)
    .sort()
}

/**
 * The epic a ticket belongs under. Jira spells this two ways and which one a
 * project uses is not something the person filing the bug should have to know:
 * company-managed projects (and every Server/DC install) carry a greenhopper
 * "Epic Link" custom field, team-managed Cloud projects use the issue's parent.
 *
 * Cached for the process: custom field ids are assigned once when the Jira is
 * installed and do not move.
 */
const epicFieldCache = new Map<string, string | null>()

async function epicLinkField(settings: JiraSettings): Promise<string | null> {
  const cached = epicFieldCache.get(settings.baseUrl)
  if (cached !== undefined) return cached

  const fields = await (
    await client(settings)
  )
    .sendRequest<{ id?: string; schema?: { custom?: string } }[]>(
      { url: '/rest/api/2/field', method: 'GET' },
      undefined as never,
    )
    .catch(error => {
      console.warn('[playbug] jira field list unavailable, epics fall back to parent:', describeError(error))
      return [] as { id?: string; schema?: { custom?: string } }[]
    })

  const field = fields.find(f => f.schema?.custom === 'com.pyxis.greenhopper.jira:gh-epic-link')?.id ?? null
  epicFieldCache.set(settings.baseUrl, field)
  return field
}

/** The create/edit field for "put this under that epic", whichever way this Jira spells it. */
async function epicFields(settings: JiraSettings, epicKey?: string): Promise<Record<string, unknown>> {
  if (!epicKey) return {}
  const field = await epicLinkField(settings)
  return field ? { [field]: epicKey } : { parent: { key: epicKey } }
}

/**
 * The sprint field, same greenhopper custom-field dance as the epic link above.
 * Cached per instance for the same reason: field ids are assigned at install and
 * never move.
 */
const sprintFieldCache = new Map<string, string | null>()

async function sprintField(settings: JiraSettings): Promise<string | null> {
  const cached = sprintFieldCache.get(settings.baseUrl)
  if (cached !== undefined) return cached

  const fields = await (
    await client(settings)
  )
    .sendRequest<{ id?: string; schema?: { custom?: string } }[]>(
      { url: '/rest/api/2/field', method: 'GET' },
      undefined as never,
    )
    .catch(error => {
      console.warn('[playbug] jira field list unavailable, sprint cannot be set:', describeError(error))
      return [] as { id?: string; schema?: { custom?: string } }[]
    })

  const field = fields.find(f => f.schema?.custom === 'com.pyxis.greenhopper.jira:gh-sprint')?.id ?? null
  sprintFieldCache.set(settings.baseUrl, field)
  return field
}

/** The create field for "put this in that sprint", when this Jira has sprints at all. */
async function sprintFields(settings: JiraSettings, sprintId?: number): Promise<Record<string, unknown>> {
  if (!sprintId) return {}
  const field = await sprintField(settings)
  // No field means no Jira Software on this instance, or no permission to see it.
  // Dropping the sprint is better than a 400 that loses the whole ticket.
  if (!field) {
    console.warn('[playbug] this Jira has no sprint field; the ticket is filed without one')
    return {}
  }
  return { [field]: sprintId }
}

/** How many sprints the picker offers. The suggestions come first, so this is a floor on relevance. */
const SPRINT_LIMIT = 60

export interface JiraSprint {
  id: number
  name: string
  /** active or future. A closed sprint is not offered — nothing new goes into one. */
  state: string
  board: string
}

/**
 * Sprints to file into, from whichever of three routes this Jira answers.
 *
 * There is no single endpoint that works everywhere. `sprint/picker` is what
 * Jira's own sprint field is backed by and needs no board id; `rapidviews` plus
 * `sprintquery` is the older greenhopper pair and is what a Data Center install
 * with a locked-down picker still serves; the agile API is Cloud, where
 * greenhopper is gone entirely.
 *
 * Each is tried in turn, and if none of them produces a sprint the reasons are
 * thrown rather than swallowed. An empty dropdown that cannot say whether the
 * project has no sprints or Jira refused the question is the failure mode this
 * whole product is supposed to not have — `issueMeta` puts the message on the
 * picker.
 */
export async function listSprints(settings: JiraSettings, notes: Record<string, string> = {}): Promise<JiraSprint[]> {
  const routes = [sprintsByPicker, sprintsByRapidView, sprintsByBoard]
  const problems: string[] = []

  for (const route of routes) {
    try {
      const sprints = await route(settings)
      if (sprints.length) {
        // Which route answered, when it was not the first one. Three endpoints
        // that can each be absent is exactly the situation where "it works now"
        // and "it works for the wrong reason" look identical.
        if (problems.length) notes.sprints = `Answered by ${route.name} — the routes before it: ${problems.join(' | ')}`
        return dedupe(sprints, sprint => String(sprint.id)).slice(0, SPRINT_LIMIT)
      }
      problems.push(`${route.name}: answered with no sprints`)
    } catch (error) {
      problems.push(`${route.name}: ${describeError(error)}`)
    }
  }

  throw new Error(problems.join(' | '))
}

interface SprintRow {
  id?: number
  name?: string
  stateKey?: string
  state?: string
  boardName?: string
}

/** Active first: that is where a bug filed today goes. */
const openFirst = (a: JiraSprint, b: JiraSprint): number => Number(b.state === 'active') - Number(a.state === 'active')

const toSprint = (row: SprintRow, board = ''): JiraSprint => ({
  id: row.id as number,
  name: row.name as string,
  // The picker spells it `stateKey`, in capitals, and omits it on some versions.
  state: (row.stateKey ?? row.state ?? 'active').toLowerCase(),
  board: row.boardName ?? board,
})

/**
 * The field's own picker. `suggestions` are the open sprints — the answer to
 * "which sprint does this go in" — and `allMatches` is everything else.
 */
async function sprintsByPicker(settings: JiraSettings): Promise<JiraSprint[]> {
  const answer = await (
    await client(settings)
  ).sendRequest<{ suggestions?: SprintRow[]; allMatches?: SprintRow[] }>(
    { url: '/rest/greenhopper/1.0/sprint/picker', method: 'GET', params: { query: '' } },
    undefined as never,
  )
  return [...(answer.suggestions ?? []), ...(answer.allMatches ?? [])]
    .filter(row => row.id && row.name)
    .map(row => toSprint(row))
}

/**
 * The older greenhopper pair: boards ("rapid views") first, then each board's
 * sprints. Historic sprints are asked for explicitly and left out.
 */
async function sprintsByRapidView(settings: JiraSettings): Promise<JiraSprint[]> {
  const jira = await client(settings)
  const boards = await jira.sendRequest<{ views?: { id?: number; name?: string; filter?: { query?: string } }[] }>(
    { url: '/rest/greenhopper/1.0/rapidviews/list', method: 'GET' },
    undefined as never,
  )

  // Every board on the instance comes back, so this narrows to the ones whose
  // filter mentions the project before asking each for its sprints — otherwise a
  // company's worth of boards is a company's worth of requests.
  const key = settings.projectKey.toUpperCase()
  const mine = (boards.views ?? []).filter(
    view =>
      !key || (view.filter?.query ?? '').toUpperCase().includes(key) || (view.name ?? '').toUpperCase().includes(key),
  )

  const sprints: JiraSprint[] = []
  for (const view of (mine.length ? mine : (boards.views ?? [])).slice(0, 10)) {
    if (!view.id) continue
    const page = await jira
      .sendRequest<{ sprints?: SprintRow[] }>(
        {
          url: `/rest/greenhopper/1.0/sprintquery/${view.id}`,
          method: 'GET',
          params: { includeFutureSprints: true, includeHistoricSprints: false },
        },
        undefined as never,
      )
      // A kanban board has no sprints and says so with a 400.
      .catch(() => null)
    for (const row of page?.sprints ?? []) {
      if (row.id && row.name) sprints.push(toSprint(row, view.name))
    }
  }
  return sprints.sort(openFirst)
}

/** The agile API path: Cloud, and any install where greenhopper is not served. */
async function sprintsByBoard(settings: JiraSettings): Promise<JiraSprint[]> {
  if (!settings.projectKey) return []
  const jira = await client(settings)

  const boards = await jira.sendRequest<{ values?: { id?: number; name?: string }[] }>(
    { url: '/rest/agile/1.0/board', method: 'GET', params: { projectKeyOrId: settings.projectKey, maxResults: 10 } },
    undefined as never,
  )

  const sprints: JiraSprint[] = []
  for (const board of boards.values ?? []) {
    if (!board.id) continue
    const page = await jira
      .sendRequest<{ values?: SprintRow[] }>(
        {
          url: `/rest/agile/1.0/board/${board.id}/sprint`,
          method: 'GET',
          params: { state: 'active,future', maxResults: 50 },
        },
        undefined as never,
      )
      .catch(() => null)
    for (const row of page?.values ?? []) {
      if (row.id && row.name) sprints.push(toSprint(row, board.name))
    }
  }
  return sprints.sort(openFirst)
}

/**
 * The "Tester" field, if this Jira has one.
 *
 * A user-picker custom field the team added, so it is found by name rather than
 * by a schema id the way the epic and sprint fields are — greenhopper's are
 * standard and this one is theirs. Cached per instance: field ids are assigned at
 * install and do not move.
 */
const testerFieldCache = new Map<string, string | null>()

async function testerField(settings: JiraSettings): Promise<string | null> {
  const cached = testerFieldCache.get(settings.baseUrl)
  if (cached !== undefined) return cached

  const fields = await (
    await client(settings)
  )
    .sendRequest<{ id?: string; name?: string; custom?: boolean }[]>(
      { url: '/rest/api/2/field', method: 'GET' },
      undefined as never,
    )
    .catch(error => {
      console.warn('[playbug] jira field list unavailable, tester cannot be set:', describeError(error))
      return [] as { id?: string; name?: string; custom?: boolean }[]
    })

  const field = fields.find(f => f.custom && f.name?.trim().toLowerCase() === 'tester')?.id ?? null
  testerFieldCache.set(settings.baseUrl, field)
  return field
}

/** Who tested it, in whichever field this Jira calls Tester. */
async function testerFields(settings: JiraSettings, tester?: string): Promise<Record<string, unknown>> {
  if (!tester) return {}
  const field = await testerField(settings)
  if (!field) {
    // Dropping one field beats losing the ticket it was attached to.
    console.warn('[playbug] this Jira has no Tester field; the ticket is filed without one')
    return {}
  }
  // A user picker takes the username, the same shape `assignee` does.
  return { [field]: { name: tester } }
}

export interface JiraEpic {
  key: string
  /** The Epic Name, which is what the Epic Link field shows and is picked by. */
  summary: string
}

/**
 * Epics to link to, from `/rest/greenhopper/1.0/epics` — the endpoint behind the
 * Epic Link field in Jira's own UI, so it offers exactly what that field offers
 * and already knows to hide the done ones.
 *
 * Its answer is grouped: `epicLists` is one list per project or board, each with
 * `epicNames` in it. Flattened here, because the panel has one dropdown.
 *
 * The JQL search below is the fallback. It is what Cloud needs (greenhopper is
 * gone there) and it finds epics by issue type, which works anywhere but returns
 * the epic's summary rather than its Epic Name — those differ often enough that
 * the picker endpoint is worth preferring.
 */
export async function listEpics(settings: JiraSettings, notes: Record<string, string> = {}): Promise<JiraEpic[]> {
  if (!settings.projectKey) return []

  let refused = ''
  const picker = await (
    await client(settings)
  )
    .sendRequest<{ epicLists?: EpicList[] }>(
      {
        url: '/rest/greenhopper/1.0/epics',
        method: 'GET',
        params: { searchQuery: '', projectKey: settings.projectKey, maxResults: 100, hideDone: true },
      },
      undefined as never,
    )
    .catch(error => {
      refused = describeError(error)
      return null
    })

  const offered = pickEpics(picker?.epicLists ?? [])
  if (offered.length) return offered

  // Falling back is not a failure, but it *is* a different list — epic issues
  // found by search, named by their summary — and somebody looking at a picker
  // full of the wrong names deserves to know which one they are looking at.
  notes.epics = `The Epic Link picker did not answer (${refused || 'it returned no epics'}), so these are epics found by search.`
  console.warn('[playbug]', notes.epics)
  return listEpicsByJql(settings)
}

export interface EpicList {
  /** "Suggestions", or a project or board name. */
  listDescriptor?: string
  epicNames?: { key?: string; name?: string; isDone?: boolean }[]
}

/**
 * The epics worth offering, out of the picker's grouped answer.
 *
 * "Suggestions" is the group the Epic Link field itself shows: this project's
 * epics, current and relevant. The other groups repeat those and add everything
 * else, so taking all of them offers the same epic two or three times.
 *
 * A preference rather than a filter — an instance that names its groups
 * differently should still get a list, not an empty dropdown.
 */
export function pickEpics(lists: EpicList[]): JiraEpic[] {
  const suggested = lists.filter(list => list.listDescriptor === 'Suggestions')
  const offered = (suggested.length ? suggested : lists)
    .flatMap(list => list.epicNames ?? [])
    .filter(epic => epic.key && !epic.isDone)
    .map(epic => ({ key: epic.key as string, summary: epic.name || (epic.key as string) }))
  return dedupe(offered, epic => epic.key)
}

const dedupe = <T>(items: T[], key: (item: T) => string): T[] => [
  ...new Map(items.map(item => [key(item), item])).values(),
]

async function listEpicsByJql(settings: JiraSettings): Promise<JiraEpic[]> {
  const result = await (
    await client(settings)
  ).sendRequest<{
    issues?: { key?: string; fields?: { summary?: string } }[]
  }>(
    {
      url: '/rest/api/2/search',
      method: 'GET',
      params: {
        jql: `project = "${jqlEscape(settings.projectKey)}" AND issuetype = Epic AND statusCategory != Done ORDER BY updated DESC`,
        maxResults: 100,
        fields: 'summary',
      },
    },
    undefined as never,
  )
  return (result.issues ?? [])
    .map(issue => ({ key: issue.key ?? '', summary: issue.fields?.summary ?? '' }))
    .filter(epic => epic.key)
}

/**
 * Jira wiki markup's two-column table. `|` ends a cell, so a value carrying one —
 * a URL with a query string, a console line — would silently split the row in two.
 */
function table(rows: Record<string, string>): string[] {
  return ['||Field||Value||', ...Object.entries(rows).map(([field, value]) => `|${field}|${cell(String(value))}|`)]
}

const cell = (value: string): string => value.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ')

/**
 * The line that separates what a person typed from what Playbug generated. Written
 * by `buildDescription` and read back by `noteFromDescription`, so the two cannot
 * drift apart — a changed wording here would otherwise turn every sync into
 * "the whole environment table is now the session's note".
 */
const SESSION_LINK = 'Full session — DOM replay, network, console, replay link: '

/**
 * The human half of a ticket's description, back out again.
 *
 * A description is the note somebody wrote followed by the block above, so a
 * description edited in Jira — which is where the team actually rewrites a bug
 * once they understand it — has to come back to the session or the inbox keeps
 * showing QA's first guess forever. Everything before the session link is theirs;
 * a description with no link at all (a ticket written in Jira and linked here
 * afterwards) is theirs in full.
 */
export function noteFromDescription(description: string): string {
  const cut = description.indexOf(SESSION_LINK)
  const note = (cut === -1 ? description : description.slice(0, cut)).trim()
  // What `buildDescription` writes when there was no note. Reading it back as a
  // note would put the words "_No additional notes._" on the session.
  return note === '_No additional notes._' ? '' : note.slice(0, 20_000)
}

const FAILED_ROWS = 10

/** What the ticket is told beyond the recording itself. */
export interface TicketContext {
  deployment?: Deployment | null
  /** Set when the service account files it, or the ticket names nobody who saw the bug. */
  reportedBy?: string
}

/**
 * Written for the developer who picks the ticket up: what to do, what should have
 * happened, what broke, and the session that has the rest. The recording stays in
 * Playbug; the ticket points at it.
 *
 * "Reproduce locally" opens the session page rather than a dev server: the ticket
 * cannot know the reader's port, and the page does.
 */
export function buildDescription(capsule: Capsule, dashboardUrl: string, context: TicketContext = {}): string {
  const env = capsule.environment
  const session = `${dashboardUrl}/c/${capsule.id}`
  const { environment, platform, browser, device, version, screen, locale } = describeEnvironment(
    env,
    context.deployment,
  )
  const lines = [
    capsule.note || '_No additional notes._',
    '',
    `${SESSION_LINK}${session}`,
    `[Reproduce locally|${session}?reproduce=1] · [Download HAR|${dashboardUrl}/api/capsules/${capsule.id}/har]`,
  ]
  const section = (title: string, body: string[]) => {
    if (body.length) lines.push('', `h3. ${title}`, ...body)
  }

  // What QA wrote is the steps. What the recorder saw stands in only when they wrote nothing.
  section(
    'Steps to reproduce',
    capsule.steps
      ? [capsule.steps]
      : capsule.actions
          .slice(0, 25)
          .map(action => `# {{${action.kind}}} ${action.target}${action.detail ? ` -> ${action.detail}` : ''}`),
  )
  section('Expected', capsule.expected ? [capsule.expected] : [])
  section('Actual', capsule.actual ? [capsule.actual] : [])
  section(
    'Wrong on the page',
    capsule.pointed.map(
      ({ selector, text, shouldBe }) =>
        `* {{${selector}}}${text ? ` says "${text}"` : ''}${shouldBe ? `, should be "${shouldBe}"` : ''}`,
    ),
  )

  const failed = capsule.exchanges.filter(exchange => exchange.failed || exchange.status >= 400)
  // The one QA ticked comes first: the first failure by the clock is often an ad blocker's.
  const isCulprit = (exchange: { id: string }) =>
    capsule.culprit?.kind === 'request' && capsule.culprit.ref === exchange.id
  failed.sort((a, b) => Number(isCulprit(b)) - Number(isCulprit(a)))
  section(
    'Failed requests',
    failed.length
      ? [
          '||Request||Status||Took||',
          ...failed
            .slice(0, FAILED_ROWS)
            .map(
              exchange =>
                `|${isCulprit(exchange) ? '(!) ' : ''}{{${cell(`${exchange.method} ${exchange.url}`)}}}|${
                  exchange.failed ? 'network failure' : exchange.status
                }|${Math.round(exchange.duration)} ms|`,
            ),
          ...(failed.length > FAILED_ROWS ? [`_…and ${failed.length - FAILED_ROWS} more._`] : []),
        ]
      : [],
  )

  const errors = capsule.logs.filter(log => log.level === 'error').slice(0, 5)
  // `{code}` inside a message would end the block early and spill the rest as markup.
  section(
    'Console errors',
    errors.length
      ? ['{code}', ...errors.map(entry => entry.text.slice(0, 1500).replaceAll('{code}', '{ code }')), '{code}']
      : [],
  )

  // Ordered the way a reader asks: where, on what, in which browser, on which
  // device, at which version of our own app.
  section(
    'Environment',
    table({
      Environment: environment,
      Platform: platform,
      Browser: browser,
      Device: device,
      Version: version === 'Unknown' ? 'Unknown build' : `{{${version}}}`,
      Screen: screen,
      Locale: locale,
      // The full address, not just the host in the row above: path and query are
      // what a reader retypes against their own dev server, and the query is
      // usually where the bug is.
      URL: `{{${env.url}}}`,
      ...describeSession(capsule),
      ...(context.reportedBy ? { 'Reported by': `${context.reportedBy} via Playbug` } : {}),
    }),
  )

  // Where the session actually went, which is not the same as where it ended.
  // `environment.url` is whichever page built the capsule — the last one.
  const journey = describeJourney(capsule.actions)
  section(
    'Pages visited',
    journey.length > 1
      ? [
          ...journey.slice(0, 25).map(page => `# {{${page}}}`),
          ...(journey.length > 25 ? [`_…and ${journey.length - 25} more._`] : []),
        ]
      : [],
  )

  if (capsule.redacted.length) {
    lines.push(
      '',
      `_Credentials stripped at capture: ${capsule.redacted.join(', ')}. Replay may need you to re-authenticate._`,
    )
  }
  return lines.join('\n')
}

export interface TicketChoices {
  /**
   * The labels the person filing it picked. Present and empty means "no labels" —
   * a ticket must not come back carrying labels nobody asked for, so this is
   * honoured exactly as sent. Absent (the dashboard's one-click file, which has
   * no picker) falls back to the session's own tags, which a person typed there.
   *
   * `SESSION_LABEL` is not one of these and is always added: it is the tool's own
   * marker rather than somebody's choice.
   */
  labels?: string[]
  epicKey?: string
  sprintId?: number
  /** Usernames, from the members list the panel offers. */
  assignee?: string
  tester?: string
  components?: string[]
  /** Whatever else this Jira requires, by field id, already in the shape Jira wants. */
  fields?: Record<string, unknown>
}

/**
 * Create screens are per-project and per-issue-type, so a field Jira is perfectly
 * happy with on one project is a 400 on the next — the reporter (needs "Modify
 * Reporter"), an epic link, the team's own Tester field. Which ones it refused are
 * named in the 400 body, so drop exactly those and file it again: a ticket missing
 * an epic link is still the bug report somebody was trying to send, and losing the
 * whole thing over the name on it is the wrong trade.
 *
 * One retry, not a loop — Jira names every field it refused in one response.
 *
 * `project`, `issuetype` and `summary` are never dropped: a retry without them
 * either cannot succeed or files noise, and both are worse than the error.
 */
const UNDROPPABLE = new Set(['project', 'issuetype', 'summary'])

type CreateFields = Parameters<Version2Client['issues']['createIssue']>[0]['fields']

async function createIssueDroppingRefused(jira: Version2Client, fields: CreateFields) {
  return jira.issues.createIssue({ fields }).catch((error: unknown) => {
    const refused = refusedFields(error).filter(field => field in fields && !UNDROPPABLE.has(field))
    if (!refused.length) throw error
    console.warn(`[playbug] jira refused ${refused.join(', ')} — filed without: ${describeError(error)}`)
    const kept = Object.entries(fields).filter(([field]) => !refused.includes(field))
    return jira.issues.createIssue({ fields: Object.fromEntries(kept) as CreateFields })
  })
}

/** The ticket as Jira will be asked to make it, which is also what the preview shows. */
export async function draftIssue(
  settings: JiraSettings,
  capsule: Capsule,
  dashboardUrl: string,
  choices: TicketChoices = {},
  context: TicketContext = {},
): Promise<CreateFields> {
  const priority = settings.priorityMap[capsule.severity]
  // The session label is always added, on top of whatever was picked: it is the
  // only handle in Jira on "this ticket came from a recording".
  const labels = [...new Set([SESSION_LABEL, ...(choices.labels ?? capsule.tags).map(toLabel).filter(Boolean)])]
  const components = choices.components ?? settings.components
  return {
    // The project's defaults first, so anything chosen for this ticket wins over them.
    ...settings.fieldDefaults,
    ...choices.fields,
    project: { key: settings.projectKey },
    issuetype: { name: settings.issueType },
    summary: capsule.title.slice(0, 250),
    description: buildDescription(capsule, dashboardUrl, context),
    ...(priority ? { priority: { name: priority } } : {}),
    labels,
    ...(components.length ? { components: components.map(name => ({ name })) } : {}),
    ...(choices.assignee ? { assignee: { name: choices.assignee } } : {}),
    ...(await epicFields(settings, choices.epicKey)),
    ...(await sprintFields(settings, choices.sprintId)),
    ...(await testerFields(settings, choices.tester)),
  } as CreateFields
}

export async function createIssue(
  settings: JiraSettings,
  capsule: Capsule,
  dashboardUrl: string,
  choices: TicketChoices = {},
  context: TicketContext = {},
): Promise<JiraIssueRef> {
  const jira = await client(settings)
  const fields = await draftIssue(settings, capsule, dashboardUrl, choices, context)
  // Jira defaults the reporter to whoever is asking, but only when the project's
  // create screen carries the field. Only for a person: `reportedBy` is what says
  // the service account is filing for somebody.
  const reporter = settings.authMode === 'pat' && !context.reportedBy ? await identify(settings) : null

  const issue = await createIssueDroppingRefused(jira, {
    ...fields,
    ...(reporter ? { reporter: { name: reporter.name } } : {}),
  })
  const key = issue.key as string

  // Best-effort extras: a ticket without them is still useful.
  await linkSession(settings, key, capsule, dashboardUrl)
  // The pictures and nothing else: the session is a link away, on a server that keeps it.
  // One call each, because one screenshot Jira refuses fails the whole request it rides in.
  for (const file of shotAttachments(capsule)) {
    await jira.issueAttachments
      .addAttachment({ issueIdOrKey: key, attachment: [file] })
      .catch((error: unknown) =>
        console.warn(`[playbug] jira ${key}: ${file.filename} rejected:`, describeError(error)),
      )
  }

  return {
    key,
    url: `${settings.baseUrl.replace(/\/$/, '')}/browse/${key}`,
    assignee: choices.assignee,
    syncedAt: Date.now(),
  }
}

/** The session under the ticket's own "links", where Jira shows it without opening the description. */
export async function linkSession(
  settings: JiraSettings,
  key: string,
  capsule: Pick<Capsule, 'id' | 'title'>,
  dashboardUrl: string,
): Promise<void> {
  try {
    await (
      await client(settings)
    ).issueRemoteLinks.createOrUpdateRemoteIssueLink({
      issueIdOrKey: key,
      object: { url: `${dashboardUrl}/c/${capsule.id}`, title: `Playbug session — ${capsule.title}` },
    })
  } catch (error) {
    console.warn(`[playbug] jira ${key}: session link not attached:`, describeError(error))
  }
}

/**
 * The ticket an earlier attempt may already have made. Jira can create an issue and
 * then lose the answer on the way back; filing again without asking makes a second one.
 * The session's id is in the description's link, as a word of its own.
 */
export async function findFiled(settings: JiraSettings, capsuleId: string): Promise<JiraIssueRef | null> {
  const { issues } = await searchIssues(settings, {
    jql: `project = "${jqlEscape(settings.projectKey)}" AND labels = "${SESSION_LABEL}" AND text ~ "${jqlEscape(capsuleId)}" ORDER BY created ASC`,
    limit: 5,
  })
  const found = issues[0]
  return found ? { key: found.key, url: found.url, status: found.status, syncedAt: Date.now() } : null
}

/** Open tickets that read like this title, for the "is it already filed?" check. */
export async function similarIssues(settings: JiraSettings, title: string): Promise<JiraIssue[]> {
  // JQL's text search has operators of its own, and a title is not a query.
  const words = title
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(word => word.length > 2)
    .slice(0, 8)
  if (words.length < 2) return []
  const { issues } = await searchIssues(settings, {
    jql: `project = "${jqlEscape(settings.projectKey)}" AND statusCategory != Done AND summary ~ "${jqlEscape(words.join(' '))}" ORDER BY updated DESC`,
    limit: 5,
  })
  return issues
}

export interface RequiredField {
  id: string
  name: string
  /** `option`, `array`, `string`, `number`, `date`, `user`: what kind of input asks for it. */
  type: string
  options: { id: string; name: string }[]
}

type Attachment = Exclude<Parameters<Version2Client['issueAttachments']['addAttachment']>[0]['attachment'], unknown[]>

/**
 * The screenshots QA dragged a box around. They are the part a triager reads
 * first — the session page is a click away and the ticket is not — so they ride
 * in the issue itself rather than only in the capsule.
 */
export function shotAttachments(capsule: Capsule): Attachment[] {
  const files: Attachment[] = []
  capsule.shots.forEach((shot, index) => {
    // The extension picks whichever format survived the upload, so the type is
    // read back off the data URL rather than assumed.
    const match = /^data:(image\/[\w.+-]+);base64,(.+)$/s.exec(shot.image)
    if (!match) return
    const mimeType = match[1] as string
    const extension = mimeType.slice('image/'.length).split('+')[0]
    files.push({
      filename: `playbug-${capsule.id}-${index + 1}.${extension}`,
      mimeType,
      file: Buffer.from(match[2] as string, 'base64'),
    })
  })
  return files
}

/** On every ticket filed from a session, so "which of these came from a recording" is a JQL query. */
export const SESSION_LABEL = 'playbug-session'
/** What version 1 put on its tickets. They are still in Jira, and this is how the import finds them. */
export const V1_SESSION_LABEL = 'koala-session'

/**
 * A Jira priority read back onto a session's severity, through the same
 * `priorityMap` that put it there.
 *
 * Compared case-insensitively because the map is typed by hand in Settings, and
 * "high" not matching "High" would silently stop half the sync. Unknown to the
 * map means unknown: the session keeps the severity it has rather than being
 * quietly demoted to the default, which is the failure that looks like working.
 */
export function severityFromPriority(settings: JiraSettings, priority?: string): Severity | undefined {
  if (!priority) return undefined
  const wanted = priority.toLowerCase()
  const found = Object.entries(settings.priorityMap).find(([, name]) => name.toLowerCase() === wanted)?.[0]
  // `priorityMap` is a record of strings, so nothing stops a settings file naming
  // a key that is not a severity. Writing one would put a value in the column
  // that the schema refuses on the way back out — a session that vanishes from
  // the inbox rather than an error.
  return severities.includes(found as Severity) ? (found as Severity) : undefined
}

/**
 * A ticket's labels read back onto a session's tags.
 *
 * `SESSION_LABEL` and version 1's are dropped: they are Playbug's own marker, not something
 * anybody chose, and syncing one back would give every filed session a "playbug-session"
 * tag that says nothing. Clipped to the 40 characters the capsule schema allows
 * a tag — Jira permits 255, and a longer one would fail the parse on read.
 */
export function tagsFromLabels(labels?: string[]): string[] | undefined {
  return labels?.filter(label => label !== SESSION_LABEL && label !== V1_SESSION_LABEL).map(label => label.slice(0, 40))
}

export interface JiraIssue {
  key: string
  url: string
  summary: string
  status: string
  /** to-do | in-progress | done, from Jira's own status category. */
  category: string
  priority?: string
  assignee?: string
  reporter?: string
  type?: string
  labels: string[]
  created?: string
  updated?: string
}

export interface IssueQuery {
  search?: string
  /**
   * Keys that already have a session recorded against them. Applied as JQL so
   * "no reproduction" pages correctly — filtering the current page client-side
   * gave three rows on one page and eleven on the next, and hid any linked issue
   * that happened to fall outside the page you were looking at.
   */
  reproduction?: { mode: 'present' | 'missing'; keys: string[] }
  /** Raw JQL, replacing the generated query entirely. */
  jql?: string
  status?: string[]
  priority?: string[]
  assignee?: string
  label?: string
  issueType?: string
  sort?: string
  direction?: 'ASC' | 'DESC'
  limit?: number
  startAt?: number
}

/** Only fields Jira can actually order by, so a bad value cannot break the query. */
const SORTABLE = new Set(['updated', 'created', 'priority', 'status', 'key', 'assignee', 'summary'])

/** JQL string literals are quoted; a stray quote would break the query or worse. */
export const jqlEscape = (value: string): string => value.replace(/["\\]/g, '\\$&')

const inClause = (field: string, values: string[]): string =>
  `${field} in (${values.map(value => `"${jqlEscape(value)}"`).join(', ')})`

export function buildJql(settings: JiraSettings, query: IssueQuery): string {
  if (query.jql?.trim()) return query.jql.trim()

  const clauses = [`project = "${jqlEscape(settings.projectKey)}"`]

  const type = query.issueType ?? settings.issueType
  // "any" is how the UI asks for every type, since JQL has no such keyword.
  if (type && type !== 'any') clauses.push(`issuetype = "${jqlEscape(type)}"`)

  if (query.status?.length) clauses.push(inClause('status', query.status))
  if (query.priority?.length) clauses.push(inClause('priority', query.priority))
  if (query.assignee) {
    clauses.push(query.assignee === 'unassigned' ? 'assignee is EMPTY' : `assignee = "${jqlEscape(query.assignee)}"`)
  }
  if (query.label) clauses.push(`labels = "${jqlEscape(query.label)}"`)
  if (query.search?.trim()) clauses.push(`text ~ "${jqlEscape(query.search.trim())}"`)
  // An empty key list is handled by the caller: `key in ()` is not valid JQL, and
  // with nothing linked "has a session" has no answer to ask Jira for.
  if (query.reproduction?.keys.length) {
    const { mode, keys } = query.reproduction
    clauses.push(mode === 'present' ? inClause('key', keys) : inClause('key', keys).replace(' in (', ' not in ('))
  }

  const sort = query.sort && SORTABLE.has(query.sort) ? query.sort : 'updated'
  const direction = query.direction === 'ASC' ? 'ASC' : 'DESC'
  return `${clauses.join(' AND ')} ORDER BY ${sort} ${direction}`
}

/**
 * Jira Server and Data Center serve `/search`; the `/search/jql` replacement is
 * Cloud-only and 404s here. Same lesson as `/project/search`.
 */
export async function searchIssues(
  settings: JiraSettings,
  query: IssueQuery = {},
): Promise<{ issues: JiraIssue[]; total: number; jql: string }> {
  const jql = buildJql(settings, query)
  const base = settings.baseUrl.replace(/\/$/, '')

  const result = await (
    await client(settings)
  ).sendRequest<{
    total?: number
    issues?: {
      key?: string
      fields?: {
        summary?: string
        status?: { name?: string; statusCategory?: { key?: string } }
        priority?: { name?: string }
        assignee?: { displayName?: string }
        reporter?: { displayName?: string }
        issuetype?: { name?: string }
        labels?: string[]
        created?: string
        updated?: string
      }
    }[]
  }>(
    {
      url: '/rest/api/2/search',
      method: 'GET',
      params: {
        jql,
        maxResults: Math.min(query.limit ?? 50, 100),
        startAt: query.startAt ?? 0,
        fields: 'summary,status,priority,assignee,reporter,issuetype,labels,created,updated',
      },
    },
    undefined as never,
  )

  const issues = (result.issues ?? []).map(issue => {
    const f = issue.fields ?? {}
    return {
      key: issue.key ?? '',
      url: `${base}/browse/${issue.key}`,
      summary: f.summary ?? '',
      status: f.status?.name ?? 'Unknown',
      category: f.status?.statusCategory?.key ?? 'undefined',
      priority: f.priority?.name,
      assignee: f.assignee?.displayName,
      reporter: f.reporter?.displayName,
      type: f.issuetype?.name,
      labels: f.labels ?? [],
      created: f.created,
      updated: f.updated,
    }
  })

  return { issues, total: result.total ?? issues.length, jql }
}

/** One page of keys is 100; a project big enough to need 20 of them gets "2000+". */
const KEY_PAGE = 100
const KEY_PAGE_LIMIT = 20

const keyCache = new Map<string, { at: number; keys: string[]; capped: boolean }>()
const KEY_CACHE_MS = 30_000

/**
 * Every key matching a query, not just the page on screen. "417 of these have no
 * reproduction" is the number worth quoting in a release meeting, and it cannot
 * be computed from 50 rows.
 *
 * Keys only, so a page is a few KB, and cached briefly: paging and filtering
 * would otherwise re-walk the whole backlog on every keystroke.
 */
export async function searchKeys(
  settings: JiraSettings,
  query: IssueQuery = {},
): Promise<{ keys: string[]; capped: boolean }> {
  const jql = buildJql(settings, query)
  const cached = keyCache.get(jql)
  if (cached && Date.now() - cached.at < KEY_CACHE_MS) return { keys: cached.keys, capped: cached.capped }

  const api = await client(settings)
  const keys: string[] = []
  let capped = false
  for (let page = 0; page < KEY_PAGE_LIMIT; page++) {
    const result = await api.sendRequest<{ total?: number; issues?: { key?: string }[] }>(
      {
        url: '/rest/api/2/search',
        method: 'GET',
        params: { jql, maxResults: KEY_PAGE, startAt: page * KEY_PAGE, fields: 'key' },
      },
      undefined as never,
    )
    for (const issue of result.issues ?? []) if (issue.key) keys.push(issue.key)
    if ((result.issues?.length ?? 0) < KEY_PAGE) break
    if (page === KEY_PAGE_LIMIT - 1) capped = true
  }

  keyCache.set(jql, { at: Date.now(), keys, capped })
  return { keys, capped }
}

export interface IssueInput {
  summary: string
  description?: string
  issueType?: string
  priority?: string
  labels?: string[]
  assignee?: string
  /** Key of the epic this belongs under, from `listEpics`. */
  epicKey?: string
  /** Id of the sprint it goes into, from `listSprints`. */
  sprintId?: number
  /** Username for the team's own Tester field, when this Jira has one. */
  tester?: string
}

/** Jira refuses a label with whitespace in it, and silently truncates nothing — it 400s the create. */
export const toLabel = (label: string): string => label.trim().replace(/\s+/g, '-')

export async function createStandaloneIssue(settings: JiraSettings, input: IssueInput): Promise<JiraIssueRef> {
  const labels = (input.labels ?? []).map(toLabel).filter(Boolean)
  const issue = await createIssueDroppingRefused(await client(settings), {
    project: { key: settings.projectKey },
    issuetype: { name: input.issueType || settings.issueType },
    summary: input.summary.slice(0, 250),
    ...(input.description ? { description: input.description } : {}),
    ...(input.priority ? { priority: { name: input.priority } } : {}),
    ...(labels.length ? { labels } : {}),
    ...(input.assignee ? { assignee: { name: input.assignee } } : {}),
    ...(await epicFields(settings, input.epicKey)),
    ...(await sprintFields(settings, input.sprintId)),
    ...(await testerFields(settings, input.tester)),
  })
  const key = issue.key as string
  return { key, url: `${settings.baseUrl.replace(/\/$/, '')}/browse/${key}`, syncedAt: Date.now() }
}

export async function updateIssue(settings: JiraSettings, key: string, input: Partial<IssueInput>): Promise<void> {
  const fields: Record<string, unknown> = {}
  if (input.summary !== undefined) fields.summary = input.summary.slice(0, 250)
  if (input.description !== undefined) fields.description = input.description
  if (input.priority !== undefined) fields.priority = { name: input.priority }
  if (input.labels !== undefined) fields.labels = input.labels.map(toLabel).filter(Boolean)
  // An explicit empty string means unassign, which Jira spells as a null name.
  if (input.assignee !== undefined) fields.assignee = input.assignee ? { name: input.assignee } : null
  if (input.epicKey) Object.assign(fields, await epicFields(settings, input.epicKey))
  if (input.sprintId) Object.assign(fields, await sprintFields(settings, input.sprintId))
  if (input.tester) Object.assign(fields, await testerFields(settings, input.tester))
  if (!Object.keys(fields).length) return

  await withGoneCheck(key, async () => (await client(settings)).issues.editIssue({ issueIdOrKey: key, fields }))
}

export async function deleteIssue(settings: JiraSettings, key: string): Promise<void> {
  await withGoneCheck(key, async () => (await client(settings)).issues.deleteIssue({ issueIdOrKey: key }))
}

/**
 * Display name and email for a username.
 *
 * `sendRequest` rather than a helper: `/user?username=` is the Server/Data
 * Center shape, and jira.js' `users.getUser` targets Cloud's `accountId`. Used
 * for the Teams mention, so a Jira that hides emails — Cloud's GDPR default —
 * gives a name and no id, and the caller degrades to plain text.
 */
export async function lookupUser(
  settings: JiraSettings,
  username: string,
): Promise<{ displayName: string; email?: string } | null> {
  const user = await (
    await client(settings)
  ).sendRequest<{ displayName?: string; emailAddress?: string }>(
    { url: `/rest/api/2/user?username=${encodeURIComponent(username)}`, method: 'GET' },
    undefined as never,
  )
  if (!user) return null
  return { displayName: user.displayName ?? username, email: user.emailAddress || undefined }
}

export interface Transition {
  id: string
  name: string
  to: string
}

export async function listTransitions(settings: JiraSettings, key: string): Promise<Transition[]> {
  const result = await withGoneCheck(key, async () =>
    (await client(settings)).sendRequest<{ transitions?: { id?: string; name?: string; to?: { name?: string } }[] }>(
      { url: `/rest/api/2/issue/${encodeURIComponent(key)}/transitions`, method: 'GET' },
      undefined as never,
    ),
  )
  return (result.transitions ?? []).map(t => ({ id: t.id ?? '', name: t.name ?? '', to: t.to?.name ?? '' }))
}

export async function transitionIssue(settings: JiraSettings, key: string, transitionId: string): Promise<void> {
  await withGoneCheck(key, async () =>
    (await client(settings)).issues.doTransition({ issueIdOrKey: key, transition: { id: transitionId } }),
  )
}

/**
 * Priorities, statuses, people, labels, epics and sprints — everything the filter
 * and edit controls offer.
 *
 * Every list is fetched independently and a failure in one is not a failure of
 * the form: the others still populate. But a list that came back empty because
 * Jira refused the question is *not* the same as a project with nothing in it,
 * and only one of those is worth changing what you do about. So each reason is
 * kept and travels with the answer, and the picker says it.
 */
export interface JiraMetaResult {
  priorities: string[]
  statuses: string[]
  issueTypes: string[]
  assignees: { name: string; displayName: string }[]
  labels: string[]
  epics: JiraEpic[]
  sprints: JiraSprint[]
  /** Per-list failures, keyed by list. Absent keys mean the list is simply empty. */
  errors: Record<string, string>
}

export interface JiraPerson {
  /** What an assignee or user-picker field wants: the username, not the display name. */
  name: string
  displayName: string
}

/**
 * People an issue in this project can be assigned to, matching what is typed.
 *
 * A search and not a list, because the list cannot be had: Jira Server caps this
 * endpoint at one page and ignores `startAt`, so a blank query is the first hundred
 * names of the directory, alphabetically, and usually not the person wanted. It
 * does honour the term, which is `username` there and `query` on Cloud. Cloud
 * refuses `username` outright, so only the one that applies is sent.
 */
export async function searchPeople(settings: JiraSettings, query = ''): Promise<JiraPerson[]> {
  const term = query.trim()
  const rows = await (
    await client(settings)
  ).sendRequest<{ name?: string; displayName?: string }[]>(
    {
      url: '/rest/api/2/user/assignable/search',
      method: 'GET',
      params: {
        project: settings.projectKey,
        maxResults: 50,
        ...(term ? { [settings.authMode === 'basic' ? 'query' : 'username']: term } : {}),
      },
    },
    undefined as never,
  )
  if (!Array.isArray(rows)) return []
  return rows
    .filter(user => user.name)
    .map(user => ({ name: user.name as string, displayName: user.displayName ?? (user.name as string) }))
}

export async function issueMeta(settings: JiraSettings): Promise<JiraMetaResult> {
  const jira = await client(settings)
  const project = encodeURIComponent(settings.projectKey)

  const errors: Record<string, string> = {}
  /** Records why a list is empty instead of letting it look like an empty project. */
  const orNone =
    <T>(list: string, fallback: T) =>
    (error: unknown) => {
      errors[list] = describeError(error)
      console.warn(`[playbug] jira ${list} unavailable:`, errors[list])
      return fallback
    }

  const [priorities, statuses, assignees, issueTypes, labels, epics, sprints] = await Promise.all([
    jira
      .sendRequest<{ name?: string }[]>({ url: '/rest/api/2/priority', method: 'GET' }, undefined as never)
      .then(list => list.map(p => p.name ?? '').filter(Boolean))
      .catch(orNone('priorities', [] as string[])),
    jira
      .sendRequest<{ name?: string; statuses?: { name?: string }[] }[]>(
        { url: `/rest/api/2/project/${project}/statuses`, method: 'GET' },
        undefined as never,
      )
      .then(list => [...new Set(list.flatMap(t => (t.statuses ?? []).map(s => s.name ?? '')))].filter(Boolean))
      .catch(orNone('statuses', [] as string[])),
    searchPeople(settings).catch(orNone('assignees', [] as JiraPerson[])),
    projectIssueTypes(settings)
      .then(types => types.map(t => t.name))
      .catch(orNone('issueTypes', [] as string[])),
    // Each of these is a picker's options, and a picker with no options is worth
    // less than the ticket not being filed — so one endpoint being unavailable
    // degrades that control rather than failing the whole form.
    listLabels(settings).catch(orNone('labels', [] as string[])),
    listEpics(settings, errors).catch(orNone('epics', [] as JiraEpic[])),
    listSprints(settings, errors).catch(orNone('sprints', [] as JiraSprint[])),
  ])

  return { priorities, statuses, issueTypes, assignees, labels, epics, sprints, errors }
}

/** Turns Jira's 404 into something the UI can act on rather than a raw 502. */
async function withGoneCheck<T>(key: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if ((error as { response?: { status?: number } }).response?.status === 404) throw new IssueGoneError(key)
    throw error
  }
}

/**
 * The issue as Jira has it now — used both to confirm one exists before a session
 * is linked to it, and to re-read a linked one on sync.
 *
 * `name` for the assignee, not `displayName`: it is what JQL and the pickers use,
 * and storing the pretty version would make the inbox filter miss.
 */
export async function getIssueRef(settings: JiraSettings, key: string): Promise<JiraIssueRef> {
  const issue = await withGoneCheck(key, async () =>
    (await client(settings)).issues.getIssue({
      issueIdOrKey: key,
      fields: ['summary', 'status', 'assignee', 'description', 'priority', 'labels'],
    }),
  )
  const description = typeof issue.fields?.description === 'string' ? issue.fields.description : ''
  return {
    key: issue.key as string,
    url: `${settings.baseUrl.replace(/\/$/, '')}/browse/${issue.key}`,
    status: issue.fields?.status?.name,
    assignee: issue.fields?.assignee?.name ?? undefined,
    // One field on a request this already makes, and without it a ticket renamed
    // in Jira left the session it was filed from named the old thing forever.
    summary: issue.fields?.summary ?? undefined,
    // Same request again, and the same reason — a description rewritten in Jira
    // left the session showing what QA typed while the page was still broken.
    // `undefined` rather than `''` when Jira returned nothing: the sync must not
    // read a field it could not see as "the note was cleared" and wipe it.
    note: description ? noteFromDescription(description) : undefined,
    // Priority and labels, for the same reason and on the same request: a bug
    // re-prioritised or re-labelled in triage is re-prioritised everywhere, or
    // the inbox's own severity filter answers with yesterday's triage.
    priority: issue.fields?.priority?.name ?? undefined,
    labels: issue.fields?.labels ?? undefined,
    syncedAt: Date.now(),
  }
}

export class IssueGoneError extends Error {
  constructor(readonly key: string) {
    super(`${key} no longer exists in Jira`)
    this.name = 'IssueGoneError'
  }
}

export async function addComment(settings: JiraSettings, key: string, body: string): Promise<void> {
  // jira.js names the v2 comment text field `comment`, not `body`.
  await (await client(settings)).issueComments.addComment({ issueIdOrKey: key, comment: body })
}

/**
 * Whether trying again later could work. Jira saying no to what it was sent is an
 * answer; Jira being down, slow, or behind a broken proxy is not.
 */
export function isTemporary(error: unknown): boolean {
  if (error instanceof JiraConfigError || error instanceof IssueGoneError) return false
  const status = (error as { response?: { status?: number } }).response?.status
  return status === undefined ? isTransportFailure(error) : status === 429 || status >= 500
}

/**
 * Which fields Jira named in a 400, from `errors` in the body. Jira reports every
 * one it refused in a single response, so this is the whole list.
 */
function refusedFields(error: unknown): string[] {
  const data = (error as { response?: { data?: unknown } }).response?.data
  const errors = (data as { errors?: unknown } | undefined)?.errors
  return errors && typeof errors === 'object' ? Object.keys(errors) : []
}

/**
 * Exported because every route that talks to Jira answers with this. axios' own
 * message for the failure that matters most here is "Request failed with status
 * code 400" and nothing else — the reason, and the field it is about, are in the
 * body Jira sent, and a ticket that will not file is unfixable without them.
 */
export function describeError(error: unknown): string {
  const err = error as {
    response?: { status?: number; data?: unknown }
    message?: string
    cause?: { code?: string; message?: string }
  }
  if (err.response?.status === 401) return 'Authentication rejected — check email and API token.'
  if (err.response?.status === 403) return 'Authenticated, but not permitted. Check project permissions.'
  if (err.response?.status === 404) return 'Not found — check the base URL.'
  const detail = jiraDetail(err.response?.data)
  if (detail) return detail
  // A failure below HTTP keeps its reason in `cause`: `fetch` says only "fetch
  // failed", and the socket error that explains it — a refused connection, a
  // certificate this container does not trust — is one level down.
  const cause = err.cause?.code ?? err.cause?.message
  if (!err.response && cause && err.message && !err.message.includes(cause)) return `${err.message}: ${cause}`
  return err.message || String(error)
}

/** Jira's error body: `errorMessages` for the request, `errors` keyed by field. */
function jiraDetail(data: unknown): string {
  if (!data || typeof data !== 'object') return ''
  const { errorMessages, errors } = data as { errorMessages?: unknown; errors?: unknown }
  return [
    ...(Array.isArray(errorMessages) ? errorMessages : []),
    ...(errors && typeof errors === 'object' ? Object.entries(errors).map(([f, m]) => `${f}: ${m}`) : []),
  ]
    .map(String)
    .filter(Boolean)
    .join('; ')
}
