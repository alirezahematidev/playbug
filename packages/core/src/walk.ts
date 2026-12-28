import type { ActionEntry, Capsule } from './capsule.js'
import { normaliseError } from './signature.js'

/**
 * A replay that walks itself to the bug.
 *
 * A replay link puts a developer in the reporter's shoes, at the door. They still have to
 * read eleven steps and do them. The recording has every one, so the page can do them, and it
 * can then say the thing the developer opened it to find out: does this still happen?
 *
 * No zod in here and nothing that imports it: the agent runs this inside somebody's app.
 */
export interface WalkStep {
  kind: 'click' | 'input' | 'key' | 'submit' | 'reload' | 'go'
  /** As `describeElement` wrote it, which is also how it is found again. */
  target: string
  detail?: string
  /** Which one, when several elements on the page are described the same way. */
  nth?: number
}

export interface WalkPlan {
  /** Where it begins, which is where the recording did and not where it was sent from. */
  start: string
  steps: WalkStep[]
  /** The errors that make it this bug. */
  errors: string[]
  /** What the reporter pointed at, and what they said it should have been. */
  pointed: { selector: string; text: string; shouldBe?: string }[]
}

/** What the page saw on the way. Sent back as it was, so the server draws the conclusion itself. */
export interface WalkSeen {
  /** Nothing caught these. */
  thrown: string[]
  /** What the app wrote to the console as an error, which it may well have dealt with. */
  logged: string[]
  steps: number
  /** What could not be found, by the words the recording has for it. */
  missed: string[]
  /** How many requests the recording answered. */
  served: number
  /** What is written now where the reporter pointed. Null when there is no such thing any more. */
  pointed: (string | null)[]
  /** How much there is to read on the page at the end. */
  words: number
}

export interface WalkVerdict {
  verdict: 'broken' | 'fixed' | 'unsure'
  /** One sentence. */
  why: string
}

/** Typing arrives as one entry per pause. Only the last one for a field is what was typed. */
export const settled = (actions: ActionEntry[]): ActionEntry[] =>
  actions.filter((action, i) => {
    const next = actions[i + 1]
    return !(action.kind === 'input' && next?.kind === 'input' && next.target === action.target)
  })

const pathOf = (url: string): string => {
  try {
    const { pathname, search, hash } = new URL(url)
    return pathname + search + hash
  } catch {
    return url.startsWith('/') ? url : '/'
  }
}

/** Long enough for any bug, short enough that a page driven by it always stops. */
const MAX_STEPS = 120

export function walkPlan(
  capsule: Pick<Capsule, 'actions' | 'logs' | 'environment'> & Partial<Pick<Capsule, 'pointed'>>,
): WalkPlan {
  const actions = settled([...capsule.actions].sort((a, b) => a.t - b.t))
  const first = actions.findIndex(action => action.kind === 'route')
  // What was pressed before the first page is known was pressed on a page nobody can open.
  const after = first === -1 ? actions : actions.slice(first + 1)
  const steps: WalkStep[] = []
  let submitted = Number.NEGATIVE_INFINITY
  let pressed = Number.NEGATIVE_INFINITY
  for (const { kind, target, detail, nth, t } of after) {
    const step = { target, ...(detail === undefined ? {} : { detail }), ...(nth ? { nth } : {}) }
    if (kind === 'click') {
      // A label passes its click on to its field. Nobody presses two things in the same instant.
      const passedOn = t - pressed < 25
      pressed = t
      if (passedOn) continue
      submitted = t
      steps.push({ kind, ...step, detail: undefined })
    } else if (kind === 'input' || kind === 'key') steps.push({ kind, ...step })
    // The click just before it is what submitted. Enter is not: a key that a script presses submits nothing.
    else if (kind === 'submit' && t - submitted > 500) steps.push({ kind, ...step })
    else if (kind === 'route') {
      const next: WalkStep = { kind: detail === 'page reloaded' ? 'reload' : 'go', target: pathOf(target) }
      // An app that redirects passes through addresses nobody stops at. Only the last one is somewhere.
      if (next.kind === 'go' && steps.at(-1)?.kind === 'go') steps.pop()
      steps.push(next)
    }
  }
  return {
    start: pathOf(actions[first]?.target ?? capsule.environment.url),
    steps: steps.slice(0, MAX_STEPS),
    errors: [
      ...new Set(
        capsule.logs
          .filter(log => log.level === 'error')
          .map(log => (log.text.split('\n')[0] ?? '').slice(0, 300))
          .filter(Boolean),
      ),
    ].slice(0, 20),
    pointed: (capsule.pointed ?? []).slice(0, 10).map(({ selector, text, shouldBe }) => ({ selector, text, shouldBe })),
  }
}

