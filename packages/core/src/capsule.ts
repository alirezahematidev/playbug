import { z } from 'zod'
import type { Deployment } from './sites.js'

/** One request/response pair, captured by the agent's network interceptor. */
export const exchangeSchema = z.object({
  id: z.string(),
  /** ms since recording started */
  t: z.number(),
  method: z.string(),
  url: z.string(),
  status: z.number(),
  statusText: z.string().optional(),
  reqHeaders: z.record(z.string(), z.string()),
  resHeaders: z.record(z.string(), z.string()),
  reqBody: z.string().optional(),
  resBody: z.string().optional(),
  /** Body dropped for exceeding the size cap. */
  truncated: z.boolean().optional(),
  duration: z.number(),
  /** Network-level failure rather than an HTTP status. */
  failed: z.boolean().optional(),
  initiator: z.enum(['fetch', 'xhr']).default('fetch'),
})

export const logEntrySchema = z.object({
  t: z.number(),
  level: z.enum(['log', 'info', 'warn', 'error', 'debug']),
  text: z.string(),
  stack: z.string().optional(),
})

export const actionEntrySchema = z.object({
  t: z.number(),
  kind: z.enum(['click', 'input', 'submit', 'route', 'key', 'scroll', 'note']),
  target: z.string(),
  detail: z.string().optional(),
  /** Which one, when several elements on the page read the same: a list with an "Add" on every row. */
  nth: z.number().int().min(0).optional(),
})

/**
 * A cropped screenshot QA dragged a box around. Cropping happens in the service
 * worker, so the pixels outside the box never exist anywhere.
 */
export const shotSchema = z.object({
  /** Two shots of the same screen at the same moment are otherwise identical. */
  id: z.string().max(64),
  /** ms since recording started, or since the panel opened when not recording. */
  t: z.number().default(0),
  /** WebP data URL — PNG on a browser that cannot encode one. Any format the
   * dashboard's <img> can read is valid here; the extension picks the one that
   * survives the upload. */
  image: z.string().max(8_000_000),
  w: z.number(),
  h: z.number(),
})

/**
 * One frame on a WebSocket or an EventSource. `c` is the connection it arrived
 * on, so two sockets open on the same url replay as themselves rather than as
 * one interleaved stream. `open`/`close`/`error` are the connection's own
 * lifecycle — an app that reconnects on a close code needs the close as much as
 * the messages.
 */
export const streamFrameSchema = z.object({
  /** ms since recording started */
  t: z.number(),
  /** Connection id, unique within the capsule. */
  c: z.string().max(32),
  transport: z.enum(['websocket', 'eventsource']),
  url: z.string().max(2000),
  kind: z.enum(['open', 'in', 'out', 'close', 'error']),
  /** SSE named event. Absent for a plain `message`. */
  event: z.string().max(120).optional(),
  data: z.string().optional(),
  /** WebSocket close code, so reconnect logic replays down the same branch. */
  code: z.number().optional(),
  /** Data dropped: binary, or past the per-frame cap. */
  truncated: z.boolean().optional(),
})

/**
 * A transport the interceptor cannot see. `@mswjs/interceptors` covers fetch and
 * XHR and nothing else. WebSockets and EventSource are recorded separately (see
 * `frames`); a page served by its own service worker is not, because its
 * requests are answered before they ever reach our patch. Listed so nobody
 * spends an afternoon debugging a replay that was never going to be complete.
 *
 * `websocket` and `eventsource` are still in the enum: capsules recorded before
 * frames existed carry them, and their sessions still have to render.
 */
export const untrackedSchema = z.object({
  kind: z.enum(['websocket', 'eventsource', 'serviceworker']),
  url: z.string().max(2000).default(''),
  count: z.number().default(1),
})

/**
 * A request the page made that nobody recorded — seen through
 * `PerformanceObserver`, not through the interceptor.
 *
 * This is what a report carries when QA took a screenshot and never pressed
 * Record: the browser keeps a resource timeline for every page whether or not
 * anything is patched, so the *list* of calls, their status and their timing are
 * free. The bodies are not there and never can be, which is exactly why these
 * are their own array and not thin `exchanges` — an entry here can never be
 * replayed, and a capsule must not look replayable because of one.
 */
export const observedSchema = z.object({
  /** ms relative to the recording, so a call from before it is negative. */
  t: z.number(),
  url: z.string().max(2000),
  status: z.number().optional(),
  duration: z.number().default(0),
  /** Bytes over the wire. 0 for a cached response, which is worth seeing. */
  size: z.number().optional(),
  initiator: z.enum(['fetch', 'xhr']).default('fetch'),
})

