import {
  type ActionEntry,
  type Capsule,
  type Exchange,
  isAsset,
  type LogEntry,
  type Observed,
  originOf,
  unrecordedCalls,
} from '@playbug/core'

/**
 * A session read the way a developer reads a bug report: what QA did, in order,
 * and what the app did in answer to each of those things.
 *
 * Everything here is derived from arrays every capsule already carries — nothing
 * is recorded for it — so a capsule uploaded a year ago reads the same way as one
 * uploaded today. It is pure on purpose: the overview, the steps tab and the copied
 * text are three renderings of one reading, and the three must never disagree
 * about which click a failing request followed.
 */

/** One thing QA did, as a sentence. */
export interface Step {
  t: number
  kind: ActionEntry['kind']
  /** "Clicked", "Typed", "Opened". */
  verb: string
  /** What it was done to, as the page labelled it — “Pay now”, #email, [checkout]. */
  subject: string
  /** The element, when the label came from its text: "button", "div". */
  element?: string
  /** Trailing words: what was typed into it, the key, "in another tab". */
  detail?: string
  /** A route step onto a different host from the one before it. */
  moved?: boolean
  /** Numbered from 1, in the order QA did them. */
  n: number
}

/**
 * `describeElement` in core writes one of four shapes, and this reads them back:
 * `[testid]`, `#id`, `tag "label"`, or a bare `tag`. The label is the part QA
 * recognises — it is the text on the thing they pressed — so it leads.
 */
function subjectOf(target: string): { subject: string; element?: string } {
  const labelled = /^([a-z][\w-]*) "(.*)"$/s.exec(target)
  if (labelled) return { subject: `“${labelled[2]}”`, element: labelled[1] }
  if (/^[a-z][\w-]*$/.test(target)) return { subject: `a ${target}` }
  return { subject: target }
}

/** What a route step says about how QA got to the page. */
const arrivals: Record<string, string> = {
  'recording started': 'Started recording on',
  'page reloaded': 'Reloaded',
  'moved here': 'Switched to',
}

/**
 * A path, with the host only where it changes: the first page names its host,
 * and so does every page on a different one — "the shop, four pages, then the
 * payment provider" is how a journey is told.
 */
function pageLabel(
  url: string,
  previousOrigin: string | null,
): { label: string; origin: string | null; moved: boolean } {
  const origin = originOf(url)
  // An older capsule recorded a bare path. Nothing to compare, nothing to hide.
  if (!origin) return { label: url, origin: previousOrigin, moved: false }
  const parsed = new URL(url)
  const path = parsed.pathname + parsed.search + parsed.hash
  const moved = previousOrigin !== null && origin !== previousOrigin
  return { label: previousOrigin === origin ? path : origin + path, origin, moved }
}

export function describeSteps(actions: ActionEntry[]): Step[] {
  let origin: string | null = null
  return [...actions]
    .sort((a, b) => a.t - b.t)
    .map((action, index) => {
      const n = index + 1
      if (action.kind === 'route') {
        const page = pageLabel(action.target, origin)
        origin = page.origin
        return {
          t: action.t,
          kind: action.kind,
          verb: arrivals[action.detail ?? ''] ?? 'Went to',
          subject: page.label,
          moved: page.moved,
          n,
        }
      }
      if (action.kind === 'note') {
        return { t: action.t, kind: action.kind, verb: 'Marked this moment', subject: `“${action.target}”`, n }
      }
      const { subject, element } = subjectOf(action.target)
      const base = { t: action.t, kind: action.kind, subject, element, n }
      switch (action.kind) {
        case 'click':
          return { ...base, verb: 'Clicked' }
        case 'submit':
          return { ...base, verb: 'Submitted' }
        case 'scroll':
          return { ...base, verb: 'Scrolled' }
        case 'key':
          return { ...base, verb: `Pressed ${action.detail ?? 'a key'} in` }
        case 'input': {
          // `safeValue` in the agent: a checkbox reports its state, a password or
          // email field reports that it was redacted, anything else its first 40
          // characters.
          if (action.detail === 'true') return { ...base, verb: 'Checked' }
          if (action.detail === 'false') return { ...base, verb: 'Unchecked' }
          if (action.detail === '«redacted»') return { ...base, verb: 'Typed into', detail: '(value redacted)' }
          if (!action.detail) return { ...base, verb: 'Cleared' }
          return { ...base, verb: `Typed “${action.detail}” into` }
        }
      }
      // A kind this dashboard has not heard of — an agent newer than the server.
      // Said as recorded rather than dropped: a missing step is a gap in the
      // reproduction nobody can see.
      return { ...base, verb: String(action.kind), detail: action.detail }
    })
}

export type TimelineItem =
  | { type: 'request'; t: number; exchange: Exchange; broken: boolean }
  | { type: 'log'; t: number; log: LogEntry; index: number }

/** A step, and everything the app did between it and the next one. */
export interface TimelineGroup {
  /** Absent for what happened before QA did anything — the page loading, usually. */
  step?: Step
  items: TimelineItem[]
}

export const isBroken = (exchange: Pick<Exchange, 'failed' | 'status'>): boolean =>
  Boolean(exchange.failed) || exchange.status >= 400

