import { BatchInterceptor } from '@mswjs/interceptors'
import { FetchInterceptor } from '@mswjs/interceptors/fetch'
import { XMLHttpRequestInterceptor } from '@mswjs/interceptors/XMLHttpRequest'
import type {
  ActionEntry,
  Capsule,
  CaptureSettings,
  Exchange,
  Failure,
  LiveSession,
  LogEntry,
  Observed,
  RedactionOptions,
  SessionLink,
  SessionTotals,
  Slice,
  StreamFrame,
  Untracked,
} from '@playbug/core'
// Values come from the browser entry, which carries no zod: see its own comment.
import {
  describeElement,
  nthOf,
  isAsset,
  redactBody,
  redactHeaders,
  redactUrl,
  replayKey,
  requestKey,
  streamKey,
  streamsByKey,
} from '@playbug/core/browser'
import { record } from 'rrweb'
import type { Replay } from './client.js'
import { consoleFailure, newestFirst, observedFailure, requestFailure } from './failures.js'
import { fit } from './fit.js'
import { localLink } from './spill.js'

export type ForceMode = 'slow' | 'fail' | 'empty' | 'offline'

interface PendingRequest {
  method: string
  url: string
  headers: Record<string, string>
  /** Cloned at request time — the interceptor consumes the original. */
  body: Promise<string | undefined>
  startedAt: number
}

export interface RecorderState {
  recording: boolean
  replaying: boolean
  elapsedMs: number
  exchanges: number
  errors: number
  actions: number
  domEvents: number
  /**
   * DOM events held from before Record was pressed. Zero while recording — they
   * have been taken by then — and zero when the buffer is off.
   */
  buffered: number
  /** How far back those go. */
  bufferedMs: number
  /** What went wrong, newest first: in this recording, or on this page when there is none. */
  failures: Failure[]
  /** The last thing pressed or typed into, which is what a mark is usually about. */
  last: string
  redacted: string[]
  /** Endpoints seen this session, for the force panel. */
  endpoints: { key: string; count: number; force?: ForceMode }[]
  /** Transports the interceptor cannot record, so replay will be incomplete. */
  untracked: Untracked[]
  /** WebSocket and EventSource connections that carried frames this session. */
  streams: number
  /** Requests seen through the resource timeline, recording or not. */
  observed: number
  /**
   * Those requests grouped by URL, for the panel's "which of these goes in the
   * ticket" picker. Only what that picker needs: no timings, no statuses, and
   * capped, because this ships in every state update.
   */
  observedEndpoints: { key: string; count: number }[]
  replay: {
    id: string
    title: string
    served: number
    unmatched: number
    /** When the session was recorded, so the page can say how old it is. */
    recordedAt: number
    /** Build it was recorded on, and the build it is being replayed against. */
    recordedBuild?: string
    currentBuild?: string
    /** Old enough, or a different build, that the app has probably moved on. */
    stale: boolean
  } | null
}

export interface RecorderOptions {
  capture?: Partial<CaptureSettings>
  redaction?: RedactionOptions
  /** Requests to this origin are never intercepted — it is our own API. */
  serverOrigin?: string
  build?: string
  /**
   * Where finished slices of the recording are parked. Defaults to IndexedDB in
   * this page, which carries a recording across a reload and no further; the
   * extension passes one that reaches its service worker, which is what lets a
   * session follow QA into another tab or onto another origin.
   */
  link?: SessionLink
  /**
   * Told whenever this page starts or ends a session, so the extension can hold
   * the session outside any one document and hand it to the next page QA opens.
   * Never called for a session this page merely joined.
   */
  onSession?: (session: LiveSession | null) => void
  /** Given, marks are kept by whoever gave it, and the shortcut only tells them. */
  onMark?: () => void
}

const noTotals = (): SessionTotals => ({
  exchanges: 0,
  logs: 0,
  actions: 0,
  domEvents: 0,
  frames: 0,
  observed: 0,
  errors: 0,
})

const DEFAULT_CAPTURE: CaptureSettings = {
  recordDom: true,
  recordConsole: true,
  recordNetwork: true,
  maskAllInputs: true,
  bufferDomSeconds: 30,
  maxBodyBytes: 262_144,
  maxCapsuleBytes: 16_777_216,
  ignoreUrls: [],
}

const BINARY = /^(image|video|audio|font)\/|application\/(octet-stream|pdf|zip|wasm)/
/** One chatty socket must not be able to fill a capsule on its own. */
const MAX_FRAME_BYTES = 8_192
const MAX_STREAM_BYTES = 512_000

/**
 * How much console to keep from before a recording starts. 200 lines is a chatty
 * app's last minute or two, and a bounded buffer on a page nobody is recording
 * has to stay small — a capsule that carries it is also a capsule that has to
 * upload.
 */
const PRE_LOG_LIMIT = 200

/** The same for what somebody did, so a report with no recording behind it still has its steps. */
const PRE_ACTION_LIMIT = 60

/** A page that fails in a loop must not turn the list of failures into the whole panel. */
const FAILURE_LIMIT = 30

/**
 * How many observed requests to keep. A busy single-page app makes a few hundred
 * over a long session; past that the oldest go, same as the console buffer. Each
 * entry is a URL and four numbers, so this is kilobytes.
 */
const OBSERVED_LIMIT = 400

/**
 * How many endpoints to remember.
 *
 * `requestKey` keeps the query string, because two different queries are two
 * different responses and that is what replay matching needs. The cost is that a
 * page requesting `/api/search?q=…` per keystroke, or anything with a
 * cache-busting timestamp on it, mints a new key every single time.
 *
 * Unbounded, this map was the agent's one real leak, and it compounded three
 * ways: each entry can hold a 64 kB response sample, `state()` rebuilds and
 * re-sorts the whole thing on *every request*, and the result is
 * structure-cloned to the panel each time. A tab left open on a busy app got
 * heavier and slower until something in it gave out — which is exactly what
 * "it breaks after a while" looks like from the outside.
 */
const ENDPOINT_LIMIT = 300

/**
 * How many rrweb events to hold before parking a chunk in IndexedDB. Small enough
 * that a long recording keeps only a slice of itself in the heap of the tab that
 * is already misbehaving; large enough that a chatty page is not writing to disk
 * every few seconds.
 */
const DOM_CHUNK = 500

/**
 * Where a recording waits out a reload.
 *
 * Reloading is *part of* reproducing most bugs, and the recorder lives in the
 * page: every reload ended the recording and said nothing about it — the panel
 * went back to Start, and the requests, the console and the clicks from before
 * it were gone. The tab is the same tab and QA is still recording the same bug,
 * so the recording carries across.
 *
 * What is kept here is only a *pointer* — the session id and the instant it
 * started — plus whatever this document had not parked yet. The recording itself
 * lives in the `SessionLink`. `sessionStorage` is still the store because it is
 * the only one that can be written synchronously from `pagehide`, and the tail is
 * exactly the part an asynchronous write on the way out might not get to commit.
 *
 * The tail is re-parked under the same key the dying document would have used, so
 * if that last flush *did* land, re-parking overwrites it rather than adding a
 * second copy of the same two seconds.
 */
const RESUME_KEY = 'playbug.recording'
/** The `detail` a resumed recording marks the reload with. Read back by the dashboard's timeline. */
const RELOAD_NOTE = 'page reloaded'
/** The `detail` for a page the session followed QA onto — another tab, or another origin. */
const MOVED_NOTE = 'moved here'
/** Past this it is a tab restored tomorrow, not a page reloaded. */
const RESUME_MAX_AGE_MS = 3_600_000
/** sessionStorage is about 5 MB for the whole origin, and the app is entitled to its share. */
const RESUME_BUDGET = 2_000_000
/**
 * How often a document parks what it has recorded.
 *
 * This is the window of data a navigation can lose, so it is short. It is not
 * shorter because an empty flush costs nothing and a full one costs two structured
 * clones through two worlds; at this cadence a chatty page parks a few kilobytes.
 */
const FLUSH_INTERVAL_MS = 1_500
/** A week of commits is enough for a recorded response to be a different app. */
const STALE_AFTER_MS = 7 * 86_400_000
const uid = (): string => Math.random().toString(36).slice(2, 10)

/**
 * Where the session is right now, for a `route` step.
 *
 * The whole URL, not `pathname + search` as this used to be. A recording follows
 * QA between tabs and onto other origins now, and a step list that says `/checkout`
 * without saying *whose* `/checkout` is worse than useless once two hosts are in
 * play — the capsule carried one `environment.url`, the last page to touch it, and
 * every page before it was anonymous.
 *
 * Renderers shorten it back to a path while the origin is unchanged, so a
 * single-origin session reads exactly as it did. Capsules recorded before this
 * hold a bare path here; both spellings have to keep rendering, which is why the
 * shortening is a display decision and not a recording one.
 */
const here = (): string => location.href

/** The path back out of a `requestKey`: `"GET /api/cart?x=1"` → `"/api/cart?x=1"`. */
const keyPath = (key: string): string => key.slice(key.indexOf(' ') + 1)

/** Which of the elements that read the same this is. Never worth failing somebody's click for. */
const which = (target: EventTarget | null): number | undefined => {
  try {
    return nthOf(target as Element | null)
  } catch (error) {
    console.warn('[playbug] could not tell which one was pressed:', error)
    return undefined
  }
}

const PRESSED = 'a, button, summary, label, [role=button], [role=link], [role=menuitem], [role=option], [role=tab]'

/**
 * The words on what was pressed. An element with an id is recorded by it, and `#pay` is a
 * locator, not something a person reading the steps saw on the screen.
 */
const saidOn = (element: Element): string | undefined => {
  const pressed = element.closest?.(PRESSED)
  const words = (pressed?.getAttribute('aria-label') || pressed?.textContent || '').replace(/\s+/g, ' ').trim()
  return words.slice(0, 80) || undefined
}

/**
 * Owns capture and playback for one page. Deliberately UI-free: the in-page
 * widget, the extension side panel and tests all drive the same object.
 */
