import type { ActionEntry, Capsule, Environment } from './capsule.js'
import { type Deployment, environmentLabels } from './sites.js'

/**
 * A capsule's environment, in the words a developer picking up a ticket needs:
 * which deployment, which OS, which browser, which device.
 *
 * Everything here is derived from what the capsule already carries — chiefly the
 * user agent string. That is deliberate. Client hints would be more precise, but
 * a capsule recorded a year ago by an agent that never collected them still has
 * to render, and parsing the string is the only thing that works for every
 * capsule ever uploaded rather than only the ones recorded after this shipped.
 *
 * A user agent is a fiction every browser tells, so this is a best effort and
 * says so: anything it cannot read comes back as "Unknown", never as a guess
 * dressed up as a fact, and the raw string stays available next to it.
 */
export interface EnvironmentFacts {
  /** The site's environment, when a project lists it, and the host it was recorded on. */
  environment: string
  /** Operating system and, where the agent says so, its version. */
  platform: string
  /** Browser and major version. */
  browser: string
  /** Phone, tablet or desktop, with the model when the agent names one. */
  device: string
  /** The app's own build, which is the version that matters in a bug report. */
  version: string
  /** Viewport in CSS pixels at its pixel ratio — what the layout actually had. */
  screen: string
  locale: string
}

const UNKNOWN = 'Unknown'

/**
 * Order is the whole algorithm: every Chromium browser also says "Chrome", and
 * every one of them also says "Safari". Most specific first.
 */
const BROWSERS: [name: string, pattern: RegExp][] = [
  ['Edge', /\bEdg(?:e|A|iOS)?\/(\d+)/],
  ['Opera', /\bOPR\/(\d+)/],
  ['Samsung Internet', /\bSamsungBrowser\/(\d+)/],
  ['Firefox', /\b(?:Firefox|FxiOS)\/(\d+)/],
  // CriOS is Chrome on iOS, which is Safari's engine wearing Chrome's name.
  ['Chrome', /\b(?:CriOS|Chrome|Chromium)\/(\d+)/],
  ['Safari', /\bVersion\/(\d+)[.\d]*\s+(?:Mobile\/\S+\s+)?Safari\//],
]

function browserOf(ua: string): string {
  for (const [name, pattern] of BROWSERS) {
    const version = ua.match(pattern)?.[1]
    if (version) return `${name} ${version}`
  }
  return UNKNOWN
}

/** Windows reports a kernel version, and nobody thinks in kernel versions. */
const WINDOWS: Record<string, string> = { '10.0': '10 or 11', '6.3': '8.1', '6.2': '8', '6.1': '7' }

function platformOf(ua: string, platform?: string): string {
  const windows = ua.match(/Windows NT ([\d.]+)/)?.[1]
  if (windows) return `Windows ${WINDOWS[windows] ?? windows}`

  const ios = ua.match(/(?:iPhone )?OS (\d+[_\d]*) like Mac OS X/)?.[1]
  if (ios) return `iOS ${ios.replace(/_/g, '.')}`

  // Safari has frozen this at 10_15_7 for years, so the number is a floor, not a fact.
  const mac = ua.match(/Mac OS X (\d+[_.\d]*)/)?.[1]
  if (mac) return `macOS ${mac.replace(/_/g, '.')}`

  const android = ua.match(/Android (\d+[.\d]*)/)?.[1]
  if (android) return `Android ${android}`

  if (/CrOS/.test(ua)) return 'ChromeOS'
  if (/Linux/.test(ua)) return 'Linux'
  return platform || UNKNOWN
}

function deviceOf(ua: string): string {
  if (/\biPad\b/.test(ua)) return 'iPad'
  if (/\biPhone\b/.test(ua)) return 'iPhone'
  if (/\biPod\b/.test(ua)) return 'iPod touch'
  // Every desktop Safari on an M-series Mac also matches /Macintosh/, so the iPad
  // checks have to come first: iPadOS asks for desktop sites by default and says
  // "Macintosh" while doing it.
  const model = ua.match(/Android[^;)]*;\s*([^;)]+?)(?:\s+Build\/|\)|;)/)?.[1]?.trim()
  // "K" is the model every recent Chrome on Android reports, having frozen the
  // real one for fingerprinting reasons. It is not a device name.
  if (model && model !== 'K' && !/^wv$/i.test(model)) return model
  if (/\bAndroid\b/.test(ua)) return /\bMobile\b/.test(ua) ? 'Android phone' : 'Android tablet'
  if (/\bMobile\b/.test(ua)) return 'Mobile'
  return 'Desktop'
}

