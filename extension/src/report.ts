import type { ActionEntry, Capsule, Culprit, Failure, Pointed, Severity, Shot } from '@playbug/core'
// Not the package root: the worker imports this file, and that would bring zod with it.
import { isAsset, sayFailed, sayOutcome, unrecordedCalls } from '@playbug/core/browser'
import { consoleFailure, newestFirst, observedFailure, requestFailure } from '../../packages/agent/src/failures'
import { fit } from '../../packages/agent/src/fit'
import type { Note } from './gathered'

/**
 * A stopped recording on its way to being a report: what is suggested for it, what is
 * wrong with it, and what is taken out of it. No Chrome and no React in here, because this
 * is the half that decides what leaves the browser.
 */

/** What a mark is called until somebody says what it is about. */
const MARKED = 'Marked by QA'
const POINTED = 'Pointed at this'

/** A recording that has stopped, kept until it is sent or thrown away. */
export interface Held {
  id: string
  at: number
  capsule: Capsule
  /** Wall clock at the recording's zero. */
  startedAt: number
  /** Whether Record was pressed, or this is what the page was already keeping. */
  live: boolean
  ignored: number
  /** Put away with the report when somebody saves it for later. */
  shots: Shot[]
}

export interface Form {
  title: string
  steps: string
  expected: string
  actual: string
  note: string
  severity: Severity
  area: string
  /** A person in Playbug. */
  assigneeId: string
  culprit: Failure | null
  jira: boolean
  labels: string[]
  epic: string
  sprint: string
  /** Jira usernames. */
  jiraAssignee: string
  tester: string
  announce: boolean
  /** The session this one is another sighting of. */
  addTo: { id: string; label: string } | null
  /** Said "it's a new bug", so the suggestion does not come back. */
  isNew: boolean
  hides: Hide[]
}

// ── marks ────────────────────────────────────────────────────────────────────

/** Puts what was marked and pointed at into the recording, at the moment it was. */
export function withNotes(capsule: Capsule, notes: Note[], startedAt: number): Capsule {
  if (!notes.length) return capsule
  const at = (note: Note) => Math.max(0, note.at - startedAt)
  const marks: ActionEntry[] = notes.map(note => ({
    t: at(note),
    kind: 'note',
    target: note.label || (note.pointed ? POINTED : MARKED),
    detail: note.pointed?.text || note.near || undefined,
  }))
  const pointed: Pointed[] = notes.flatMap(note =>
    note.pointed
      ? [{ ...note.pointed, t: at(note), ...(note.label ? { shouldBe: note.label.slice(0, 500) } : {}) }]
      : [],
  )
  return {
    ...capsule,
    actions: [...capsule.actions, ...marks].sort((a, b) => a.t - b.t),
    pointed: [...capsule.pointed, ...pointed].slice(0, 50),
  }
}

// ── what the form starts with ────────────────────────────────────────────────