export class Recorder {
  private interceptor: BatchInterceptor<(FetchInterceptor | XMLHttpRequestInterceptor)[]>
  private capture: CaptureSettings
  private options: RecorderOptions
  private startedAt = 0
  /** Frozen at stop(), so the reported length is the recording, not the report. */
  private stoppedAt = 0
  private stopDom: (() => void) | null = null
  /**
   * @mswjs/interceptors emits `request` and `response` and nothing for a request
   * that dies at the network layer. So every request is banked here on the way
   * out and only cleared when a response arrives; whatever is still banked when
   * the capsule is built failed, which is exactly the case QA cares about most.
   */
  private pending = new Map<string, PendingRequest>()
  private listeners = new Set<(state: RecorderState) => void>()
  /** In-flight body reads, so a capsule built right after Stop is complete. */
  private captures = new Set<Promise<unknown>>()

  recording = false
  replaying = false
  /**
   * Set while a walk presses the buttons. Nobody is there to see that "Delete account" was
   * not in the recording, so a write it has no answer for is refused and never sent.
   */
  sealed = false
  /** Told every error the console was given, while a walk listens for the recorded one. */
  heard: ((text: string) => void) | null = null
  exchanges: Exchange[] = []
  logs: LogEntry[] = []
  actions: ActionEntry[] = []
  /** Only what has not been parked yet: `settle()` brings the rest back. */
  domEvents: unknown[] = []
  /**
   * The DOM from before Record was pressed, in rrweb's own two-window recipe.
   * rrweb takes a fresh full snapshot every `bufferDomSeconds` and flags the
   * event that opens the new window, so keeping the current window and the one
   * before it means there is always a snapshot to replay from — between one and
   * two intervals of history, and never more.
   */
  private ringPrev: unknown[] = []
  private ringCurrent: unknown[] = []
  private link: SessionLink
  /** The session these slices belong to. Shared by every page the recording followed. */
  private sessionId = ''
  /** Wall clock at Record, so a document that joins later can rebase onto it. */
  private startedWall = 0
  /** This document's id, so two pages parking at once cannot collide on a key. */
  private readonly writer = uid()
  /** Never reset: a late slice for the last session must not land on one of its keys. */
  private sliceSeq = 0
  /** Counts this document has parked. */
  private parked = noTotals()
  /**
   * How much of `untracked` and `redacted` the last flush carried.
   *
   * Both are sets sent whole in every slice and merged by key on the way back, so
   * they are not in `counts` — which means a page that recorded nothing but *did*
   * notice a service worker had a slice with no counts in it, was skipped as
   * empty, and lost the one fact it had. Both only ever grow, so a length is
   * enough to tell that something new is in them.
   */
  private flushedExtras = { untracked: 0, redacted: 0 }
  /**
   * Counts across every page in the session, as the extension's worker sees them.
   * Null when nothing outside this page is keeping score — a plain `<script>`
   * install, where `parked` is already the whole story.
   */
  private shared: SessionTotals | null = null
  /**
   * Whether this document is the one recording the DOM. rrweb numbers nodes per
   * recorder, so two pages recording at once put two id spaces into one stream and
   * the replay mutates nodes that belong to the other document. The extension names
   * the active tab; a page with no extension behind it owns the DOM by default.
   */
  private owner = true
  private flushTimer: ReturnType<typeof setInterval> | null = null
  /** Set once `settle()` has assembled the session, so `build()` can say if it did not. */
  private settled = false
  /** The parked part could not be read once already: see `settle()`. */
  private unreadable = false
  /** The session this page last left, which a request it was still reading belongs to. */
  private left = ''
  redacted = new Set<string>()
  errorCount = 0
  /** `sample` is the last JSON response body, used to shape a realistic empty state. */
  endpoints = new Map<string, { count: number; force?: ForceMode; sample?: string }>()
  /** Keyed by kind + url. Not cleared between recordings: a service worker
      controlling the page is just as untracked as one that takes over later. */
  untracked = new Map<string, Untracked>()
  /** WebSocket and EventSource traffic, across every connection, in arrival order. */
  frames: StreamFrame[] = []
  private streamBudget = MAX_STREAM_BYTES
  private streamCount = 0

  /** Keyed by method + path + body hash. */
  private script = new Map<string, Exchange[]>()
  /** Keyed by method + path only — the fallback when no body matches. */
  private loose = new Map<string, Exchange[]>()
  private cursor = new Map<string, number>()
  /** Recorded connections per stream endpoint, handed out one per `new WebSocket`. */
  private streams = new Map<string, StreamFrame[][]>()
  private streamCursor = new Map<string, number>()
  private replaySource: Replay | null = null
  served = 0
  unmatched = 0

  constructor(options: RecorderOptions = {}) {
    this.options = options
    this.link = options.link ?? localLink
    this.capture = { ...DEFAULT_CAPTURE, ...options.capture }
    this.interceptor = new BatchInterceptor({
      name: 'playbug',
      interceptors: [new FetchInterceptor(), new XMLHttpRequestInterceptor()],
    })
  }

  // ── lifecycle ─────────────────────────────────────────────────────────────

  /**
   * Applies capture and redaction settings fetched from the server. Called after
   * install so recording starts immediately with defaults rather than waiting on
   * a round trip; the settings only matter once someone presses Record.
   */
  configure(config: { capture?: Partial<CaptureSettings>; redaction?: RedactionOptions; serverOrigin?: string }): void {
    const buffered = this.capture.bufferDomSeconds
    this.capture = { ...this.capture, ...config.capture }
    if (config.redaction) this.options = { ...this.options, redaction: config.redaction }
    if (config.serverOrigin) this.options = { ...this.options, serverOrigin: config.serverOrigin }
    // The buffer length is a server setting, so the first arm ran on the default
    // and a changed one has to restart rrweb. Only a changed one: this is called
    // again whenever the side panel reconnects, and restarting there would empty
    // the buffer at the exact moment QA opened the panel to use it. Never
    // mid-recording either — that would restart under a session in progress.
    if (!this.recording) this.armDom(this.capture.bufferDomSeconds !== buffered)
    this.emit()
  }

  /**
   * Patching the page's `fetch`, `XMLHttpRequest`, `WebSocket` and `EventSource`
   * is deferred until the tool is actually in use — a recording starting, a
   * replay arming, or an endpoint being forced — and this is why.
   *
   * The agent sits on every page in the browser, including for people who never
   * record anything — the extension runs everywhere now and the dashboard takes
   * sites away rather than adding them, which makes this paragraph load-bearing
   * rather than merely careful. `@mswjs/interceptors` replaces `XMLHttpRequest` with a
   * proxy whose `set` trap forwards property assignments by applying the native
   * accessor to its own target; when a third-party script assigns through that
   * proxy it can come back as `TypeError: Illegal invocation`. Snowplow (via
   * `@snowplow/browser-tracker`, `xhr.withCredentials = …`) hit exactly that on
   * one team's staging site, which broke analytics for everyone browsing a page
   * they were not recording. Never break the page you are recording — least of
   * all one nobody asked us to record.
   *
   * Nothing is lost by waiting: `capture_` discards every exchange while
   * `recording` is false, so a patch installed at page load recorded nothing
   * anyway. Replay still arms before the app's first request, because the
   * `?playbug=` id is known at load time and `loadReplay` patches on the way in.
   *
   * ponytail: patched once, never unpatched — `dispose()` drops the interceptor
   * but leaves this flag set, so a recorder that was disposed and reused would go
   * quiet. Nothing reuses one; a page where somebody pressed Record stays patched
   * until it reloads.
   */
  /**
   * Console lines from before the recording started. Bounded: this is on every
   * page in the browser for people who never record anything, so it is a ring
   * buffer and not a leak.
   */
  private preLogs: (LogEntry & { at: number })[] = []

  /**
   * Requests seen without patching anything. See `watchResources`. Each entry
   * keeps the timeline instant it started at, because a recording that begins
   * later moves what `t` means: a call from before it has to read as negative,
   * and stamping `t` when the entry arrives would freeze the wrong answer.
   */
  private observed: (Observed & { at: number; n: number })[] = []
  /**
   * Stamped on each observed request and never reset. The list itself is a ring
   * the panel's request picker reads, so it cannot be emptied by a flush the way
   * the other buffers are; this is how a flush knows which entries are new.
   */
  private observedSeq = 0
  private observedFlushed = -1
  private resourceObserver: PerformanceObserver | null = null

  /** What somebody did before anyone pressed Record. Bounded, like the console. */
  private preActions: (ActionEntry & { at: number })[] = []
  private last = ''
  /** Every failure of this recording, kept apart from the arrays a flush empties. */
  private failures: Failure[] = []
  /** Requests the project asked to be left out, so an empty report can say that is why. */
  ignoredCount = 0

  private patched = false

  private patch(): void {
    if (this.patched) return
    this.patched = true
    this.interceptor.apply()
    this.hookTransports()
  }

