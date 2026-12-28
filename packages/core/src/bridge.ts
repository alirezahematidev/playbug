import type { ActionEntry, Exchange, LogEntry, Observed, Shot, StreamFrame, Untracked } from './capsule.js'
import type { CaptureSettings } from './settings.js'

/**
 * Wire protocol between the page-world agent and whatever is driving it
 * (the extension side panel, or the in-page widget). Shared here so both ends
 * fail to compile rather than fail at runtime when it changes.
 */

export const AGENT_SOURCE = 'playbug-agent'
export const PANEL_SOURCE = 'playbug-panel'

export interface RecorderStateMessage {
  source: typeof AGENT_SOURCE
  type: 'state'
  state: unknown
}

/** The answer to `pack`: everything this session recorded, with nothing written about it yet. */
export interface CapsuleReadyMessage {
  source: typeof AGENT_SOURCE
  type: 'capsule'
  payload: string
  /** Wall clock at the capsule's zero, so what was kept outside the page can be placed in it. */
  startedAt: number
  /** Whether somebody pressed Record, or this is only what the page was already keeping. */
  live: boolean
  /** Requests the project asked Playbug to leave alone. */
  ignored: number
}

/** The recording could not be put together. It is still in the page, so asking again is worth it. */
export interface PackFailedMessage {
  source: typeof AGENT_SOURCE
  type: 'packFailed'
  error: string
}

/** The mark shortcut, pressed in the page. The extension keeps the marks, so it only says when. */
export interface MarkMessage {
  source: typeof AGENT_SOURCE
  type: 'mark'
}

/** The answer to `findNode`. No `nodeId` when the DOM is not being recorded here. */
export interface NodeFoundMessage {
  source: typeof AGENT_SOURCE
  type: 'node'
  id: number
  nodeId?: number
}

export interface AgentReadyMessage {
  source: typeof AGENT_SOURCE
  type: 'ready'
  href: string
}

/**
 * Answer to `shot` and to `fullShot`. It comes from the content script rather
 * than the agent — capturing a tab needs `chrome.tabs.captureVisibleTab`, which
 * the page world cannot reach.
 */
export interface ShotTakenMessage {
  source: typeof AGENT_SOURCE
  type: 'shot'
  shot?: Shot
  /** Absent on a cancelled drag: nothing failed, so the panel says nothing. */
  error?: string
}

export type AgentMessage =
  | RecorderStateMessage
  | CapsuleReadyMessage
  | PackFailedMessage
  | MarkMessage
  | NodeFoundMessage
  | AgentReadyMessage
  | ShotTakenMessage
  | LinkMessage
  | SessionChangeMessage

export interface CommandMessage {
  source: typeof PANEL_SOURCE
  type:
    | 'start'
    | 'stop'
    | 'discard'
    | 'requestState'
    | 'exitReplay'
    | 'mark'
    | 'shot'
    | 'fullShot'
    /** Takes what the page was already keeping as a finished recording, with no Record pressed. */
    | 'report'
    /** Hands over the finished recording. Nothing is uploaded: the panel holds it from here. */
    | 'pack'
    /** Lets somebody click the element that is wrong, or the one whose text must not leave. */
    | 'point'
    | 'pickText'
}

/** Which node of the DOM recording an element is, so a replay can highlight it. */
export interface FindNodeMessage {
  source: typeof PANEL_SOURCE
  type: 'findNode'
  id: number
  selector: string
}

/**
 * Open the markup editor over the page, on the screenshot given. The answer comes
 * back as a `shot` message, like every other capture — a cancel answers with
 * neither shot nor error, the same shape a cancelled drag uses.
 */
export interface EditMessage {
  source: typeof PANEL_SOURCE
  type: 'edit'
  shot: Shot
}

export interface ForceMessage {
  source: typeof PANEL_SOURCE
  type: 'setForce'
  key: string
  force?: 'slow' | 'fail' | 'empty' | 'offline'
}

export interface ConfigureMessage {
  source: typeof PANEL_SOURCE
  type: 'configure'
  serverUrl: string
  /**
   * How to record this site. No credential is ever in this message: it is posted into
   * the page, where every script can read it.
   */
  config?: { capture: CaptureSettings; redaction: { extraKeys: string[]; extraHeaders: string[] } }
}

export type PanelMessage =
  | CommandMessage
  | ForceMessage
  | FindNodeMessage
  | ConfigureMessage
  | EditMessage
  | LinkResultMessage
  | SessionStateMessage