/** The words for one step, as somebody would say it. */
export function sayStep({ kind, target, detail }: WalkStep): string {
  const name = /^\S+ "(.*)"$/s.exec(target)?.[1] ?? target.replace(/^[[#]|\]$/g, '')
  if (kind === 'click') return `Click ${name}`
  if (kind === 'key') return `Press ${detail ?? 'Enter'}`
  if (kind === 'submit') return 'Send the form'
  if (kind === 'reload') return 'Reload the page'
  if (kind === 'go') return `Go to ${target}`
  if (detail === 'true' || detail === 'false') return `${detail === 'true' ? 'Tick' : 'Untick'} ${name}`
  return detail === '«redacted»' ? `Fill in ${name}` : `Type “${detail ?? ''}” in ${name}`
}

const same = (a: string, b: string): boolean =>
  a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase()
const short = (text: string): string => (text.length > 110 ? `${text.slice(0, 109)}…` : text)

/**
 * Whether the bug is still there. It says "unsure" whenever the walk proves nothing: a page
 * that was never reached cannot be a page that is fixed, and a green light nobody earned is
 * how a bug is shipped twice.
 */
export function judgeWalk(plan: Pick<WalkPlan, 'errors' | 'pointed'>, seen: WalkSeen): WalkVerdict {
  const heard = new Set([...seen.thrown, ...seen.logged].map(normaliseError))
  const back = plan.errors.find(error => heard.has(normaliseError(error)))
  if (back) return { verdict: 'broken', why: `It still says “${short(back)}”.` }

  const wanted = plan.pointed.flatMap((point, i) =>
    point.shouldBe ? [{ ...point, now: seen.pointed[i] ?? null }] : [],
  )
  const wrong = wanted.find(({ now, shouldBe }) => now !== null && !same(now, shouldBe ?? ''))
  if (wrong) {
    return {
      verdict: 'broken',
      why: `It says “${short(wrong.now ?? '')}”, and should say “${short(wrong.shouldBe ?? '')}”.`,
    }
  }
  if (!seen.served) {
    return {
      verdict: 'unsure',
      why: 'The recording answered none of this app’s requests, so this was not a replay. Check it is the same app.',
    }
  }
  if (seen.missed.length) {
    const more = seen.missed.length - 1
    return {
      verdict: 'unsure',
      why: `It could not find ${seen.missed[0]}${more ? ` and ${more} more` : ''}, so it may not have reached the bug.`,
    }
  }
  const gone = wanted.find(({ now }) => now === null)
  if (gone)
    return { verdict: 'unsure', why: `What the reporter pointed at (“${short(gone.text)}”) is not on the page.` }
  if (!plan.errors.length && !wanted.length) {
    return {
      verdict: 'unsure',
      why: 'The recording has no error, and nobody said what should be there instead. Look at the page yourself.',
    }
  }
  const why =
    plan.errors.length === 1
      ? 'the recorded error did not come back'
      : plan.errors.length
        ? `none of the ${plan.errors.length} recorded errors came back`
        : 'it says what the reporter said it should'
  return { verdict: 'fixed', why: `Every step was done, and ${why}.` }
}

/** Everything a page needs to do it. `storm` is there when this is one run of many. */
export interface WalkOrders {
  plan: WalkPlan
  storm?: { run: number; runs: number; label: string }
}