/** The site's own environment from the project's settings. Without one, only the host is known, and only the host is said. */
function environmentOf(url: string, deployment?: Deployment | null): string {
  let host: string
  try {
    host = new URL(url).host
  } catch {
    return url || UNKNOWN
  }
  return deployment ? `${environmentLabels[deployment]} — ${host}` : host
}

export function describeEnvironment(env: Environment, deployment?: Deployment | null): EnvironmentFacts {
  const { viewport } = env
  return {
    environment: environmentOf(env.url, deployment),
    platform: platformOf(env.userAgent ?? '', env.platform),
    browser: browserOf(env.userAgent ?? ''),
    device: deviceOf(env.userAgent ?? ''),
    version: env.build ?? env.release ?? UNKNOWN,
    screen: `${viewport.w}×${viewport.h} @${viewport.dpr}x`,
    locale: `${env.language || UNKNOWN} · ${env.timezone || UNKNOWN}`,
  }
}

/**
 * Human duration for a ticket: 0s, 45s, 3m 12s. Deliberately not exported — the
 * dashboard has its own, to the millisecond, and two exported `duration`s is how
 * a file ends up importing the wrong one.
 */
function spanOf(ms: number): string {
  const seconds = Math.round(ms / 1000)
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

/**
 * When it was recorded, in the timezone of whoever recorded it — "14:24" is a
 * time QA can place against their own morning; the UTC equivalent is a time
 * nobody can. `sv-SE` for the formatting because its locale format is already
 * ISO-shaped (2026-09-05 14:24), which reads the same everywhere.
 */
function recordedAt(capsule: Capsule): string {
  const timeZone = capsule.environment.timezone
  const at = new Date(capsule.createdAt)
  if (!timeZone) return at.toISOString().replace('T', ' ').slice(0, 16)
  try {
    const stamp = new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'short' }).format(at)
    return `${stamp} (${timeZone})`
  } catch {
    // A capsule carries whatever string that browser reported. Intl throws on
    // one it does not know, and a ticket is not worth failing over a timezone.
    return at.toISOString().replace('T', ' ').slice(0, 16)
  }
}

/**
 * A bug report, small enough to read.
 *
 * The capsule itself is megabytes — a DOM recording, base64 screenshots and every
 * response body the session touched — and handing that to somebody who asked for
 * "the details" is not an export, it is a transfer. This is what a developer
 * actually reads: what broke, where, what the page asked for, what it said back.
 *
 * Bodies are here only for the requests that failed, and truncated: an error
 * payload is usually the answer and usually short, while a 200's body is the part
 * the HAR exists for.
 */
export function toReport(
  capsule: Capsule & { deployment?: Deployment | null },
  sessionUrl: string,
): Record<string, unknown> {
  const failed = capsule.exchanges.filter(exchange => exchange.failed || exchange.status >= 400)
  const errors = capsule.logs.filter(log => log.level === 'error')

  return {
    session: sessionUrl,
    title: capsule.title,
    note: capsule.note,
    stepsToReproduce: capsule.steps,
    expected: capsule.expected,
    actual: capsule.actual,
    reporter: capsule.reporter,
    severity: capsule.severity,
    status: capsule.status,
    tags: capsule.tags,
    jira: capsule.jira ?? null,
    recordedAt: new Date(capsule.createdAt).toISOString(),
    environment: { ...describeEnvironment(capsule.environment, capsule.deployment), url: capsule.environment.url },
    counts: {
      requests: capsule.exchanges.length,
      failed: failed.length,
      consoleErrors: errors.length,
      steps: capsule.actions.length,
      screenshots: capsule.shots.length,
      /** Frames of DOM recording. Not included here — open the session to watch it. */
      domEvents: capsule.domEvents.length,
    },
    steps: capsule.actions.map(action => ({
      t: action.t,
      kind: action.kind,
      target: action.target,
      ...(action.detail ? { detail: action.detail } : {}),
    })),
    failedRequests: failed.slice(0, REPORT_ROWS).map(exchange => ({
      t: exchange.t,
      method: exchange.method,
      url: exchange.url,
      status: exchange.failed ? 'network failure' : exchange.status,
      duration: exchange.duration,
      response: exchange.resBody?.slice(0, REPORT_BODY) ?? null,
    })),
    consoleErrors: errors.slice(0, REPORT_ROWS).map(log => ({ t: log.t, text: log.text, stack: log.stack ?? null })),
    // Everything the page asked for, without bodies: the shape of the session in
    // a few lines each, and the whole thing when nothing was recorded.
    requests: capsule.exchanges.map(exchange => ({
      t: exchange.t,
      method: exchange.method,
      url: exchange.url,
      status: exchange.failed ? 'network failure' : exchange.status,
      duration: exchange.duration,
    })),
    observed: (capsule.observed ?? []).map(entry => ({
      t: entry.t,
      url: entry.url,
      status: entry.status ?? null,
      duration: entry.duration,
    })),
    redacted: capsule.redacted,
  }
}