// ── a recording that spans tabs ───────────────────────────────────────────────
//
// The recorder lives in a page, and a page is one document in one tab. A session
// is not: QA follows a bug from a list into a detail page, out to a payment
// provider and back, in three tabs. So the recording itself is held outside any
// page — in the extension's service worker, which is the only part of this that
// outlives a navigation — and each document flushes what it has seen into it.
//
// Two consequences worth knowing before changing anything here:
//
//   * **Flushes are frequent and small, never one big handoff.** A page parks
//     its slice every couple of seconds. The tempting design — hand the whole
//     recording over at `pagehide` — loses the entire session whenever that last
//     asynchronous write does not make it out of a document that is being torn
//     down, and this product's failure mode is already silence. Losing two
//     seconds is a gap; losing the session is the bug report QA cannot re-file.
//
//   * **Only one document records the DOM at a time.** rrweb numbers nodes per
//     recorder, so two pages recording at once produce two id spaces in one
//     stream and a replay that mutates nodes belonging to another document.
//     The worker names an owner — the active tab — and everyone else keeps
//     recording network and console but stops rrweb.

/** Running counts over every slice parked for a session, for the panel's meters. */
export interface SessionTotals {
  exchanges: number
  logs: number
  actions: number
  domEvents: number
  frames: number
  observed: number
  errors: number
}

/** Something that went wrong, as the panel lists it for somebody to say "this one is the bug". */
export interface Failure {
  kind: 'request' | 'console'
  /**
   * The exchange's id. A console line has none of its own until the session is put
   * together, so while it is live this is its time and its text.
   */
  ref: string
  /** ms since recording started. Negative for what happened before. */
  t: number
  /** A path, or the first line of an error. */
  label: string
  /** Absent when the call was only seen in the browser's resource timeline. */
  method?: string
  /** 0 when nothing answered. Absent for a console line. */
  status?: number
}

export interface LiveSession {
  id: string
  /** Wall clock at Record. Every document rebases its own clock onto this. */
  startedAt: number
  totals: SessionTotals
}

/**
 * One document's contribution to a session, as it is parked and read back.
 * Deliberately plain data: it is structure-cloned through two worlds and stored
 * by a service worker that never looks inside it.
 */
export interface Slice {
  exchanges: Exchange[]
  logs: LogEntry[]
  actions: ActionEntry[]
  frames: StreamFrame[]
  /** Wall clock, not `performance.now()`: the next document's clock starts again at zero. */
  observed: (Observed & { at: number })[]
  untracked: Untracked[]
  redacted: string[]
  errors: number
  dom: unknown[]
}

/** What a slice holds, so the worker can keep a session's totals without parsing it. */
export function sliceCounts(slice: Slice): SessionTotals {
  return {
    exchanges: slice.exchanges?.length ?? 0,
    logs: slice.logs?.length ?? 0,
    actions: slice.actions?.length ?? 0,
    frames: slice.frames?.length ?? 0,
    observed: slice.observed?.length ?? 0,
    domEvents: slice.dom?.length ?? 0,
    errors: slice.errors ?? 0,
  }
}

/**
 * Where a document parks what it has recorded. Two implementations, and the
 * difference is the whole point: `localLink` is IndexedDB in the page, which is
 * all a plain `<script>` install has and is enough because that recording never
 * leaves the tab; the extension supplies one that reaches the service worker,
 * which is the only store a second tab on a second origin can read.
 *
 * Every method resolves rather than rejects, and says so when it failed. A recorder that cannot park has to
 * degrade to holding its slice in memory, never to breaking the page.
 */
export interface SessionLink {
  /** Parks one slice. `false` means it was refused and the caller still owns it. */
  put(session: string, key: string, slice: unknown): Promise<boolean>
  /**
   * Every slice parked for this session, or `null` when they could not be read: an empty
   * list there would upload as a session in which nothing happened. Reading deletes
   * nothing, because the answer can still be lost on its way back.
   */
  drain(session: string): Promise<unknown[] | null>
  /** Drops this session's slices, plus whatever a crashed tab abandoned. */
  clear(session?: string): Promise<void>
}

/** Agent → content script: one `SessionLink` call, answered by `LinkResultMessage`. */
export interface LinkMessage {
  source: typeof AGENT_SOURCE
  type: 'link'
  id: number
  op: 'put' | 'drain' | 'clear'
  session: string
  key?: string
  slice?: unknown
  /** What is in `slice`, so the worker can keep totals without parsing it. */
  counts?: Partial<SessionTotals>
  /** What went wrong in `slice`, so another tab's panel can list it. */
  failures?: Failure[]
}

export interface LinkResultMessage {
  source: typeof PANEL_SOURCE
  type: 'linkResult'
  id: number
  ok: boolean
  slices?: unknown[]
}

/** Agent → content script: Record was pressed here, or the session ended here. */
export interface SessionChangeMessage {
  source: typeof AGENT_SOURCE
  type: 'session'
  session: LiveSession | null
}

/**
 * Content script → agent: the session as the worker holds it, and whether this
 * document is the one that should be recording the DOM. Sent on page load and
 * again on every change, so joining a live session and being handed the DOM are
 * the same message.
 */
export interface SessionStateMessage {
  source: typeof PANEL_SOURCE
  type: 'sessionState'
  session: LiveSession | null
  owner: boolean
}
