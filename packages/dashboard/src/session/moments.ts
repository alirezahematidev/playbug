import {
  type Capsule,
  type Cause,
  type CapsuleDetail,
  endpointOf,
  type Exchange,
  findCauses,
  saySurprise,
  type Surprise,
} from '@playbug/core'
import type { FailureHistory, Runs } from '../lib/api'
import { relativeTime } from '../lib/format'
import { requestText } from '../lib/timeline'

/** A tick on the timeline. */
export interface Moment {
  t: number
  kind: 'error' | 'failed' | 'mark' | 'route' | 'action'
  label: string
}

const arrivals: Record<string, string> = { 'page reloaded': 'Reloaded', 'moved here': 'Moved to' }

export function momentsOf(capsule: Pick<Capsule, 'actions' | 'logs' | 'exchanges' | 'pointed'>): Moment[] {
  return [
    ...capsule.actions
      // Where the recording began is where the line begins, and not something that happened.
      .filter(action => !(action.kind === 'route' && action.detail === 'recording started') && action.kind !== 'scroll')
      .map((action): Moment => {
        if (action.kind === 'note') return { t: action.t, kind: 'mark', label: action.target }
        if (action.kind === 'route') {
          return {
            t: action.t,
            kind: 'route',
            label: `${arrivals[action.detail ?? ''] ?? 'Went to'} ${action.target}`,
          }
        }
        return { t: action.t, kind: 'action', label: `${action.kind} ${action.target}` }
      }),
    ...(capsule.pointed ?? []).map((point): Moment => ({ t: point.t, kind: 'mark', label: pointedText(point) })),
    ...capsule.exchanges
      .filter(exchange => exchange.failed || exchange.status >= 400)
      .map((exchange): Moment => ({ t: exchange.t, kind: 'failed', label: requestText(exchange) })),
    ...capsule.logs
      .filter(log => log.level === 'error')
      .map((log): Moment => ({ t: log.t, kind: 'error', label: log.text.split('\n')[0]?.slice(0, 120) ?? '' })),
  ].sort((a, b) => a.t - b.t)
}

type Point = CapsuleDetail['pointed'][number]
const pointedText = (point: Point): string => `“${point.text || point.selector}” is wrong`

/** One card over the session: something somebody opening it should see before anything else. */
export interface Clue {
  id: string
  kind: 'returned' | 'walk' | 'odd' | 'report' | 'culprit' | 'cause' | 'request' | 'error' | 'mark' | 'pointed'
  title: string
  t?: number
  /** The words themselves. */
  line?: string
  detail?: string
  exchange?: Exchange
  logIndex?: number
  cause?: Cause
  surprise?: Surprise
  /** For a walk: whether the bug is still there. */
  verdict?: 'fixed' | 'broken' | 'unsure'
}

/**
 * What went wrong, most telling first: what the reporter said, what they say is the bug,
 * what seems to have caused it, and then the rest in the order it happened. A failure that
 * repeats is one clue, because forty red cards are read as none.
 */