export const environmentSchema = z.object({
  url: z.string(),
  route: z.string(),
  build: z.string().optional(),
  release: z.string().optional(),
  viewport: z.object({ w: z.number(), h: z.number(), dpr: z.number() }),
  userAgent: z.string(),
  platform: z.string().optional(),
  language: z.string().optional(),
  timezone: z.string().optional(),
  /** Build id, flags and experiments the project asked the agent to read, by name. */
  flags: z.record(z.string().max(120), z.string().max(500)).optional(),
  /** The network QA throttled the session to, so a replay runs under the same one. */
  network: z.object({ name: z.string().max(40), latencyMs: z.number(), kbps: z.number() }).optional(),
})

/** The one failure QA says *is* the bug, out of everything that went wrong around it. */
export const culpritSchema = z.object({
  kind: z.enum(['request', 'console']),
  /** The exchange's id, or the log entry's index. */
  ref: z.string().max(64),
  label: z.string().max(500).default(''),
})

/** An element QA pointed at and said "this is wrong". */
export const pointedSchema = z.object({
  t: z.number().default(0),
  selector: z.string().max(1000),
  /** rrweb's id for it, so replay can highlight it. Absent when the DOM was not being recorded. */
  nodeId: z.number().optional(),
  text: z.string().max(500).default(''),
  box: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }),
  shouldBe: z.string().max(500).optional(),
})

export const severities = ['blocker', 'major', 'minor', 'trivial'] as const
export const statuses = [
  'open',
  'triaged',
  'in_progress',
  'fixed',
  'verified',
  'reopened',
  'wont_fix',
  'cannot_reproduce',
] as const
/** Nobody is expected to do anything more about these. `fixed` is not here: somebody still has to check it. */
export const closedStatuses: readonly Status[] = ['verified', 'wont_fix', 'cannot_reproduce']

export const severitySchema = z.enum(severities)
export const statusSchema = z.enum(statuses)

/** What the agent uploads. Heavy arrays live here; the list view uses the summary. */
export const capsuleSchema = z.object({
  id: z.string().regex(/^[a-z0-9]{6,24}$/i),
  createdAt: z.number(),
  title: z.string().min(1).max(300),
  note: z.string().max(20_000).default(''),
  steps: z.string().max(20_000).default(''),
  expected: z.string().max(5_000).default(''),
  actual: z.string().max(5_000).default(''),
  area: z.string().max(80).default(''),
  culprit: culpritSchema.nullish(),
  pointed: z.array(pointedSchema).max(50).default([]),
  reporter: z.string().max(120).default(''),
  severity: severitySchema.default('major'),
  status: statusSchema.default('open'),
  tags: z.array(z.string().max(40)).default([]),
  environment: environmentSchema,
  exchanges: z.array(exchangeSchema).default([]),
  logs: z.array(logEntrySchema).default([]),
  actions: z.array(actionEntrySchema).default([]),
  /** rrweb event stream — replayed as a video of the DOM. */
  domEvents: z.array(z.unknown()).default([]),
  /** Area screenshots, in the order QA took them. */
  shots: z.array(shotSchema).default([]),
  /** Transports replay does not cover, seen on the page. */
  untracked: z.array(untrackedSchema).default([]),
  /** Requests seen without an interceptor: no bodies, and not replayable. */
  observed: z.array(observedSchema).default([]),
  /** WebSocket and EventSource traffic, in arrival order across all connections. */
  frames: z.array(streamFrameSchema).default([]),
  /** Keys stripped before the capsule left the browser. */
  redacted: z.array(z.string()).default([]),
  errorCount: z.number().default(0),
  durationMs: z.number().default(0),
  jira: z
    .object({
      key: z.string(),
      url: z.string(),
      status: z.string().optional(),
      /** Denormalised from Jira so the inbox can filter on it without asking Jira per row. */
      assignee: z.string().optional(),
      syncedAt: z.number(),
    })
    .nullish(),
})

export type Observed = z.infer<typeof observedSchema>
export type Exchange = z.infer<typeof exchangeSchema>
export type LogEntry = z.infer<typeof logEntrySchema>
export type ActionEntry = z.infer<typeof actionEntrySchema>
export type Shot = z.infer<typeof shotSchema>
export type Untracked = z.infer<typeof untrackedSchema>
export type StreamFrame = z.infer<typeof streamFrameSchema>
export type Environment = z.infer<typeof environmentSchema>
export type Culprit = z.infer<typeof culpritSchema>
export type Pointed = z.infer<typeof pointedSchema>
export type Severity = z.infer<typeof severitySchema>
export type Status = z.infer<typeof statusSchema>
export type Capsule = z.infer<typeof capsuleSchema>