/**
 * Which step an event followed: the last one at or before it.
 *
 * "Followed", not "caused" — a poll that happens to fire just after a click lands
 * under the click. It is still the right place for it: a developer reading
 * "clicked Pay, then POST /orders 500" is being told the order things happened
 * in, which is exactly what this can promise.
 */
export function stepBefore<T extends { t: number }>(steps: T[], t: number): T | undefined {
  let found: T | undefined
  for (const step of steps) {
    if (step.t > t) break
    found = step
  }
  return found
}

export interface TimelineOptions {
  /** Include static assets — the same toggle the network tab has. */
  assets?: boolean
  /** Console levels to weave in. Errors and warnings by default: the ones that explain something. */
  levels?: LogEntry['level'][]
}

export function buildTimeline(
  capsule: Pick<Capsule, 'actions' | 'exchanges' | 'logs'>,
  { assets = false, levels = ['error', 'warn'] }: TimelineOptions = {},
): TimelineGroup[] {
  const steps = describeSteps(capsule.actions)
  const groups: TimelineGroup[] = [{ items: [] }, ...steps.map(step => ({ step, items: [] as TimelineItem[] }))]
  const place = (item: TimelineItem) => {
    const step = stepBefore(steps, item.t)
    ;(step ? groups[step.n] : groups[0])?.items.push(item)
  }

  for (const exchange of capsule.exchanges) {
    // A failing asset is a real answer to "why is the page blank", so it is never
    // the part that gets filtered away.
    const broken = isBroken(exchange)
    if (!assets && !broken && isAsset(exchange)) continue
    place({ type: 'request', t: exchange.t, exchange, broken })
  }
  capsule.logs.forEach((log, index) => {
    if (levels.includes(log.level)) place({ type: 'log', t: log.t, log, index })
  })
  for (const group of groups) group.items.sort((a, b) => a.t - b.t)
  // The leading group only when something is in it: a session whose first event
  // is the "started recording" step has nothing to say before it.
  return groups.filter((group, index) => index > 0 || group.items.length > 0)
}

/** Evidence that something went wrong, in the order it happened. */
export type Problem =
  | { type: 'request'; t: number; exchange: Exchange; after?: Step }
  | { type: 'error'; t: number; log: LogEntry; index: number; after?: Step }
  | { type: 'observed'; t: number; entry: Observed; after?: Step }

/**
 * Every failed request and console error, each with the step it followed.
 *
 * The browser's own resource timeline counts too: a call the interceptor missed
 * that came back 500 is still a 500, and on a session filed without a recording it
 * is the only network evidence there is. It has no body, which the view says.
 */
export function findProblems(capsule: Pick<Capsule, 'actions' | 'exchanges' | 'logs' | 'observed'>): Problem[] {
  const steps = describeSteps(capsule.actions)
  const problems: Problem[] = []
  for (const exchange of capsule.exchanges) {
    if (isBroken(exchange))
      problems.push({ type: 'request', t: exchange.t, exchange, after: stepBefore(steps, exchange.t) })
  }
  capsule.logs.forEach((log, index) => {
    if (log.level === 'error') problems.push({ type: 'error', t: log.t, log, index, after: stepBefore(steps, log.t) })
  })
  for (const entry of unrecordedCalls(capsule.observed ?? [], capsule.exchanges)) {
    if ((entry.status ?? 0) >= 400)
      problems.push({ type: 'observed', t: entry.t, entry, after: stepBefore(steps, entry.t) })
  }
  return problems.sort((a, b) => a.t - b.t)
}

/** A step as one line of text, for pasting where no styling survives. */
export const stepText = (step: Step): string =>
  [step.verb, step.subject, step.element ? `(${step.element})` : '', step.detail ?? ''].filter(Boolean).join(' ')

/** A request as one line of text. */
export function requestText(exchange: Exchange): string {
  let path = exchange.url
  try {
    const url = new URL(exchange.url)
    path = url.pathname + url.search
  } catch {
    // An unparseable URL is printed as recorded.
  }
  const outcome = exchange.failed ? 'network failure' : String(exchange.status)
  return `${exchange.method} ${path} → ${outcome} (${Math.round(exchange.duration)}ms)`
}

/**
 * The steps to reproduce, as text somebody pastes into a PR, a ticket or a chat.
 *
 * Only the calls that failed ride along under their step: the point of the text is
 * the path to the bug, and the forty 200s of a page load are the part a reader
 * skips. The full list is one click away in the session itself.
 */
export function stepsToText(capsule: Pick<Capsule, 'actions' | 'exchanges' | 'logs'>): string {
  const groups = buildTimeline(capsule, { levels: ['error'] })
  const lines: string[] = []
  for (const group of groups) {
    if (group.step) lines.push(`${group.step.n}. ${stepText(group.step)}`)
    for (const item of group.items) {
      const indent = group.step ? '   ' : ''
      if (item.type === 'request' && item.broken) lines.push(`${indent}→ ${requestText(item.exchange)}`)
      if (item.type === 'log') lines.push(`${indent}→ console error: ${item.log.text.split('\n')[0]?.slice(0, 200)}`)
    }
  }
  return lines.join('\n')
}