export function cluesIn(
  capsule: CapsuleDetail,
  history: FailureHistory | null = null,
  surprises: Surprise[] = [],
  walk?: Runs['walks'][number],
): Clue[] {
  const who = capsule.reporter || 'the reporter'
  const clues: Clue[] = []
  if (history?.fixed) {
    const { by, at, sameBuild } = history.fixed
    clues.push({
      id: 'returned',
      kind: 'returned',
      title: sameBuild ? 'Already fixed' : 'This was fixed, and it is back',
      line: `${by || 'Somebody'} marked it fixed ${relativeTime(at)}.`,
      detail: sameBuild
        ? 'This build is from before the fix'
        : capsule.environment.build
          ? `Back in ${capsule.environment.build}`
          : undefined,
    })
  }
  // Only the newest, and only when it answered something. An edited one proves nothing about the bug.
  if (walk?.result && walk.result.verdict !== 'unsure' && !walk.edited) {
    const { verdict, why, at, origin } = walk.result
    clues.push({
      id: 'walk',
      kind: 'walk',
      title: verdict === 'fixed' ? 'Gone when it was walked' : 'Still there when it was walked',
      line: why,
      detail: `${walk.by || 'Somebody'}, ${relativeTime(at)}${origin ? `, on ${origin}` : ''}`,
      verdict,
    })
  }
  if (capsule.expected || capsule.actual) {
    clues.push({
      id: 'report',
      kind: 'report',
      title: `${capsule.reporter || 'Somebody'} expected`,
      line: capsule.expected || undefined,
      detail: capsule.actual ? `Instead: ${capsule.actual}` : undefined,
    })
  }

  const { culprit } = capsule
  const said = new Set<string>()
  if (culprit) {
    const exchange = culprit.kind === 'request' ? capsule.exchanges.find(call => call.id === culprit.ref) : undefined
    const logIndex = culprit.kind === 'console' ? Number(culprit.ref) : undefined
    const log = logIndex === undefined ? undefined : capsule.logs[logIndex]
    if (exchange) said.add(endpointOf(exchange))
    if (log) said.add(firstLine(log.text))
    clues.push({
      id: 'culprit',
      kind: 'culprit',
      title: `${capsule.reporter || 'The reporter'} says this is the bug`,
      t: exchange?.t ?? log?.t,
      line: log ? firstLine(log.text) : exchange ? undefined : culprit.label,
      detail: exchange?.resBody?.slice(0, 200),
      exchange,
      logIndex,
    })
  }

  const explained = new Set<string>()
  for (const [index, cause] of findCauses(capsule).entries()) {
    const log = cause.logIndex === undefined ? undefined : capsule.logs[cause.logIndex]
    // The error and its explanation are one thing to read, not two.
    if (log) explained.add(firstLine(log.text))
    if (cause.exchangeId) explained.add(cause.exchangeId)
    clues.push({
      id: `cause-${index}`,
      kind: 'cause',
      title: cause.sure === 'likely' ? 'Why it broke' : 'Perhaps why it broke',
      t: capsule.exchanges.find(exchange => exchange.id === cause.exchangeId)?.t,
      line: cause.text,
      detail: log ? firstLine(log.text) : undefined,
      cause,
    })
  }

  for (const surprise of surprises.slice(0, 3)) {
    const cause = clues.find(
      clue => clue.cause && clue.cause.exchangeId === surprise.exchangeId && clue.cause.path === surprise.at,
    )
    // One field, and one card: what it broke, and that it had never done so.
    if (cause) {
      cause.detail = `Not so in ${surprise.others - surprise.alike} of ${surprise.others} other sessions`
      continue
    }
    clues.push({
      id: `odd-${surprise.endpoint} ${surprise.path} ${surprise.kind}`,
      kind: 'odd',
      title: 'Different from every other session',
      t: capsule.exchanges.find(exchange => exchange.id === surprise.exchangeId)?.t,
      line: saySurprise(surprise),
      detail: surprise.at,
      surprise,
    })
  }

  const rest: Clue[] = []
  for (const exchange of capsule.exchanges) {
    if (!exchange.failed && exchange.status < 400) continue
    const name = endpointOf(exchange)
    if (said.has(name) || explained.has(exchange.id)) continue
    said.add(name)
    rest.push({
      id: `request-${exchange.id}`,
      kind: 'request',
      title: exchange.failed ? 'No answer' : 'Failed request',
      t: exchange.t,
      detail: exchange.resBody?.slice(0, 200),
      exchange,
    })
  }
  for (const [logIndex, log] of capsule.logs.entries()) {
    const line = firstLine(log.text)
    if (log.level !== 'error' || said.has(line) || explained.has(line)) continue
    said.add(line)
    rest.push({
      id: `error-${logIndex}`,
      kind: 'error',
      title: 'Console error',
      t: log.t,
      line,
      detail: log.stack
        ?.split('\n')
        .find(frame => /:\d+/.test(frame))
        ?.trim(),
      logIndex,
    })
  }
  for (const [index, action] of capsule.actions.entries()) {
    if (action.kind !== 'note') continue
    rest.push({ id: `mark-${index}`, kind: 'mark', title: `Marked by ${who}`, t: action.t, line: action.target })
  }
  for (const [index, point] of (capsule.pointed ?? []).entries()) {
    rest.push({
      id: `pointed-${index}`,
      kind: 'pointed',
      title: `${capsule.reporter || 'The reporter'} pointed at this`,
      t: point.t,
      line: point.text ? `“${point.text}”` : point.selector,
      detail: point.shouldBe ? `Should be: ${point.shouldBe}` : point.text ? point.selector : undefined,
    })
  }
  return [...clues, ...rest.sort((a, b) => (a.t ?? 0) - (b.t ?? 0))]
}

const firstLine = (text: string): string => text.split('\n')[0] ?? text

/** Where to start watching: a little before the thing everybody came for. */
export function firstTrouble(clues: Clue[]): number | null {
  const at = clues.find(clue => clue.t !== undefined && clue.kind !== 'mark')?.t ?? clues.find(clue => clue.t)?.t
  return at === undefined ? null : Math.max(0, at - 3000)
}