/** `button "Pay now"` is how the recorder names things. Somebody reading steps wants the words. */
const named = (target: string): string => {
  const words = /^\S+ "(.*)"$/s.exec(target)
  if (words) return `“${words[1]}”`
  const id = /^(?:#|\[)([^\]]+)\]?$/.exec(target)
  return id ? `“${(id[1] as string).replace(/[-_]+/g, ' ')}”` : `the ${target}`
}

const TIMES = ['', '', ' twice', ' three times', ' four times', ' five times']
const STEP_LIMIT = 15

/** The steps somebody would have typed, from what they did. */
export function stepsFrom(actions: ActionEntry[]): string {
  const steps: { text: string; times: number }[] = []
  const add = (text: string) => {
    const last = steps.at(-1)
    if (last?.text === text) last.times++
    else steps.push({ text, times: 1 })
  }
  // One site is most reports, and its address is already on them.
  const pages = actions
    .filter(({ kind, target }) => kind === 'route' && URL.canParse(target))
    .map(({ target }) => target)
  const oneSite = new Set(pages.map(page => new URL(page).origin)).size === 1
  const shown = (page: string) =>
    oneSite && URL.canParse(page) ? page.slice(new URL(page).origin.length) || '/' : page
  for (const { kind, target, detail } of actions) {
    if (kind === 'route') add(`Open ${shown(target)}`)
    else if (kind === 'click' && detail) add(`Press “${detail}”`)
    else if (kind === 'click' && !/^(html|body|main|div|section)$/.test(target)) add(`Press ${named(target)}`)
    else if (kind === 'input') add(`Fill in ${named(target)}`)
  }
  // Clicking into a field and then filling it is one step to a reader, and a page that
  // says where it is twice only opened once.
  const told = steps.filter(({ text }, at) => {
    const next = steps[at + 1]?.text
    return (
      !(next?.startsWith('Fill in ') && text === next.replace('Fill in', 'Press')) &&
      !(text.startsWith('Open ') && text === next)
    )
  })
  return told
    .slice(-STEP_LIMIT)
    .map(
      ({ text, times }, at) =>
        `${at + 1}. ${text}${text.startsWith('Press') ? (TIMES[times] ?? ` ${times} times`) : ''}`,
    )
    .join('\n')
}

/** Longer than this after a press, and something else is as likely to have caused it. */
const CAUSED_WITHIN_MS = 5000

/**
 * A title and an "instead" to start from, so nobody faces an empty form. Offered and never
 * filled in: it is a guess, and the words of whoever saw the bug are better. Those come
 * first, when they wrote some on a mark.
 */
export function suggestWords(
  actions: ActionEntry[],
  failures: Failure[],
  picked: Failure | null,
): { title: string; actual: string } | null {
  const failure = picked ?? failures[0]
  const actual = !failure
    ? ''
    : failure.kind === 'console'
      ? `The page hit an error: ${failure.label}`
      : `${sayFailed(failure)} failed: ${sayOutcome(failure)}.`
  const said = actions.find(({ kind, target }) => kind === 'note' && target !== POINTED && target !== MARKED)
  if (said) return { title: said.target.slice(0, 300), actual }
  if (!failure) return null
  const pressed = actions
    .filter(({ kind, t }) => kind === 'click' && t <= failure.t + 50 && failure.t - t < CAUSED_WITHIN_MS)
    .map(({ target, detail }) => (detail ? `“${detail}”` : named(target)))
    .filter(name => name.startsWith('“'))
    .at(-1)
  if (pressed) return { title: `${pressed} does not work`, actual }
  return {
    title: failure.kind === 'console' ? 'The page breaks with an error' : `${sayFailed(failure)} does not work`,
    actual,
  }
}

/** Everything that went wrong in the recording, newest first. A console line is named by its place in the log. */
export function capsuleFailures(capsule: Capsule): Failure[] {
  return newestFirst([
    ...capsule.exchanges.map(requestFailure),
    ...capsule.logs.map((entry, at) => {
      const failure = consoleFailure(entry)
      return failure && { ...failure, ref: String(at) }
    }),
    ...unrecordedCalls(capsule.observed, capsule.exchanges).map(observedFailure),
  ])
}

/** The failure picked while recording, as the finished recording names it. */
export const settled = (picked: Failure | null, failures: Failure[]): Failure | null =>
  picked &&
  (failures.find(failure => failure.kind === picked.kind && failure.ref === picked.ref) ??
    failures.find(
      ({ kind, label, t }) => kind === picked.kind && label === picked.label && Math.abs(t - picked.t) < 1500,
    ) ??
    failures.find(({ kind, label }) => kind === picked.kind && label === picked.label) ??
    null)

export const culpritOf = (failure: Failure | null): Culprit | null =>
  failure && {
    kind: failure.kind,
    ref: failure.ref.slice(0, 64),
    label:
      failure.kind === 'request'
        ? `${failure.method ? `${failure.method} ` : ''}${failure.label} → ${failure.status || 'no answer'}`
        : failure.label,
  }

/** A guess, with the reason said out loud so it is easy to disagree with. */
export function suggestSeverity(failures: Failure[], picked: Failure | null): { severity: Severity; why: string } {
  const worst = picked ? [picked] : failures
  const status = (test: (status: number) => boolean) =>
    worst.find(({ kind, status: code }) => kind === 'request' && code !== undefined && test(code))
  if (status(code => code >= 500)) return { severity: 'blocker', why: 'because the server failed' }
  if (status(code => code === 0)) return { severity: 'blocker', why: 'because the server did not answer' }
  if (status(code => code >= 400)) return { severity: 'major', why: 'because the server refused something' }
  if (worst.some(({ kind }) => kind === 'console')) return { severity: 'major', why: 'because the page hit an error' }
  return { severity: 'minor', why: 'because nothing on the page failed' }
}

// ── what is wrong with it ────────────────────────────────────────────────────

export interface Warning {
  id: 'empty' | 'page' | 'shot-only' | 'requests' | 'ignored' | 'worker' | 'size'
  title: string
  text: string
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

/** What a developer will find missing, said while the bug is still on the screen. */
export function warningsFor(
  { capsule, live, ignored }: Pick<Held, 'capsule' | 'live' | 'ignored'>,
  shots: number,
  maxBytes: number,
  bytes = 0,
): Warning[] {
  const found: Warning[] = []
  // One from before Record was pressed is not a call the recording missed.
  const unseen = unrecordedCalls(capsule.observed, capsule.exchanges).filter(
    call => !isAsset(call) && (!live || call.t >= 0),
  ).length
  const { exchanges, domEvents, logs } = capsule

  if (!domEvents.length && !exchanges.length && !capsule.observed.length && !logs.length) {
    found.push(
      shots
        ? {
            id: 'shot-only',
            title: 'This is only a screenshot',
            text: 'A developer will see the picture and your words, and nothing to play back.',
          }
        : {
            id: 'empty',
            title: 'Nothing was recorded',
            text: 'A developer will only have your words. Reload the page, make it happen again, then report it.',
          },
    )
  } else if (!domEvents.length) {
    found.push({
      id: 'page',
      title: 'The page itself is missing',
      text: 'Playbug has no picture of what was on the screen, so there is nothing to play back. A screenshot would help.',
    })
  }

  if (!exchanges.length && !capsule.observed.length && ignored) {
    found.push({
      id: 'ignored',
      title: 'What the server said was left out',
      text: `This page asked its server for something ${ignored === 1 ? 'once' : `${ignored} times`}, and this project tells Playbug to ignore ${ignored === 1 ? 'that' : 'all of them'}. A developer won’t see ${ignored === 1 ? 'it' : 'them'}.`,
    })
  }
  if (unseen) {
    found.push(
      live
        ? {
            id: 'requests',
            title: 'Some answers are missing',
            text: `The page asked its server for ${plural(unseen, 'thing')} Playbug couldn’t record. A developer will see the page, but not those answers.`,
          }
        : {
            id: 'requests',
            title: 'The answers are missing',
            text: `Nothing was being recorded, so Playbug knows the page asked its server for ${plural(unseen, 'thing')}, and not what came back. To send the answers too, press Start recording and do it again.`,
          },
    )
  }
  if (capsule.untracked.some(({ kind }) => kind === 'serviceworker')) {
    found.push({
      id: 'worker',
      title: 'Playbug can’t see everything here',
      text: 'This page keeps some answers for itself, in a service worker. The replay will miss those. Tell the developer if it looks wrong.',
    })
  }
  if (bytes > maxBytes * 0.8) {
    found.push({
      id: 'size',
      title: bytes > maxBytes ? 'This is too large to send whole' : 'This is close to the size limit',
      text:
        bytes > maxBytes
          ? 'Playbug will leave out the largest answers first, then the start of the recording. The end of it goes.'
          : 'It still goes. A longer recording would have lost its beginning.',
    })
  }
  return found
}

// ── what is hidden ───────────────────────────────────────────────────────────

const REDACTED = '«redacted»'

/** What the recorder already took out, with how often it is there. */
export function hiddenCounts(capsule: Capsule): { name: string; times: number; header: boolean }[] {
  const counts = new Map<string, { times: number; header: boolean }>()
  const found = (name: string, times: number, header: boolean) => {
    if (!times) return
    const kept = counts.get(name) ?? { times: 0, header }
    counts.set(name, { times: kept.times + times, header: kept.header || header })
  }
  const texts = [
    ...capsule.exchanges.flatMap(({ reqBody, resBody, url }) => [reqBody, resBody, url]),
    ...capsule.frames.map(({ data }) => data),
    ...capsule.observed.map(({ url }) => url),
  ].filter(text => text !== undefined)

  for (const { reqHeaders, resHeaders } of capsule.exchanges) {
    for (const [name, value] of [...Object.entries(reqHeaders), ...Object.entries(resHeaders)]) {
      if (value === REDACTED) found(name.toLowerCase(), 1, true)
    }
  }
  const seen = (name: string) => {
    const key = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const pattern = new RegExp(`(?:"${key}":"|(?:^|[?&])${key}=)(?:${REDACTED}|${encodeURIComponent(REDACTED)})`, 'g')
    return texts.reduce((sum, text) => sum + (text.match(pattern)?.length ?? 0), 0)
  }
  for (const name of capsule.redacted) {
    found(name, seen(name), false)
    // Taken out of something this cannot count, which is still worth saying.
    if (!counts.has(name) && !counts.has(name.toLowerCase())) counts.set(name, { times: 0, header: false })
  }
  return [...counts].map(([name, count]) => ({ name, ...count })).sort((a, b) => b.times - a.times)
}

/** Something somebody took out themselves. */
export type Hide =
  | { id: string; kind: 'text'; label: string; texts: string[] }
  | { id: string; kind: 'request'; label: string; exchangeId: string }

/** Shorter than this and a piece of text is only hidden where it stands alone: "12" is in everything. */
const LOOSE_FROM = 4

const squash = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** The words, however JSON or a URL would have spelled them. */
function hider(texts: string[]): (value: string) => string {
  const words = [...new Set(texts.map(squash).filter(Boolean))].sort((a, b) => b.length - a.length)
  const loose = words
    .filter(word => word.length >= LOOSE_FROM)
    .flatMap(word => [
      ...new Set([
        word,
        JSON.stringify(word).slice(1, -1),
        encodeURIComponent(word),
        encodeURIComponent(word).replaceAll('%20', '+'),
      ]),
    ])
  return value => {
    if (words.includes(squash(value))) return REDACTED
    return loose.reduce((text, word) => (text.includes(word) ? text.replaceAll(word, REDACTED) : text), value)
  }
}

/** Where rrweb keeps words a person can read. The rest is ids, class names and CSS, which must stay as they are. */
const READABLE = new Set([
  'textContent',
  'text',
  'value',
  'title',
  'alt',
  'placeholder',
  'aria-label',
  'href',
  'content',
])

function hideInDom(node: unknown, hide: (text: string) => string, key = '', style = false): unknown {
  if (typeof node === 'string') return READABLE.has(key) && !style ? hide(node) : node
  if (Array.isArray(node)) return node.map(entry => hideInDom(entry, hide, key, style))
  if (!node || typeof node !== 'object') return node
  const isStyle = 'isStyle' in node && Boolean(node.isStyle)
  return Object.fromEntries(Object.entries(node).map(([name, value]) => [name, hideInDom(value, hide, name, isStyle)]))
}

/** Takes more out. It never puts anything back, and it says what it took. */
export function applyHides(capsule: Capsule, hides: Hide[]): Capsule {
  if (!hides.length) return capsule
  const dropped = new Set(hides.flatMap(hide => (hide.kind === 'request' ? [hide.exchangeId] : [])))
  const texts = hides.flatMap(hide => (hide.kind === 'text' ? hide.texts : []))
  let next: Capsule = {
    ...capsule,
    exchanges: capsule.exchanges.map(exchange =>
      // `truncated` is what the dashboard already explains as "there was a body, and it is not here".
      dropped.has(exchange.id) ? { ...exchange, reqBody: undefined, resBody: undefined, truncated: true } : exchange,
    ),
    redacted: [
      ...new Set([
        ...capsule.redacted,
        ...(texts.length ? ['text hidden by the reporter'] : []),
        ...hides.flatMap(hide => (hide.kind === 'request' ? [`${hide.label} (hidden by the reporter)`] : [])),
      ]),
    ],
  }
  if (!texts.length) return next

  const hide = hider(texts)
  const maybe = (text: string | undefined) => (text === undefined ? undefined : hide(text))
  // Never the host: the server files a report by it, and refuses one from nowhere.
  const address = (url: string) => {
    const origin = /^[a-z]+:\/\/[^/?#]+/i.exec(url)?.[0] ?? ''
    return origin + hide(url.slice(origin.length))
  }
  const headers = (all: Record<string, string>) =>
    Object.fromEntries(Object.entries(all).map(([name, value]) => [name, hide(value)]))
  next = {
    ...next,
    title: hide(next.title),
    note: hide(next.note),
    steps: hide(next.steps),
    expected: hide(next.expected),
    actual: hide(next.actual),
    culprit: next.culprit && { ...next.culprit, label: hide(next.culprit.label) },
    environment: {
      ...next.environment,
      url: address(next.environment.url),
      route: hide(next.environment.route),
      flags: next.environment.flags && headers(next.environment.flags),
    },
    exchanges: next.exchanges.map(exchange => ({
      ...exchange,
      url: address(exchange.url),
      reqHeaders: headers(exchange.reqHeaders),
      resHeaders: headers(exchange.resHeaders),
      reqBody: maybe(exchange.reqBody),
      resBody: maybe(exchange.resBody),
    })),
    logs: next.logs.map(entry => ({ ...entry, text: hide(entry.text), stack: maybe(entry.stack) })),
    actions: next.actions.map(entry => ({ ...entry, target: hide(entry.target), detail: maybe(entry.detail) })),
    observed: next.observed.map(entry => ({ ...entry, url: address(entry.url) })),
    frames: next.frames.map(frame => ({ ...frame, url: address(frame.url), data: maybe(frame.data) })),
    pointed: next.pointed.map(entry => ({ ...entry, text: hide(entry.text), shouldBe: maybe(entry.shouldBe) })),
    domEvents: next.domEvents.map(event => hideInDom(event, hide)),
  }
  return next
}

// ── what is sent ─────────────────────────────────────────────────────────────

/** The report as it leaves: the recording, the words, and everything somebody hid taken out. */
export function finish(held: Held, form: Form, shots: Shot[], reporter: string): Capsule {
  const inTime = (t: number) =>
    // Wall clock, unless a version before this one kept it.
    t < 1e12 ? t : Math.min(Math.max(0, t - held.startedAt), held.capsule.durationMs)
  return applyHides(
    {
      ...held.capsule,
      title: form.title.trim().slice(0, 300),
      steps: form.steps.trim(),
      expected: form.expected.trim(),
      actual: form.actual.trim(),
      note: form.note.trim(),
      severity: form.severity,
      area: form.area,
      culprit: culpritOf(form.culprit),
      reporter,
      shots: shots.map(shot => ({ ...shot, t: inTime(shot.t) })),
    },
    form.hides,
  )
}

export const pack = (capsule: Capsule, maxBytes: number): string => fit(capsule, maxBytes)