/**
 * Replay serves recorded responses back to the app, so a capsule with no
 * exchanges has nothing to serve: the interceptor installs, matches nothing, and
 * every request goes to the live network. The replay link is then indistinguishable
 * from opening the dev server by hand — it fails silently, which is the worst way
 * to fail. Screenshot-only sessions from the extension land here.
 *
 * Anything offering a replay link, a HAR, or the promise of one has to ask first.
 */
export const isReplayable = (capsule: Pick<Capsule, 'exchanges'>): boolean => capsule.exchanges.length > 0

/** One recorded answer, replaced for a single replay. */
export const answerChangeSchema = z.object({
  exchangeId: z.string().max(200),
  status: z.number().int().min(200).max(599).optional(),
  body: z.string().max(2_000_000).optional(),
  /** The network gives up, as if the server were gone. */
  failed: z.boolean().optional(),
})
export type AnswerChange = z.infer<typeof answerChangeSchema>

/** The recording as one replay will serve it. The recording itself is not touched. */
export function withChanges(exchanges: Exchange[], changes: AnswerChange[]): Exchange[] {
  if (!changes.length) return exchanges
  const byId = new Map(changes.map(change => [change.exchangeId, change]))
  return exchanges.map(exchange => {
    const change = byId.get(exchange.id)
    if (!change) return exchange
    if (change.failed) return { ...exchange, failed: true, status: 0, statusText: '', resBody: undefined }
    const { statusText: _, ...rest } = exchange
    return {
      ...rest,
      failed: false,
      // Only a request that never got an answer has no status of its own to keep.
      status: change.status ?? (exchange.failed ? 200 : exchange.status),
      // An edited body stands in for one that was too large to record.
      ...(change.body === undefined ? {} : { resBody: change.body, truncated: false }),
      resHeaders:
        exchange.failed && change.body !== undefined ? { 'content-type': 'application/json' } : exchange.resHeaders,
    }
  })
}

/** Row shape for the inbox: everything but the heavy arrays. */
export interface CapsuleSummary {
  id: string
  createdAt: number
  /** When the server got it, which an outbox can make days later than it was recorded. */
  receivedAt: number
  /** Null for a session imported from before projects existed. */
  projectId: string | null
  deployment: Deployment | null
  reporterId: string | null
  assigneeId: string | null
  area: string
  duplicateOf: string | null
  /** Set while its ticket is waiting for Jira. */
  pendingTicket: { attempts: number; error: string | null } | null
  title: string
  note: string
  reporter: string
  severity: Severity
  status: Status
  tags: string[]
  environment: Environment
  redacted: string[]
  errorCount: number
  durationMs: number
  jira: Capsule['jira']
  counts: { exchanges: number; logs: number; actions: number; domEvents: number; shots: number }
  failedRequests: number
  /** What makes this the same bug as another session. Null when there is no failure. */
  signature: string | null
  /** How many sessions share that signature, this one included. */
  cluster: number
}

/**
 * What `GET /api/capsules/:id` answers with: the uploaded capsule plus the two
 * things the store works out for itself. They are not on `capsuleSchema` because
 * nothing uploads them — deriving them server-side is the whole point.
 */
export type CapsuleDetail = Capsule &
  Pick<
    CapsuleSummary,
    | 'signature'
    | 'cluster'
    | 'receivedAt'
    | 'projectId'
    | 'deployment'
    | 'reporterId'
    | 'assigneeId'
    | 'duplicateOf'
    | 'pendingTicket'
  >

/**
 * A session tagged this way is one `pnpm verify:sessions` replays after a fix:
 * if the errors it recorded no longer happen, the bug report just became a
 * regression test nobody had to write. A tag rather than a column because a tag
 * is already carried, filtered and edited everywhere.
 */
export const VERIFY_TAG = 'verify'

export const statusLabels: Record<Status, string> = {
  open: 'Open',
  triaged: 'Triaged',
  in_progress: 'In progress',
  fixed: 'Fixed',
  verified: 'Verified',
  reopened: 'Reopened',
  wont_fix: "Won't fix",
  cannot_reproduce: 'Cannot reproduce',
}

export const severityLabels: Record<Severity, string> = {
  blocker: 'Blocker',
  major: 'Major',
  minor: 'Minor',
  trivial: 'Trivial',
}