  install(): void {
    this.interceptor.on('request', async ({ request, requestId, controller }) => {
      // Left out of recordings, so nothing can answer it, and it is still a write.
      if (this.sealed && this.ignored(request.url) && !this.ours(request.url) && request.method !== 'GET') {
        return controller.errorWith(new TypeError('Failed to fetch (not sent during a Playbug walk)'))
      }
      if (this.ignored(request.url)) return
      const banked: PendingRequest = {
        method: request.method,
        url: request.url,
        headers: headersToObject(request.headers),
        body: request
          .clone()
          .text()
          .catch(() => undefined),
        startedAt: performance.now(),
      }
      this.pending.set(requestId, banked)

      if (this.replaying) {
        // Bodies are redacted in the capsule, so hash the redacted form here too
        // or nothing with a password in it would ever match.
        const raw = request.method === 'GET' || request.method === 'HEAD' ? undefined : await banked.body
        const body = redactBody(raw || undefined, new Set(), this.options.redaction)
        const recorded = this.match(request.method, request.url, body)
        if (recorded) {
          if (recorded.failed) {
            this.pending.delete(requestId)
            return controller.errorWith(new TypeError('Failed to fetch (replayed failure)'))
          }
          return controller.respondWith(
            new Response(recorded.resBody ?? null, {
              status: recorded.status || 200,
              statusText: recorded.statusText,
              headers: recorded.resHeaders,
            }),
          )
        }
        if (this.sealed && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
          this.pending.delete(requestId)
          this.log('warn', `[playbug] ${request.method} ${request.url} is not in the recording, so it was not sent.`)
          return controller.errorWith(new TypeError('Failed to fetch (not in the Playbug recording, so not sent)'))
        }
      }

      const force = this.endpoints.get(requestKey(request.method, request.url, location.href))?.force
      if (!force) return
      if (force === 'offline') {
        this.failPending(requestId)
        return controller.errorWith(new TypeError('Failed to fetch (forced offline)'))
      }
      if (force === 'slow') return void (await new Promise(resolve => setTimeout(resolve, 3000)))
      return controller.respondWith(
        force === 'empty'
          ? new Response(this.emptyBodyFor(request.method, request.url), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
          : new Response('{"error":"forced by Playbug"}', {
              status: 500,
              headers: { 'content-type': 'application/json' },
            }),
      )
    })

    this.interceptor.on('response', async ({ request, response, requestId, responseType }) => {
      if (this.ignored(request.url)) return
      const banked = this.pending.get(requestId)
      this.pending.delete(requestId)
      // `responseType` replaced `isMockedResponse` in @mswjs/interceptors 0.42.
      // Without this the replay records the responses it just served itself.
      if (responseType === 'mock' && this.replaying) return
      // Clone now, synchronously. The app receives this same Response and may
      // consume it during our first await, after which clone() throws and the
      // whole exchange would vanish.
      const snapshot = cloneBody(response)
      this.track(this.capture_(request, response, snapshot, banked?.startedAt ?? performance.now(), banked))
    })

    this.interceptor.on('unhandledException', ({ error }) => {
      this.log('error', `Uncaught in request handler: ${String(error)}`)
    })

    // These only observe: console methods, error events, clicks, and the
    // browser's own resource timeline. They add nothing to a page's network
    // stack, so they stay eager — a recording has to carry the console from
    // before it started to be worth anything, and a report with no recording at
    // all still has to say what the page asked for.
    if (this.capture.recordConsole) this.hookConsole()
    this.hookErrors()
    this.hookInteractions()
    if (this.capture.recordNetwork) this.watchResources()
    // rrweb observes the document; it replaces nothing on the page's network
    // stack, so it belongs with the eager observers rather than behind `patch`.
    this.armDom()

    addEventListener('pagehide', () => this.keepForReload())
    addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        // The reliable handoff, and the one that matters most now that a session
        // follows QA between tabs: a tab going to the background is not being torn
        // down, so this flush actually lands. `pagehide` is the racy one.
        this.flushSlice()
        this.armDom()
        return
      }
      // Back in front, so the buffer starts again — from a fresh snapshot, because
      // the events after a gap describe nodes no replay has been told about.
      if (!this.recording) this.armDom(true)
    })
    this.resumeAfterReload()
  }

  dispose(): void {
    this.interceptor.dispose()
    this.resourceObserver?.disconnect()
    this.stopFlushing()
    this.disarmDom()
  }

  /**
   * Every fetch and XHR the page made, taken from the browser's own resource
   * timeline instead of from a patched `fetch`.
   *
   * This is the answer to "QA took a screenshot and the report has no network in
   * it". The interceptor cannot be installed eagerly — doing that on every page
   * is what broke Snowplow on the dev deploy, see `patched`
   * — but `PerformanceObserver` is read-only: it replaces nothing, wraps nothing,
   * and cannot change what the page does. What it gives up is bodies, which is
   * why these are `observed` and not `exchanges`.
   *
   * `buffered: true` hands over the entries recorded before this ran, so the
   * page's first requests — usually the ones that matter — are in it too.
   */
  private watchResources(): void {
    if (typeof PerformanceObserver === 'undefined') return
    try {
      this.resourceObserver = new PerformanceObserver(list => {
        for (const entry of list.getEntries()) this.observe(entry as PerformanceResourceTiming)
      })
      this.resourceObserver.observe({ type: 'resource', buffered: true })
    } catch (error) {
      // An unsupported entry type throws rather than no-opping. Nothing else
      // depends on this, but a report quietly missing its network is the kind of
      // silence that has to leave a trace.
      console.warn(
        '[playbug] the resource timeline is unavailable; a report with no recording will have no network',
        error,
      )
    }
  }

  private observe(timing: PerformanceResourceTiming): void {
    // fetch and XHR only. Images, stylesheets and script tags are on this
    // timeline too and are not what anyone files a bug about.
    const initiator =
      timing.initiatorType === 'fetch' ? 'fetch' : timing.initiatorType === 'xmlhttprequest' ? 'xhr' : null
    if (!initiator) return
    if (this.ignored(timing.name)) {
      if (!this.ours(timing.name)) this.ignoredCount++
      return
    }

    this.observed.push({
      at: timing.startTime,
      n: this.observedSeq++,
      // Filled in at build time from `at`, see `observedEntries`.
      t: 0,
      // A query string carries session tokens as often as it carries a page
      // number, and this list ships in the capsule like everything else.
      url: redactUrl(timing.name, this.redacted, this.options.redaction),
      // Chrome 109+. Absent elsewhere, and absent for an opaque cross-origin
      // response, which is a fact about the response rather than a gap.
      status: (timing as { responseStatus?: number }).responseStatus || undefined,
      duration: Math.round(timing.duration),
      size: timing.transferSize || undefined,
      initiator,
    })
    if (this.observed.length > OBSERVED_LIMIT) this.observed.shift()
    this.emit()
  }

  /** Busiest first, and capped: this rides along on every state update. */
  private observedByUrl(): { key: string; count: number }[] {
    const counts = new Map<string, number>()
    for (const entry of this.observed) counts.set(entry.url, (counts.get(entry.url) ?? 0) + 1)
    return [...counts.entries()]
      .map(([key, count]) => ({ key, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 60)
  }

  /**
   * The observed requests, timestamped like everything else in the capsule:
   * relative to the recording when there was one — so calls from before it are
   * negative — and relative to page load when there was not.
   */
  private observedEntries(): Observed[] {
    return this.observed.map(({ at, n: _n, ...entry }) => ({ ...entry, t: Math.round(at - this.startedAt) }))
  }

  /**
   * Awaits outstanding captures, parks what this document is still holding, and
   * reads the whole session back out of the link. Call before `build()`, or the
   * capsule is one page's tail of a recording that spans several.
   *
   * Throws the first time the parked part cannot be read, so the session is not sent
   * as if it were whole. Asked again, it goes with what there is and says so in its own
   * console: half a report is still better than one nobody can send.
   */
  async settle(): Promise<void> {
    while (this.captures.size) await Promise.all(this.captures)
    // Out with everything, so the merge below is the only place the session is
    // assembled and there is no second half still sitting in this document.
    this.flushSlice()
    while (this.captures.size) await Promise.all(this.captures)
    // A second try after a failed upload already holds everything, and reading the
    // same slices again would put every request in the capsule twice.
    if (!this.sessionId || this.settled) return
    const slices = await this.link.drain(this.sessionId)
    // Storage that is denied outright refuses the reads and the writes alike, and then
    // nothing was ever parked and this page still holds all of it.
    if (!slices && this.hasParked()) {
      if (!this.unreadable) {
        this.unreadable = true
        throw new Error('Part of this recording could not be read back. Send it again to send what there is.')
      }
      this.logs.push({
        t: Math.round((this.stoppedAt || performance.now()) - this.startedAt),
        level: 'warn',
        text: '[playbug] part of this recording could not be read back, so this session is incomplete',
      })
    }
    if (slices) {
      this.absorb(slices)
      void this.link.clear(this.sessionId)
    }
    this.parked = noTotals()
    this.shared = null
    this.settled = true
  }

  /** Whether any page of this session has handed something over. */
  private hasParked(): boolean {
    return (Object.keys(this.parked) as (keyof SessionTotals)[]).some(field => this.counted(field) > 0)
  }

  /**
   * Puts the session back together out of the slices every page parked.
   *
   * Sorting is what makes this one recording rather than several concatenated:
   * every document rebased its clock onto the session's start, so `t` is
   * comparable across tabs and origins. rrweb events carry their own wall clock
   * and are sorted on that.
   */
  private absorb(slices: unknown[]): void {
    const parts = slices.filter((slice): slice is Slice => Boolean(slice) && typeof slice === 'object')
    const byTime = <T extends { t: number }>(rows: T[][]): T[] => rows.flat().sort((a, b) => a.t - b.t)

    this.exchanges = byTime([...parts.map(part => part.exchanges ?? []), this.exchanges])
    this.logs = byTime([...parts.map(part => part.logs ?? []), this.logs])
    this.actions = byTime([...parts.map(part => part.actions ?? []), this.actions])
    this.frames = byTime([...parts.map(part => part.frames ?? []), this.frames])
    this.domEvents = [...parts.flatMap(part => part.dom ?? []), ...this.domEvents].sort(
      (a, b) => ((a as { timestamp?: number }).timestamp ?? 0) - ((b as { timestamp?: number }).timestamp ?? 0),
    )
    for (const part of parts) {
      for (const key of part.redacted ?? []) this.redacted.add(key)
      // Keyed by kind + url: the same untracked transport seen on three pages is
      // one fact about the session, not three.
      for (const entry of part.untracked ?? []) this.untracked.set(`${entry.kind}:${entry.url}`, entry)
      this.errorCount += part.errors ?? 0
    }

    // Back onto this document's clock, which is what `observedEntries` reads.
    const restored = parts.flatMap(part =>
      (part.observed ?? []).map(({ at, ...entry }) => ({
        ...entry,
        n: -1,
        at: this.startedAt + (at - this.startedWall),
      })),
    )
    // The only buffer that is never emptied by a flush — the panel's request
    // picker reads it — so the ones already parked have to be dropped here or the
    // capsule carries every observed request twice.
    this.observed = [...restored, ...this.observed.filter(entry => entry.n > this.observedFlushed)].sort(
      (a, b) => a.at - b.at,
    )
  }

  /**
   * Runs rrweb, whether or not anyone has pressed Record.
   *
   * The console already survives from before a recording because it is buffered,
   * and so does the network through the resource timeline; the DOM did not, so
   * seeing a bug meant reproducing it again with Record held down. rrweb rolls
   * into `ringPrev`/`ringCurrent` until `start()` takes them, which is the whole
   * of "press Record after it happened".
   *
   * Idempotent: a second call while it is already running does nothing unless
   * `restart` is set, which is how `stop()` and `discard()` get the fresh full
   * snapshot a new buffer needs at its head.
   */
  private armDom(restart = false): void {
    if (!this.capture.recordDom) return
    // Not this document's turn. Somebody else's tab is recording the DOM, and two
    // rrweb recorders in one stream is a replay that mutates the wrong document.
    if (!this.owner) {
      this.disarmDom()
      return
    }
    // Nor is there any point buffering a tab nobody is looking at: the buffer only
    // exists so QA can press Record on a bug they have just *seen*. This used to be
    // paid on every page of a short allowlist; the extension now runs everywhere, so
    // a full DOM snapshot every `bufferDomSeconds` in every background tab is a cost
    // somebody would feel. A recording in progress is different — it follows QA, and
    // `owner` above is what decides it.
    if (!this.recording && document.visibilityState === 'hidden') {
      this.disarmDom()
      return
    }
    // Buffering off — or a replay, where the tab belongs to a developer
    // debugging rather than to QA about to file — leaves rrweb to the duration of
    // a recording, which is what this did before the buffer.
    if (!this.recording && (this.replaying || this.capture.bufferDomSeconds <= 0)) {
      this.disarmDom()
      return
    }
    if (this.stopDom && !restart) return
    this.disarmDom()
    this.stopDom =
      record({
        emit: (event, isCheckout) => {
          if (this.recording) {
            this.domEvents.push(event)
            if (this.domEvents.length >= DOM_CHUNK) this.flushSlice()
            return
          }
          // rrweb flags the event that opens a new window — a fresh full snapshot
          // — so rotating here is what guarantees the buffer always starts with
          // something playable.
          if (isCheckout) {
            this.ringPrev = this.ringCurrent
            this.ringCurrent = []
          }
          this.ringCurrent.push(event)
        },
        // Checkouts are what makes both the buffer and `serialise()`'s trim
        // possible: without a periodic snapshot there is only one, at the start,
        // and any stream cut in front of it is unplayable.
        ...(this.capture.bufferDomSeconds > 0
          ? { checkoutEveryNms: Math.round(this.capture.bufferDomSeconds * 1000) }
          : {}),
        maskAllInputs: this.capture.maskAllInputs,
        maskInputOptions: { password: true, email: true, tel: true },
        collectFonts: false,
        recordCanvas: false,
        sampling: { scroll: 150, media: 800, input: 'last' },
      }) ?? null
  }

  private disarmDom(): void {
    this.stopDom?.()
    this.stopDom = null
    this.ringPrev = []
    this.ringCurrent = []
  }

  // ── a session, across every page it touches ──────────────────────────────

  /**
   * Mints the session this page's recording belongs to, and throws away the last
   * one's slices along with whatever a tab that crashed mid-recording abandoned.
   */
  private newSession(): void {
    void this.link.clear(this.sessionId || undefined)
    this.domEvents = []
    // Timestamp first so a stale sweep can range over it; the suffix keeps two
    // tabs starting in the same millisecond out of each other's slices.
    this.sessionId = `${Date.now()}.${uid()}`
    this.parked = noTotals()
    this.shared = null
    this.settled = false
    this.unreadable = false
    this.flushedExtras = { untracked: 0, redacted: 0 }
    // Not `observedSeq - 1`: what the page asked for before Record was pressed is
    // part of the report — it is why the timeline has room in front of zero — so
    // those entries are parked with the rest rather than left behind in a document
    // that is about to be navigated away from.
    this.observedFlushed = -1
  }

  /** The key the next slice this document parks will be stored under. */
  private sliceKey(): string {
    return `${this.writer}-${String(this.sliceSeq).padStart(6, '0')}`
  }

  /**
   * Hands everything this document is holding to the link and lets go of it.
   *
   * Called on a timer, whenever the tab is hidden, and on the way out. It is what
   * makes a recording survive leaving the page at all: the whole session is in the
   * link, and the only thing at risk is the slice since the last flush.
   *
   * Tracked like a body read so `settle()` waits for it, and taken back if the
   * link refused it — a recorder that cannot park still records.
   */
  private flushSlice(): void {
    if (!this.recording || !this.sessionId) return
    const observed = this.observed
      .filter(entry => entry.n > this.observedFlushed)
      .map(({ at, n: _n, ...entry }) => ({ ...entry, at: this.wall(at) }))
    const slice: Slice = {
      exchanges: this.exchanges,
      logs: this.logs,
      actions: this.actions,
      frames: this.frames,
      observed,
      // Sent whole every time and merged by key: it is a handful of entries, and
      // a transport this page cannot record is a fact the capsule needs whichever
      // slice it arrives in.
      untracked: [...this.untracked.values()],
      // Same: a few field names, and the panel goes on showing them because this
      // one is never cleared.
      redacted: [...this.redacted],
      errors: this.errorCount,
      dom: this.domEvents,
    }
    const counts: SessionTotals = {
      exchanges: slice.exchanges.length,
      logs: slice.logs.length,
      actions: slice.actions.length,
      frames: slice.frames.length,
      observed: observed.length,
      domEvents: slice.dom.length,
      errors: slice.errors,
    }
    const extras = { untracked: slice.untracked.length, redacted: slice.redacted.length }
    const nothingNew =
      !Object.values(counts).some(Boolean) &&
      extras.untracked === this.flushedExtras.untracked &&
      extras.redacted === this.flushedExtras.redacted
    if (nothingNew) return

    this.settled = false
    const key = this.sliceKey()
    this.sliceSeq++
    this.exchanges = []
    this.logs = []
    this.actions = []
    this.frames = []
    this.domEvents = []
    this.errorCount = 0
    this.observedFlushed = this.observedSeq - 1
    this.flushedExtras = extras
    for (const field of Object.keys(counts) as (keyof SessionTotals)[]) this.parked[field] += counts[field]

    this.track(
      this.link.put(this.sessionId, key, slice).then(stored => {
        if (stored) return
        for (const field of Object.keys(counts) as (keyof SessionTotals)[]) this.parked[field] -= counts[field]
        // In front of whatever arrived while it was out, so the timeline holds.
        this.exchanges = [...slice.exchanges, ...this.exchanges]
        this.logs = [...slice.logs, ...this.logs]
        this.actions = [...slice.actions, ...this.actions]
        this.frames = [...slice.frames, ...this.frames]
        this.domEvents = [...slice.dom, ...this.domEvents]
        this.errorCount += slice.errors
        this.emit()
      }),
    )
  }

  /** A `performance.now()` instant as wall clock, which is the only shared one. */
  private wall(at: number): number {
    return this.startedWall + Math.round(at - this.startedAt)
  }

  /**
   * Picks up a session that is already running, on a page that had no part in
   * starting it — the next tab QA opened, or the same tab on another origin.
   *
   * Idempotent by design: a reloaded page resumes synchronously from its own
   * `sessionStorage` and is then told the same session again by the extension, a
   * beat later. The second telling only updates the totals and who owns the DOM.
   */
  join(session: LiveSession, owner: boolean, note = MOVED_NOTE): void {
    if (this.recording) {
      this.shared = session.totals
      this.setOwner(owner)
      this.emit()
      return
    }
    // A replay is a developer's tab, not QA's. Nothing about it belongs in a
    // recording, and patching it twice is how the interceptor gets confused.
    if (this.replaying) return
    if (Date.now() - session.startedAt > RESUME_MAX_AGE_MS) return
    // A page joins when the session reaches it, and the session reaches a page
    // when QA looks at it. Joining on the broadcast alone would put a network
    // interceptor into all forty tabs somebody has had open since Tuesday the
    // moment they press Record — and thirty-nine of them are not the bug.
    if (!owner) return

    // Only now, and never above: `shared` is what every meter in `state()` adds to
    // its local count, so a page that merely *heard* about a session and did not
    // join it would report that session's forty requests as its own — and go on
    // reporting them after the recording ended, because nothing would clear them.
    this.shared = session.totals
    this.owner = owner
    this.recording = true
    // The whole trick: put the clock's origin back where the session started, and
    // every page's `t` is measured against the same instant.
    this.startedWall = session.startedAt
    this.startedAt = performance.now() - (Date.now() - session.startedAt)
    this.stoppedAt = 0
    this.sessionId = session.id
    this.parked = noTotals()
    this.settled = false
    this.unreadable = false
    this.flushedExtras = { untracked: 0, redacted: 0 }
    this.exchanges = []
    // What this page said before the session reached it is context, same as it is
    // for the page the session started on.
    this.logs = this.drainPreLogs()
    this.failures = newestFirst(this.logs.map(consoleFailure))
    this.actions = []
    this.preActions = []
    this.frames = []
    this.domEvents = []
    this.observedFlushed = -1
    this.errorCount = 0

    // Before the app's first request, which is the reason this is worth doing at
    // all: the page QA just navigated to is the page whose requests they are
    // trying to reproduce.
    this.patch()
    this.armDom(true)
    this.startFlushing()
    this.note('route', here(), note)
    this.emit()
  }

  /**
   * Hands the DOM recording to this document, or takes it away.
   *
   * Only one page records the DOM at a time — see `armDom`. Taking it back starts
   * rrweb again from a fresh full snapshot, because the events after a gap describe
   * nodes the replay has never been told about.
   */
  setOwner(owner: boolean): void {
    if (owner === this.owner) return
    this.owner = owner
    if (owner) {
      this.armDom(true)
    } else {
      // The other tab is about to start recording; this one's events belong in
      // front of them, and it is no longer going to be asked for anything.
      this.flushSlice()
      this.disarmDom()
    }
    this.emit()
  }

  private startFlushing(): void {
    if (this.flushTimer) return
    this.flushTimer = setInterval(() => this.flushSlice(), FLUSH_INTERVAL_MS)
  }

  private stopFlushing(): void {
    if (this.flushTimer) clearInterval(this.flushTimer)
    this.flushTimer = null
  }

  private track(work: Promise<unknown>): void {
    this.captures.add(work)
    void work
      // Never let a capture failure become an unhandled rejection: it would
      // drop the exchange with no trace of why.
      .catch((error: unknown) => console.warn('[playbug] failed to capture a request', error))
      .finally(() => this.captures.delete(work))
  }

  subscribe(listener: (state: RecorderState) => void): () => void {
    this.listeners.add(listener)
    listener(this.state())
    return () => this.listeners.delete(listener)
  }

  /**
   * What the session holds outside this document, and the reason every meter in
   * the panel adds one of these to what it can see locally.
   *
   * `parked` is what this page has handed over; `shared` is the extension's count
   * across every page, which normally includes `parked` but lags it by one round
   * trip. The larger of the two is the honest answer — a meter that ticks backwards
   * the moment a flush lands reads as data being lost, which is the one thing this
   * product may never look like.
   */
  private counted(field: keyof SessionTotals): number {
    return Math.max(this.parked[field], this.shared?.[field] ?? 0)
  }

  state(): RecorderState {
    return {
      recording: this.recording,
      replaying: this.replaying,
      elapsedMs: this.recording ? Math.round(performance.now() - this.startedAt) : 0,
      exchanges: this.exchanges.length + this.counted('exchanges'),
      errors: this.errorCount + this.counted('errors'),
      actions: this.actions.length + this.counted('actions'),
      domEvents: this.domEvents.length + this.counted('domEvents'),
      buffered: this.ringPrev.length + this.ringCurrent.length,
      bufferedMs: this.bufferedMs(),
      failures: this.holding() ? this.failures : this.failuresSoFar(),
      last: this.last,
      redacted: [...this.redacted],
      // API calls only. Everything the app pulls through `fetch` is tracked — a
      // chunk, a font, an image — because replay has to serve it back, but "Force
      // a state" is a list somebody picks their own endpoint out of, and forty
      // rows of hashed chunk names is not that list. The panel and the widget
      // both render this, so the filter belongs here rather than in each.
      //
      // A forced endpoint stays on the list whatever it is: dropping one would
      // leave it forced with nothing on screen saying so, which is the same lie
      // the eviction guard in `touchEndpoint` refuses to tell.
      endpoints: [...this.endpoints.entries()]
        .filter(([key, value]) => value.force || !isAsset({ url: keyPath(key) }))
        .map(([key, value]) => ({ key, ...value }))
        .sort((a, b) => b.count - a.count),
      untracked: [...this.untracked.values()],
      streams: this.streamCount,
      observed: Math.max(this.observed.length, this.counted('observed')),
      observedEndpoints: this.observedByUrl(),
      replay: this.replaySource
        ? {
            id: this.replaySource.id,
            title: this.replaySource.title,
            served: this.served,
            unmatched: this.unmatched,
            recordedAt: this.replaySource.createdAt,
            recordedBuild: this.replaySource.environment.build,
            currentBuild: this.options.build,
            stale: this.staleReplay(this.replaySource),
          }
        : null,
    }
  }

  /** Whether there is a recording here, running or finished. */
  private holding(): boolean {
    return this.recording || this.stoppedAt > 0
  }

  private bufferedMs(): number {
    const first = (this.ringPrev[0] ?? this.ringCurrent[0]) as { timestamp?: number } | undefined
    return first?.timestamp ? Math.max(0, Date.now() - first.timestamp) : 0
  }

  /** What has gone wrong on a page nobody is recording, from what the browser and the console said. */
  private failuresSoFar(): Failure[] {
    return newestFirst([
      ...this.preLogs.map(({ at, ...entry }) => consoleFailure({ ...entry, t: Math.round(at) })),
      ...this.observed.map(({ at, ...entry }) => observedFailure({ ...entry, t: Math.round(at) })),
    ]).slice(0, FAILURE_LIMIT)
  }

  private noteFailure(failure: Failure | null): void {
    if (failure) this.failures = newestFirst([failure, ...this.failures]).slice(0, FAILURE_LIMIT)
  }

  /**
   * Replay serves recorded responses whatever has happened to the app since, so
   * a session old enough — or recorded on another build — is a bug that may not
   * exist any more. Say so instead of letting someone debug a ghost.
   */
  private staleReplay(capsule: Replay): boolean {
    const build = this.options.build
    if (build && capsule.environment.build && build !== capsule.environment.build) return true
    return Date.now() - capsule.createdAt > STALE_AFTER_MS
  }

  private emit(): void {
    const state = this.state()
    for (const listener of this.listeners) listener(state)
  }

  // ── surviving a reload ────────────────────────────────────────────────────

  /**
   * Parks the last slice where the next document in this tab can find it, and
   * leaves a pointer to the session behind. Called from `pagehide`, the last
   * event that fires on a reload — `beforeunload` would do the same job and cost
   * the page its bfcache entry.
   *
   * Only the tail: the rest of the recording is already in the link. And under
   * the key the flush below would have used, so if that asynchronous flush does
   * reach the service worker on the way out, re-parking overwrites it instead of
   * putting a second copy of the same two seconds into the capsule.
   */
  private keepForReload(): void {
    if (!this.recording) return
    // Best effort, and usually the one that wins: a tab switch or a hidden tab
    // flushes cleanly, and only a document actually being torn down races.
    const key = this.sliceKey()
    const tail = this.tailSlice()
    // Parked first, so `this.parked` below already counts the tail: the next
    // document re-parks it under the same key, and a key that is already there is
    // not counted twice.
    this.flushSlice()
    try {
      const kept = { v: 2, id: this.sessionId, startedAt: this.startedWall, key, slice: tail, totals: this.parked }
      let json = JSON.stringify(kept)
      if (json.length > RESUME_BUDGET) {
        // Bodies are most of the size and the least of the value here: what
        // survives is the shape of the last seconds — what was called, what it
        // answered, what the page said. Said in the session's own console, not
        // swallowed.
        this.log(
          'warn',
          '[playbug] the page reloaded mid-recording and the last seconds were too large to carry whole: those response bodies were dropped.',
        )
        json = JSON.stringify({
          ...kept,
          slice: {
            ...tail,
            dom: [],
            exchanges: tail.exchanges.map(exchange => ({
              ...exchange,
              reqBody: undefined,
              resBody: undefined,
              truncated: true,
            })),
          },
        })
      }
      sessionStorage.setItem(RESUME_KEY, json)
    } catch (error) {
      // Storage denied, or full past the point the trim helped. At most the last
      // slice is at risk, and only if the flush above did not get out — but say so.
      console.warn('[playbug] the last seconds of this recording may not survive the reload', error)
    }
  }

  /** What `flushSlice` is about to hand over, without handing it over. */
  private tailSlice(): Slice {
    return {
      exchanges: this.exchanges,
      logs: this.logs,
      actions: this.actions,
      frames: this.frames,
      observed: this.observed
        .filter(entry => entry.n > this.observedFlushed)
        .map(({ at, n: _n, ...entry }) => ({ ...entry, at: this.wall(at) })),
      untracked: [...this.untracked.values()],
      redacted: [...this.redacted],
      errors: this.errorCount,
      dom: this.domEvents,
    }
  }

  /** A recording that ended on purpose has nothing to resume. */
  private forgetReload(): void {
    try {
      sessionStorage.removeItem(RESUME_KEY)
    } catch {
      // Denied storage is why there was nothing to remove.
    }
  }

  /**
   * Picks a recording back up on the page load after a reload, synchronously,
   * before the app has asked for anything.
   *
   * This is the fast path and not the only one: a page the session reached some
   * other way — a new tab, another origin — is told about it by the extension a
   * beat later, through `join`. Here the pointer is already in this tab's own
   * storage, so the interceptor is in place before the first request rather than
   * after it, and a reload is how most bugs get reproduced.
   *
   * Read once — the entry is removed before it is parsed — so a page that reloads
   * in a crash loop cannot keep resurrecting the same session, and a malformed
   * entry costs one load rather than every load.
   */
  private resumeAfterReload(): void {
    let kept: Record<string, unknown> | null = null
    try {
      const stored = sessionStorage.getItem(RESUME_KEY)
      if (!stored) return
      sessionStorage.removeItem(RESUME_KEY)
      kept = JSON.parse(stored) as Record<string, unknown>
    } catch {
      return
    }
    const startedAt = kept?.v === 2 ? Number(kept.startedAt) : Number.NaN
    const id = String(kept?.id ?? '')
    if (!id || !Number.isFinite(startedAt)) return

    // Visible, not `this.owner`: a tab QA is not looking at can still navigate
    // under them — a redirect, a meta refresh, a timer — and the resumed document
    // would arm rrweb while the tab they *are* looking at is already recording it.
    // Two recorders means two node-id spaces in one stream, and a replay that
    // rebuilds the wrong document mid-session. The extension corrects ownership a
    // round trip later; this closes the window in front of it.
    this.join({ id, startedAt, totals: noTotals() }, document.visibilityState === 'visible', RELOAD_NOTE)
    if (!this.recording) return

    // What the last document had already handed to the link. Without this the
    // panel's meters restart at the reload — the capsule is whole either way, but
    // a request count that drops from 40 to 2 is exactly what losing the session
    // would look like, and QA cannot tell the difference.
    const totals = kept.totals as SessionTotals | undefined
    if (totals) this.parked = { ...noTotals(), ...totals }

    // The tail the dying document could not be sure it got out. Straight back into
    // the link under its own key, so this page holds nothing it did not record and
    // a flush that did land is overwritten rather than doubled.
    const slice = kept.slice as Slice | undefined
    const key = String(kept.key ?? '')
    if (!slice || !key) return
    this.track(
      this.link.put(id, key, slice).then(stored => {
        if (stored) return
        // Nowhere to park it, so carry it: this document owns it now.
        this.absorb([slice])
        this.emit()
      }),
    )
  }

  // ── recording ─────────────────────────────────────────────────────────────

  start(): void {
    this.patch()
    this.recording = true
    this.startedAt = performance.now()
    this.startedWall = Date.now()
    this.stoppedAt = 0
    this.newSession()
    this.exchanges = []
    // Seeded, not emptied: what the page said before QA pressed Record is part of
    // the report, and usually the part that explains it.
    this.logs = this.drainPreLogs()
    this.failures = newestFirst(this.logs.map(consoleFailure))
    this.actions = []
    this.preActions = []
    this.frames = []
    this.streamBudget = MAX_STREAM_BYTES
    this.streamCount = 0
    this.redacted.clear()
    this.errorCount = 0
    this.note('route', here(), 'recording started')

    // rrweb is already running if the buffer is on, and it keeps running: the
    // recording is a continuation of the same stream, so the buffered prefix and
    // what happens next play as one recording rather than two glued together.
    this.armDom()
    this.domEvents = [...this.ringPrev, ...this.ringCurrent]
    this.ringPrev = []
    this.ringCurrent = []
    this.startFlushing()
    // Everyone else has to hear about it: the session belongs to the browser now,
    // not to this page, and the next tab QA opens picks it up from there.
    this.options.onSession?.({ id: this.sessionId, startedAt: this.startedWall, totals: noTotals() })
    this.emit()
  }

  stop(): void {
    this.forgetReload()
    this.flushPending()
    this.stoppedAt = performance.now()
    this.recording = false
    this.stopFlushing()
    // What this page still holds stays here: it is the page that sends the session, and
    // `settle()` merges it. Every other page is told by the extension to hand its own
    // over, which is what `onSession(null)` sets off.
    this.options.onSession?.(null)
    // Restarted rather than stopped: rrweb only snapshots on its own schedule, so
    // a buffer that carried on from here would hold mutations with no snapshot in
    // front of them — unplayable — until the next checkout came round.
    this.armDom(true)
    this.emit()
  }

  /**
   * Takes what this page was already keeping as a finished recording, for the bug somebody
   * has just seen and did not press Record for: the DOM buffer, the console, what they did,
   * and the list of requests. The requests have no answers in them, because nothing on
   * this page was patched to read any.
   *
   * Its zero is where the DOM buffer starts, so the replay and everything timed against it
   * line up. Without a DOM buffer it is the oldest thing there is.
   */
  takeBuffer(): void {
    if (this.recording || this.replaying || this.stoppedAt) return
    const now = performance.now()
    const oldest = Math.min(now, ...this.preActions.map(entry => entry.at), ...this.preLogs.map(entry => entry.at))
    const span = this.bufferedMs() || now - oldest
    this.startedAt = now - span
    this.startedWall = Date.now() - Math.round(span)
    this.stoppedAt = now
    // Nothing was ever parked for it, so there is nothing for `settle()` to read back.
    this.sessionId = ''
    this.settled = true
    this.domEvents = [...this.ringPrev, ...this.ringCurrent]
    this.logs = this.drainPreLogs(this.startedAt)
    this.actions = this.preActions.map(({ at, ...entry }) => ({ ...entry, t: Math.round(at - this.startedAt) }))
    // Nobody moved, so where it is now is where it all happened. A recording says so when it starts.
    if (!this.actions.some(({ kind }) => kind === 'route'))
      this.actions.unshift({ t: 0, kind: 'route', target: here() })
    this.preActions = []
    this.exchanges = []
    this.frames = []
    this.errorCount = this.logs.filter(entry => entry.level === 'error').length
    this.failures = newestFirst([
      ...this.logs.map(consoleFailure),
      ...this.observedEntries().map(observedFailure),
    ]).slice(0, FAILURE_LIMIT)
    this.emit()
  }

  /** Whether somebody pressed Record for what is held here. */
  get recorded(): boolean {
    return this.holding() && Boolean(this.sessionId)
  }

  /** Wall clock at this recording's zero. */
  get zero(): number {
    return this.startedWall
  }

  /** The DOM recording's own name for an element. */
  nodeIdOf(selector: string): number | undefined {
    const element = this.stopDom ? document.querySelector(selector) : null
    const id = element ? record.mirror.getId(element) : -1
    return id > 0 ? id : undefined
  }

  /** Called on every page but the one QA pressed Stop in. */
  leaveSession(): void {
    if (!this.recording) return
    this.flushPending()
    this.stoppedAt = performance.now()
    // Before `recording` goes: a page that is not recording has nothing to flush, so
    // the other way round dropped everything since the last one.
    this.flushSlice()
    this.recording = false
    this.stopFlushing()
    this.forgetReload()
    this.left = this.sessionId
    // The session's counts go with it. This page is not the one that pressed Stop
    // — `stop()` keeps them, because that page is about to describe and file what
    // it recorded — and a page that kept them here would offer QA a report built
    // from numbers it does not hold, over slices the other tab has already drained.
    this.shared = null
    this.parked = noTotals()
    this.sessionId = ''
    this.failures = []
    this.stoppedAt = 0
    this.armDom(true)
    this.emit()
  }

  discard(): void {
    this.forgetReload()
    this.stopFlushing()
    this.stoppedAt = 0
    this.recording = false
    this.exchanges = []
    this.logs = []
    // The pre-recording buffers go too: a discard means the next report starts
    // from nothing, and the console and requests from the session just thrown
    // away are not "what the page did before" any more.
    this.preLogs = []
    this.preActions = []
    this.failures = []
    this.ignoredCount = 0
    this.observed = []
    this.actions = []
    void this.link.clear(this.sessionId || undefined)
    this.sessionId = ''
    this.parked = noTotals()
    this.shared = null
    this.settled = false
    this.domEvents = []
    this.options.onSession?.(null)
    this.armDom(true)
    this.frames = []
    this.streamBudget = MAX_STREAM_BYTES
    this.streamCount = 0
    this.redacted.clear()
    this.errorCount = 0
    this.emit()
  }

  /**
   * An empty state has to match the shape the app expects. A bare `[]` breaks
   * every endpoint that returns an object, so the last real response is reused
   * with its contents hollowed out.
   */
  private emptyBodyFor(method: string, url: string): string {
    const sample = this.endpoints.get(requestKey(method, url, location.href))?.sample
    if (!sample) return '[]'
    try {
      return JSON.stringify(hollow(JSON.parse(sample)))
    } catch {
      return '[]'
    }
  }

  setForce(key: string, force?: ForceMode): void {
    // Forcing an endpoint to fail needs the interceptor even when nothing is
    // being recorded — the panel can ask for one at any time.
    if (force) this.patch()
    const entry = this.endpoints.get(key)
    if (entry) entry.force = force
    this.emit()
  }

  note(kind: ActionEntry['kind'], target: string, detail?: string, nth?: number): void {
    if (kind === 'click' || kind === 'input' || kind === 'submit') this.last = (kind === 'click' && detail) || target
    if (!this.recording) {
      if (this.replaying) return
      this.preActions.push({ t: 0, kind, target, detail, nth, at: performance.now() })
      if (this.preActions.length > PRE_ACTION_LIMIT) this.preActions.shift()
      return
    }
    this.actions.push({ t: this.elapsed(), kind, target, detail, nth })
    this.emit()
  }

  /**
   * QA presses this the instant they see the bug. It lands on the replay
   * timeline, so the developer opens a four-minute session at the moment that
   * matters instead of hunting for it.
   */
  mark(label?: string): void {
    if (this.options.onMark) return this.options.onMark()
    if (!this.recording) return
    this.note('note', label?.trim() || 'Marked by QA')
  }

  log(level: LogEntry['level'], text: string, stack?: string): void {
    if (level === 'error') {
      this.errorCount++
      this.heard?.(text)
    }
    const entry = { t: this.elapsed(), level, text: text.slice(0, 8000), stack, at: performance.now() }
    // Before anyone presses Record, into the ring buffer. The console hook is
    // installed eagerly precisely so a report can carry what the page said
    // before QA reached for the panel — the error that made them open it is
    // almost always already in the past — and this used to drop all of it on the
    // floor, which made a screenshot-only report an empty console.
    if (!this.recording) {
      this.preLogs.push(entry)
      if (this.preLogs.length > PRE_LOG_LIMIT) this.preLogs.shift()
      // So the list of what failed here is right while somebody is looking at it.
      if (level === 'error') this.emit()
      return
    }
    const { at: _at, ...kept } = entry
    this.logs.push(kept)
    this.noteFailure(consoleFailure(kept))
    this.emit()
  }

  /**
   * The buffered console, oldest first, timestamped relative to now: everything
   * before the recording is negative, so the replay scrubber puts it before the
   * first frame instead of pretending it happened at second zero.
   */
  private drainPreLogs(from?: number): LogEntry[] {
    // The recording's own origin when there is one — a page that joined a session
    // already four minutes old has to place its buffered console four minutes in,
    // not at zero. Only a report with no recording behind it measures from now.
    const now = from ?? (this.recording && this.startedAt ? this.startedAt : performance.now())
    const drained = this.preLogs.map(entry => ({ ...entry, t: Math.round(entry.at - now) }))
    this.preLogs = []
    return drained
  }

  private elapsed(): number {
    const until = this.recording || !this.stoppedAt ? performance.now() : this.stoppedAt
    return Math.max(0, Math.round(until - this.startedAt))
  }

  /** Playbug's own API, which is not something the page did. */
  private ours(url: string): boolean {
    return Boolean(this.options.serverOrigin) && url.startsWith(this.options.serverOrigin as string)
  }

  private ignored(url: string): boolean {
    if (this.ours(url)) return true
    return this.capture.ignoreUrls.some(pattern => url.includes(pattern))
  }

  /** Records a request that never produced a response. */
  private failPending(requestId: string): void {
    const banked = this.pending.get(requestId)
    this.pending.delete(requestId)
    if (!banked) return
    this.track(this.recordFailure(banked))
  }

  /**
   * The entry for an endpoint, created if new, and moved to the back of the map
   * so it is the *least recently seen* that gets dropped rather than whichever
   * arrived first. `Map` keeps insertion order, which is the whole trick.
   */
  private touchEndpoint(key: string): { count: number; force?: ForceMode; sample?: string } {
    const seen = this.endpoints.get(key)
    if (seen) {
      this.endpoints.delete(key)
      this.endpoints.set(key, seen)
      return seen
    }

    const entry = { count: 0 }
    this.endpoints.set(key, entry)
    if (this.endpoints.size > ENDPOINT_LIMIT) {
      // Never the ones QA armed: evicting a forced endpoint silently un-forces
      // it while the panel carries on showing it as forced, which is a lie about
      // the state of the page they are testing.
      for (const [oldest, value] of this.endpoints) {
        if (value.force) continue
        this.endpoints.delete(oldest)
        break
      }
    }
    return entry
  }

  /** The recording a request belongs to, asked when it happens rather than once its body is read. */
  private place(): { session: string; startedAt: number } | null {
    return this.recording ? { session: this.sessionId, startedAt: this.startedAt } : null
  }

  /**
   * Files a request under the recording it happened in. Reading a body takes time, and
   * Stop does not wait for it: a page that has left the session by then hands this one
   * over on its own. A session that was thrown away takes it along.
   */
  private keep(session: string, exchange: Exchange): void {
    if (session === this.sessionId) {
      this.exchanges.push(exchange)
      this.noteFailure(requestFailure(exchange))
    } else if (session === this.left) {
      const slice: Slice = {
        exchanges: [exchange],
        logs: [],
        actions: [],
        frames: [],
        observed: [],
        untracked: [],
        redacted: [...this.redacted],
        errors: 0,
        dom: [],
      }
      const key = this.sliceKey()
      this.sliceSeq++
      this.track(
        this.link.put(session, key, slice).then(stored => {
          if (!stored) console.warn('[playbug] a request that finished after Stop could not be added to the recording')
        }),
      )
    }
    this.emit()
  }

  private async recordFailure(banked: PendingRequest): Promise<void> {
    const place = this.place()
    const seen = this.touchEndpoint(requestKey(banked.method, banked.url, location.href))
    seen.count++
    if (!place || !this.capture.recordNetwork) return this.emit()

    const hit = this.redacted
    const options = this.options.redaction
    this.keep(place.session, {
      id: uid(),
      t: Math.round(banked.startedAt - place.startedAt),
      method: banked.method,
      url: redactUrl(banked.url, hit, options),
      status: 0,
      statusText: 'network failure',
      reqHeaders: redactHeaders(banked.headers, hit, options),
      resHeaders: {},
      reqBody: redactBody((await banked.body) || undefined, hit, options),
      duration: Math.round(performance.now() - banked.startedAt),
      failed: true,
      initiator: 'fetch',
    })
  }

  private async capture_(
    request: Request,
    response: Response,
    /** Taken before any await; null when the body could not be cloned. */
    snapshot: Response | null,
    startedAt: number,
    banked: PendingRequest | undefined,
  ): Promise<void> {
    const arrived = this.place()
    const seen = this.touchEndpoint(requestKey(request.method, request.url, location.href))
    seen.count++

    const contentType = response.headers.get('content-type') ?? ''
    const body = snapshot && !BINARY.test(contentType) ? await readText(snapshot) : undefined

    if (contentType.includes('json') && !seen.sample && body && body.length < 65_536) {
      seen.sample = body
    }

    // Or it was still arriving when Record was pressed.
    const place = arrived ?? this.place()
    if (!place || !this.capture.recordNetwork) return this.emit()

    const hit = this.redacted
    const options = this.options.redaction
    const reqBody = await (banked?.body ??
      request
        .clone()
        .text()
        .catch(() => undefined))
    const resBody = body

    const cap = (body: string | undefined) =>
      body !== undefined && body.length > this.capture.maxBodyBytes
        ? { body: body.slice(0, this.capture.maxBodyBytes), truncated: true }
        : { body, truncated: false }

    const req = cap(redactBody(reqBody || undefined, hit, options))
    // Responses carry credentials too — a login or refresh call hands back the
    // very token the request did not have. Redact both sides or neither matters.
    const res = cap(redactBody(resBody || undefined, hit, options))

    this.keep(place.session, {
      id: uid(),
      t: Math.round(startedAt - place.startedAt),
      method: request.method,
      url: redactUrl(request.url, hit, options),
      status: response.status,
      statusText: response.statusText,
      reqHeaders: redactHeaders(headersToObject(request.headers), hit, options),
      resHeaders: redactHeaders(headersToObject(response.headers), hit, options),
      reqBody: req.body,
      resBody: res.body,
      truncated: req.truncated || res.truncated,
      duration: Math.round(performance.now() - startedAt),
      // Reaching here means a response arrived; network failures are recorded
      // by recordFailure() instead.
      failed: false,
      initiator: 'fetch',
    })
  }

  // ── replay ────────────────────────────────────────────────────────────────

  /** Requests the page is still waiting for. What a walk waits on before its next step. */
  get waitingFor(): number {
    return this.pending.size
  }

  loadReplay(capsule: Replay): void {
    // Before anything else: the app's first request has to meet the interceptor,
    // and in a replay that request is usually the one the recording answers.
    this.patch()
    this.replaySource = capsule
    this.script.clear()
    this.loose.clear()
    this.cursor.clear()
    for (const exchange of capsule.exchanges) {
      const loose = requestKey(exchange.method, exchange.url, location.href)
      const exact = replayKey(exchange.method, exchange.url, exchange.reqBody, location.href)
      this.loose.set(loose, [...(this.loose.get(loose) ?? []), exchange])
      if (exact !== loose) this.script.set(exact, [...(this.script.get(exact) ?? []), exchange])
    }
    this.streams = streamsByKey(capsule.frames ?? [], location.href)
    this.streamCursor.clear()
    this.replaying = true
    this.served = 0
    this.unmatched = 0
    // Nobody is going to file a bug from a replay tab, so stop paying for the
    // buffer in it.
    this.armDom(true)
    this.emit()
  }

  exitReplay(): void {
    this.replaying = false
    this.replaySource = null
    this.emit()
  }

  /**
   * Body first, path second. One GraphQL endpoint carries every operation, and
   * on the path alone they are the same request — whichever ran first would be
   * served for all of them. An exact body match picks the right one; anything
   * whose body has drifted (a new id, a timestamp) still falls back to the
   * order-based behaviour rather than missing the capsule entirely.
   */
  private match(method: string, url: string, body?: string): Exchange | undefined {
    const exact = body ? replayKey(method, url, body, location.href) : null
    const key = exact && this.script.has(exact) ? exact : requestKey(method, url, location.href)
    const list = this.script.get(key) ?? this.loose.get(key)
    if (!list?.length) {
      this.unmatched++
      this.emit()
      return undefined
    }
    const index = this.cursor.get(key) ?? 0
    this.cursor.set(key, index + 1)
    this.served++
    this.emit()
    // Past the end, repeat the last one so polling and refetches stay sane.
    return list[Math.min(index, list.length - 1)]
  }

  // ── page hooks ────────────────────────────────────────────────────────────

  private noteUntracked(kind: Untracked['kind'], url: string): void {
    const key = `${kind} ${url}`
    const seen = this.untracked.get(key)
    if (seen) {
      seen.count++
      return
    }
    this.untracked.set(key, { kind, url, count: 1 })
    this.emit()
  }

  /**
   * `@mswjs/interceptors` emits for fetch and XHR only. WebSocket and
   * EventSource are wrapped here instead: recorded frame by frame while
   * recording, and during replay answered from the capsule rather than from the
   * network — a page whose data arrives over a socket used to replay as a blank.
   *
   * A Proxy rather than a subclass: statics, the prototype chain and
   * `instanceof` all survive, so an app cannot tell it has been wrapped.
   */
  private hookTransports(): void {
    for (const transport of ['websocket', 'eventsource'] as const) {
      const name = transport === 'websocket' ? 'WebSocket' : 'EventSource'
      const native = (window as unknown as Record<string, unknown>)[name]
      if (typeof native !== 'function') continue
      const Transport = native as new (...args: unknown[]) => EventTarget
      ;(window as unknown as Record<string, unknown>)[name] = new Proxy(Transport, {
        construct: (target, args) => {
          const url = String(args[0] ?? '')
          if (this.ignored(url)) return Reflect.construct(target, args)
          const redacted = redactUrl(url, this.redacted, this.options.redaction)
          if (this.replaying) {
            const recorded = this.matchStream(transport, url)
            // Nothing recorded for this endpoint: fall through to the real
            // network, exactly as an unmatched fetch does.
            if (recorded) return replayStream(target, redacted, recorded)
          }
          const socket = Reflect.construct(target, args) as EventTarget
          this.watchStream(transport, redacted, socket)
          return socket
        },
      })
    }

    // A controlled page's requests can be answered by its service worker before
    // they ever reach our patch, so that traffic is invisible to both halves.
    const worker = navigator.serviceWorker
    if (!worker) return
    const noteController = () => worker.controller && this.noteUntracked('serviceworker', worker.controller.scriptURL)
    noteController()
    worker.addEventListener('controllerchange', noteController)
  }

  /** One recorded connection per socket the app opens, in the order it opened them. */
  private matchStream(transport: StreamFrame['transport'], url: string): StreamFrame[] | undefined {
    const key = streamKey(transport, url, location.href)
    const groups = this.streams.get(key)
    if (!groups?.length) {
      this.unmatched++
      this.emit()
      return undefined
    }
    const index = this.streamCursor.get(key) ?? 0
    this.streamCursor.set(key, index + 1)
    this.served++
    this.emit()
    // Past the end, repeat the last connection: a page that reconnects on a
    // timer would otherwise go silent halfway through the replay.
    return groups[Math.min(index, groups.length - 1)]
  }

  /**
   * Frames are only kept while recording, but the socket is watched from the
   * moment it is constructed — one opened at page load is usually the one
   * streaming the data QA is about to record.
   */
  private watchStream(transport: StreamFrame['transport'], url: string, socket: EventTarget): void {
    const c = uid()
    const add = socket.addEventListener.bind(socket)
    /** Which recording this connection has been counted in — a socket left open
        across Stop and Start again belongs to both. */
    let countedIn = -1

    const body = (data: unknown): Partial<StreamFrame> => {
      // Binary frames are neither text nor redactable: note that one arrived.
      if (typeof data !== 'string') return { truncated: true }
      const over = data.length > MAX_FRAME_BYTES
      return {
        data: redactBody(over ? data.slice(0, MAX_FRAME_BYTES) : data, this.redacted, this.options.redaction),
        truncated: over || undefined,
      }
    }

    const push = (kind: StreamFrame['kind'], extra: Partial<StreamFrame> = {}): void => {
      if (!this.recording || !this.capture.recordNetwork || this.streamBudget <= 0) return
      const frame: StreamFrame = { t: this.elapsed(), c, transport, url, kind, ...extra }
      // The 64 covers the envelope; this is a budget, not an accounting exercise.
      this.streamBudget -= (frame.data?.length ?? 0) + 64
      this.frames.push(frame)
      if (countedIn !== this.startedAt) {
        countedIn = this.startedAt
        this.streamCount++
      }
      // Said in the session's own console log, where a developer will see it,
      // rather than dropping the rest of the stream in silence.
      if (this.streamBudget <= 0)
        this.log(
          'warn',
          `[playbug] ${url} filled the stream frame budget; later frames on this session are not recorded`,
        )
      this.emit()
    }

    add('open', () => push('open'))
    add('error', () => push('error'))
    add('message', event => push('in', body((event as MessageEvent).data)))

    if (transport === 'websocket') {
      add('close', event => push('close', { code: (event as CloseEvent).code }))
      const ws = socket as WebSocket
      const send = ws.send.bind(ws)
      ws.send = data => {
        push('out', body(data))
        send(data)
      }
      return
    }

    // A named SSE event reaches neither `message` nor `onmessage`; the only way
    // to see one is to have subscribed to it, so tee whatever the app subscribes
    // to. Our own listeners go through the bound `add` or this would recurse.
    const subscribed = new Set(['open', 'error', 'message'])
    socket.addEventListener = (
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ) => {
      if (!subscribed.has(type)) {
        subscribed.add(type)
        add(type, event => push('in', { event: type, ...body((event as MessageEvent).data) }))
      }
      add(type, listener, options)
    }
  }

  private hookConsole(): void {
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      // oxlint-disable-next-line no-console -- intercepting console is the feature.
      const original = console[level].bind(console)
      console[level] = (...args: unknown[]) => {
        this.log(level, args.map(stringify).join(' '))
        original(...args)
      }
    }
  }

  private hookErrors(): void {
    addEventListener('error', event => this.log('error', String(event.message), event.error?.stack))
    addEventListener('unhandledrejection', event =>
      this.log('error', `Unhandled rejection: ${stringify(event.reason)}`, (event.reason as Error)?.stack),
    )
  }

  private hookInteractions(): void {
    const routed = () => this.note('route', here())
    for (const method of ['pushState', 'replaceState'] as const) {
      const original = history[method].bind(history)
      history[method] = (...args: Parameters<History['pushState']>) => {
        original(...args)
        routed()
      }
    }
    addEventListener('popstate', routed)
    addEventListener('hashchange', routed)
    /** Playbug's own overlay, up while somebody drags a box or points at something. */
    const overlay = (e: Event) => Boolean((e.target as Element | null)?.closest?.('[data-playbug-overlay]'))
    addEventListener(
      'click',
      e =>
        overlay(e) ||
        this.note('click', describeElement(e.target as Element), saidOn(e.target as Element), which(e.target)),
      true,
    )
    addEventListener('submit', e => this.note('submit', describeElement(e.target as Element)), true)
    addEventListener(
      'change',
      e => {
        const el = e.target as HTMLInputElement
        this.note('input', describeElement(el), safeValue(el), which(el))
      },
      true,
    )
    addEventListener(
      'keydown',
      e => {
        // Ctrl/Cmd+Shift+M: mark the moment. Chosen because nothing in a normal
        // app binds it, and QA needs a hand already on the keyboard.
        if (e.shiftKey && (e.metaKey || e.ctrlKey) && (e.key === 'm' || e.key === 'M')) {
          e.preventDefault()
          this.mark()
          return
        }
        if (e.key === 'Enter' || e.key === 'Escape') this.note('key', describeElement(e.target as Element), e.key)
      },
      true,
    )
  }

  // ── output ────────────────────────────────────────────────────────────────

  /**
   * Requests still outstanding when recording stops did not complete. Flushing
   * them as failures is what makes "the page just hung" visible in a session.
   */
  private flushPending(): void {
    for (const [requestId, banked] of this.pending) {
      this.pending.delete(requestId)
      this.track(this.recordFailure(banked))
    }
  }

  build(
    meta: Pick<Capsule, 'title' | 'note' | 'reporter' | 'severity' | 'tags'> &
      Partial<Pick<Capsule, 'shots' | 'steps' | 'expected' | 'actual' | 'area'>>,
  ): Capsule {
    this.flushPending()
    // A report sent without ever pressing Record — screenshots and a sentence —
    // still has a console behind it. This is the only place that buffer can
    // reach the capsule, since `start()` never ran to seed it.
    if (!this.logs.length) this.logs = this.drainPreLogs()
    // Silence is the failure mode: a capsule built without `settle()` holds only
    // what this document happens to still have, and renders as a short session
    // that is missing every other page QA visited.
    if (this.sessionId && !this.settled) {
      console.warn('[playbug] built before settle(): the parked half of this session is not in the capsule')
    }
    return {
      id: uid() + uid().slice(0, 2),
      createdAt: Date.now(),
      steps: '',
      expected: '',
      actual: '',
      area: '',
      pointed: [],
      ...meta,
      status: 'open',
      environment: {
        url: location.href,
        route: location.pathname + location.search,
        build: this.options.build,
        viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
        userAgent: navigator.userAgent,
        platform: navigator.platform,
        language: navigator.language,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
      exchanges: this.exchanges,
      logs: this.logs,
      actions: this.actions,
      domEvents: this.domEvents,
      // Screenshots are taken by the extension, not the recorder: cropping needs
      // chrome.tabs.captureVisibleTab, which no page-world script can reach.
      shots: meta.shots ?? [],
      untracked: [...this.untracked.values()],
      // Kept whether or not anything was recorded: during a recording these are
      // the same calls as `exchanges` minus the bodies, and before it they are
      // the only trace there is.
      observed: this.observedEntries(),
      frames: this.frames,
      redacted: [...this.redacted],
      errorCount: this.errorCount,
      durationMs: this.elapsed(),
      jira: null,
    }
  }

  serialise(capsule: Capsule): string {
    return fit(capsule, this.capture.maxCapsuleBytes)
  }
}

/**
 * Stands in for a socket the app opens while replay is armed: it answers from
 * the capsule and never touches the network.
 *
 * Its prototype is the real constructor's, so `instanceof WebSocket` still
 * holds — but every property an app touches is defined as an own property here,
 * because the native accessors (`readyState`, `onmessage`) throw on an object
 * that has none of the internal slots a real socket does.
 */
function replayStream(
  Transport: new (...args: unknown[]) => EventTarget,
  url: string,
  frames: StreamFrame[],
): EventTarget {
  const socket = new EventTarget()
  const dispatch = socket.dispatchEvent.bind(socket)
  const listen = socket.addEventListener.bind(socket)
  const unlisten = socket.removeEventListener.bind(socket)
  Object.setPrototypeOf(socket, Transport.prototype)

  const self = socket as unknown as Record<string, unknown>
  const websocket = frames[0]?.transport === 'websocket'
  const timers: ReturnType<typeof setTimeout>[] = []
  const closedState = websocket ? 3 : 2

  const define = (key: string, value: unknown): void => {
    Object.defineProperty(socket, key, { configurable: true, writable: true, enumerable: true, value })
  }
  define('url', url)
  define('readyState', 0)
  define('binaryType', 'blob')
  define('bufferedAmount', 0)
  define('protocol', '')
  define('extensions', '')
  define('withCredentials', false)
  // What the app sends has nowhere to go: the other end of this socket is a
  // recording. Its own sends are in the capsule as `out` frames.
  define('send', () => {})
  define('close', () => {
    for (const timer of timers) clearTimeout(timer)
    self.readyState = closedState
  })

  // `onmessage = fn` goes through an accessor on the real prototype, which would
  // throw here, so each handler property gets its own backed by addEventListener.
  for (const name of ['open', 'message', 'error', 'close']) {
    let current: EventListener | null = null
    Object.defineProperty(socket, `on${name}`, {
      configurable: true,
      get: () => current,
      set: (fn: unknown) => {
        if (current) unlisten(name, current)
        current = typeof fn === 'function' ? (fn as EventListener) : null
        if (current) listen(name, current)
      },
    })
  }

  let origin = ''
  try {
    origin = new URL(url, location.href).origin
  } catch {
    /* a url we cannot parse still replays; only the event's origin is missing */
  }

  // Gaps between frames are kept as recorded, measured from the first one: a
  // stream that trickled in over ten seconds trickles in over ten seconds again,
  // because an app that batches or debounces behaves differently if it arrives
  // all at once.
  const base = frames[0]?.t ?? 0
  for (const frame of frames) {
    if (frame.kind === 'out') continue
    timers.push(
      setTimeout(
        () => {
          if (frame.kind === 'open') {
            self.readyState = 1
            dispatch(new Event('open'))
          } else if (frame.kind === 'in') {
            dispatch(new MessageEvent(frame.event || 'message', { data: frame.data ?? '', origin }))
          } else if (frame.kind === 'error') {
            dispatch(new Event('error'))
          } else {
            self.readyState = closedState
            dispatch(
              typeof CloseEvent === 'function'
                ? new CloseEvent('close', { code: frame.code ?? 1000, wasClean: (frame.code ?? 1000) === 1000 })
                : new Event('close'),
            )
          }
        },
        Math.max(0, frame.t - base),
      ),
    )
  }
  return socket
}

/** Same shape, no contents: `{items:[…],total:9}` becomes `{items:[],total:0}`. */
function hollow(value: unknown): unknown {
  if (Array.isArray(value)) return []
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, hollow(inner)]))
  }
  if (typeof value === 'string') return ''
  if (typeof value === 'number') return 0
  if (typeof value === 'boolean') return false
  return null
}

/** `clone()` throws once a body is consumed, so this must run before any await. */
function cloneBody(response: Response): Response | null {
  try {
    return response.clone()
  } catch {
    return null
  }
}

async function readText(response: Response): Promise<string | undefined> {
  try {
    return await response.text()
  } catch {
    return undefined
  }
}

function headersToObject(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {}
  headers.forEach((value, key) => {
    out[key] = value
  })
  return out
}

function stringify(value: unknown): string {
  if (typeof value === 'string') return value
  if (value instanceof Error) return `${value.name}: ${value.message}`
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

/** Never record what was typed into a credential or contact field. */
function safeValue(el: HTMLInputElement): string {
  const type = (el.type || '').toLowerCase()
  if (['password', 'email', 'tel'].includes(type)) return '«redacted»'
  if (type === 'checkbox' || type === 'radio') return String(el.checked)
  return (el.value ?? '').slice(0, 40)
}