/** A report is read, not queried. Past these the session page is the answer. */
const REPORT_ROWS = 50
const REPORT_BODY = 4000

/** What the session itself contains, for the second half of the ticket's table. */
export function describeSession(capsule: Capsule): Record<string, string> {
  const failed = capsule.exchanges.filter(exchange => exchange.failed || exchange.status >= 400).length
  return {
    'Reported by': capsule.reporter || 'anonymous',
    Recorded: recordedAt(capsule),
    Duration: spanOf(capsule.durationMs),
    Severity: capsule.severity,
    Requests: `${capsule.exchanges.length}${failed ? ` (${failed} failed)` : ''}`,
    'Console errors': String(capsule.errorCount || capsule.logs.filter(log => log.level === 'error').length),
    Steps: String(capsule.actions.length),
    Screenshots: String(capsule.shots.length),
  }
}

/**
 * The pages a session moved through, in order.
 *
 * A recording follows QA between tabs and onto other origins, so "where did this
 * happen" stopped having one answer: `environment.url` is whichever page happened
 * to build the capsule — the last one — and a reader had no way to know the
 * session began somewhere else entirely.
 *
 * Derived from the `route` steps already in the capsule rather than recorded as a
 * field of its own: the recorder emits exactly one at every page it starts,
 * resumes or is handed the session on, so the sequence is already there. That also
 * means a capsule uploaded before any of this renders as the single page it knew
 * about, instead of as an empty list.
 *
 * Consecutive duplicates are dropped — a reload and a `replaceState` both land on
 * the URL already showing, and "went to /cart" three times is noise, not history.
 */
export interface VisitedPage {
  /** Milliseconds into the recording. */
  t: number
  /** The full URL when the agent recorded one; a bare path on older capsules. */
  url: string
  /** How the session got here: 'recording started', 'page reloaded', 'moved here'. */
  detail?: string
}

export function pagesVisited(actions: Pick<ActionEntry, 't' | 'kind' | 'target' | 'detail'>[]): VisitedPage[] {
  const pages: VisitedPage[] = []
  for (const action of actions) {
    if (action.kind !== 'route' || !action.target) continue
    if (pages.at(-1)?.url === action.target) continue
    pages.push({ t: action.t, url: action.target, detail: action.detail })
  }
  return pages
}

/** The origin of a recorded step, when it recorded one. Older capsules hold a path. */
export function originOf(url: string): string | null {
  try {
    return new URL(url).origin
  } catch {
    return null
  }
}

/**
 * A journey written for someone reading it cold: the host once, then the paths
 * under it, and the host again the moment it changes.
 *
 * This is the difference between a step list that says a session went
 * `/cart → /checkout` and one that says it went from the shop to the payment
 * provider and back.
 */
export function describeJourney(actions: Pick<ActionEntry, 't' | 'kind' | 'target' | 'detail'>[]): string[] {
  let origin: string | null = null
  return pagesVisited(actions).map(page => {
    const at = originOf(page.url)
    // No origin means an older capsule that only ever recorded the path; there is
    // nothing to compare and nothing to hide.
    if (!at) return page.url
    const path = new URL(page.url).pathname + new URL(page.url).search
    if (at === origin) return path
    origin = at
    return at + path
  })
}
