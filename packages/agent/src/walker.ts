import { findDescribed, judgeWalk, sayStep, type WalkOrders, type WalkSeen, type WalkStep } from '@playbug/core/browser'
import { postResult, type Replay } from './client.js'
import { type Hud, openHud } from './hud.js'
import type { Recorder } from './recorder.js'

/**
 * Does what the recording says somebody did, in the developer's own app, and says whether the
 * bug still happens.
 *
 * It presses buttons in somebody's app with nobody's hand on the mouse, so what it may do is
 * narrow. Every write the recording has no answer for is refused by the recorder (`sealed`),
 * a form that would post itself to a server is stopped here, and it always comes to an end.
 */
const KEY = 'playbug:walk'
const START = 'playbug:start'
/** A page that was left for longer than this was left by the person, not by a step. */
const FRESH_MS = 30_000
const LIMIT_MS = { walk: 4 * 60_000, storm: 45_000 }

/** What has to outlive the page, because a step can load another one. */
interface Kept {
  token: string
  run: number
  step: number
  since: number
  at: number
  seen: WalkSeen
}

const nothing = (): WalkSeen => ({
  thrown: [],
  logged: [],
  steps: 0,
  missed: [],
  served: 0,
  pointed: [],
  words: 0,
})

function kept(): Kept | null {
  try {
    const state = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Kept | null
    if (state && Date.now() - state.at < FRESH_MS) return state
    if (state) sessionStorage.removeItem(KEY)
  } catch (error) {
    // Storage can be turned off. A walk still works then, on a page it never leaves.
    console.warn('[playbug] where the walk had got to could not be read:', error)
  }
  return null
}

function keep(state: Kept | null): void {
  try {
    if (state) sessionStorage.setItem(KEY, JSON.stringify({ ...state, at: Date.now() }))
    else sessionStorage.removeItem(KEY)
  } catch (error) {
    console.warn('[playbug] where the walk has got to could not be kept:', error)
  }
}

/** Which replay this page is in the middle of, when its address no longer says. */
export function walking(token: string | null, run: number | null): { token: string; run: number } | null {
  const state = kept()
  if (token) return { token, run: run ?? (state?.token === token ? state.run : 0) }
  return state && { token: state.token, run: state.run }
}

/**
 * Puts the app's own storage back as it was before the first run. Run eight must not begin
 * with the cart run seven left behind, or with the developer's own things gone.
 */
function rewind(first: boolean): void {
  const stores = { local: localStorage, session: sessionStorage }
  const ours = (key: string) => key.startsWith('playbug')
  const read = (store: Storage) =>
    Object.fromEntries(
      Object.keys(store)
        .filter(key => !ours(key))
        .map(key => [key, store.getItem(key) ?? '']),
    )
  try {
    const saved = sessionStorage.getItem(START)
    if (first || !saved) {
      sessionStorage.setItem(START, JSON.stringify({ local: read(stores.local), session: read(stores.session) }))
      return
    }
    const was = JSON.parse(saved) as Record<keyof typeof stores, Record<string, string>>
    for (const name of ['local', 'session'] as const) {
      const now = read(stores[name])
      for (const key of Object.keys(now)) if (!(key in was[name])) stores[name].removeItem(key)
      for (const [key, value] of Object.entries(was[name])) if (now[key] !== value) stores[name].setItem(key, value)
    }
  } catch (error) {
    console.warn('[playbug] the app’s storage is as the last run left it:', error)
  }
}

let clock: Worker | null | undefined
const due = new Map<number, () => void>()
let naps = 0
/**
 * A timer that keeps time in a tab nobody is looking at. Chrome slows a page's own timers
 * there to one a second and then one a minute, which turns a storm into an afternoon. A
 * page's rules may refuse the worker, so the page's own timer always runs beside it.
 */
function sleep(ms: number): Promise<void> {
  if (clock === undefined) {
    try {
      const code = 'onmessage=e=>setTimeout(()=>postMessage(e.data[0]),e.data[1])'
      clock = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })))
      clock.onmessage = event => due.get(event.data as number)?.()
      clock.onerror = event => event.preventDefault()
    } catch {
      // Refused by the page's own rules. The timer below does the work, only slower when hidden.
      clock = null
    }
  }
  return new Promise(resolve => {
    const id = ++naps
    const done = () => {
      due.delete(id)
      resolve()
    }
    due.set(id, done)
    clock?.postMessage([id, ms])
    setTimeout(done, ms)
  })
}

/** Until the page has asked for everything, been answered, and stopped changing. */
async function quiet(recorder: Recorder, forMs: number, atMost: number): Promise<void> {
  let changed = performance.now()
  const observer = new MutationObserver(() => {
    changed = performance.now()
  })
  observer.observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
  const end = performance.now() + atMost
  try {
    while (performance.now() < end) {
      if (recorder.waitingFor) changed = performance.now()
      if (performance.now() - changed >= forMs) return
      await sleep(40)
    }
  } finally {
    observer.disconnect()
  }
}

async function appear(step: WalkStep, atMost: number): Promise<HTMLElement | null> {
  const end = performance.now() + atMost
  for (;;) {
    const found = findDescribed(step.target, step.nth) as HTMLElement | null
    if (found && !found.matches(':disabled')) return found
    if (performance.now() > end) return null
    await sleep(60)
  }
}

/** As a hand would: some menus open on the press, and some on the way to it. */
function press(element: HTMLElement): void {
  const box = element.getBoundingClientRect()
  const at = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    clientX: box.x + box.width / 2,
    clientY: box.y + box.height / 2,
    button: 0,
  }
  const pointer = { ...at, pointerId: 1, pointerType: 'mouse', isPrimary: true }
  element.dispatchEvent(new PointerEvent('pointerover', pointer))
  element.dispatchEvent(new MouseEvent('mouseover', at))
  element.dispatchEvent(new PointerEvent('pointermove', pointer))
  element.dispatchEvent(new MouseEvent('mousemove', at))
  element.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }))
  const down = element.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1, detail: 1 }))
  if (down) element.closest<HTMLElement>('a[href], button, input, select, textarea, [tabindex]')?.focus()
  element.dispatchEvent(new PointerEvent('pointerup', pointer))
  element.dispatchEvent(new MouseEvent('mouseup', { ...at, detail: 1 }))
  // Another tab would leave this one standing where it is.
  const link = element.closest<HTMLAnchorElement>('a[target]')
  const target = link?.target
  if (link) link.target = '_self'
  if (element.isConnected) element.click()
  if (link && target) link.target = target
}

const REDACTED = '«redacted»'
/** Something a form accepts, where the recording knows only that something was typed. */
const STAND_IN: Record<string, string> = { email: 'someone@example.com', tel: '0600000000', password: 'Playbug-1234!' }

function fill(element: HTMLElement, value: string): boolean {
  if (element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type)) {
    // The press that ticked it was a step of its own, so it is usually right already.
    if (String(element.checked) !== value) element.click()
    return true
  }
  if (element instanceof HTMLInputElement && element.type === 'file') return false
  const proto = [HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement].find(type => element instanceof type)
  if (!proto) return false
  const type = element instanceof HTMLInputElement ? element.type : ''
  element.focus()
  // Past React's own setter, which would take this for a change it had made itself.
  Object.getOwnPropertyDescriptor(proto.prototype, 'value')?.set?.call(
    element,
    value === REDACTED ? (STAND_IN[type] ?? 'playbug') : value,
  )
  element.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }))
  element.dispatchEvent(new Event('change', { bubbles: true }))
  element.blur()
  return true
}

const address = () => {
  const url = new URL(location.href)
  for (const name of ['playbug', 'playbug-run']) url.searchParams.delete(name)
  return url.pathname + url.search + url.hash
}
const pathOf = (address: string) => address.replace(/[?#].*$/, '')

/** Everything there is to read. Playbug's own things are in shadow roots, which this does not look into. */
const readable = () => (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim()

/**
 * Called as the replay is armed, before the app has run a line: an app that breaks at once
 * has broken before there is a page to walk on.
 */
export function startWalk(
  recorder: Recorder,
  {
    server,
    token,
    run,
    replay,
    orders,
  }: { server: string; token: string; run: number; replay: Replay; orders: WalkOrders },
): void {
  const { plan, storm } = orders
  const resumed = kept()
  const going = resumed?.token === token && resumed.run === run ? resumed : null
  const state: Kept = going ?? { token, run, step: 0, since: Date.now(), at: Date.now(), seen: nothing() }
  const { seen } = state
  if (!going) {
    keep(state)
    if (storm) rewind(run === 0)
  }

  const add = (list: string[], text: string) => {
    if (list.length < 50 && !text.startsWith('[playbug]')) list.push(text.slice(0, 2_000))
  }
  const thrown = (event: ErrorEvent) => event.message && add(seen.thrown, event.message)
  const rejected = ({ reason }: PromiseRejectionEvent) =>
    add(
      seen.thrown,
      `Unhandled rejection: ${reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason)}`,
    )
  addEventListener('error', thrown)
  addEventListener('unhandledrejection', rejected)
  recorder.sealed = true
  recorder.heard = text => add(seen.logged, text)

  /** A form that posts itself is a request no interceptor sees. */
  const posting = (event: SubmitEvent) => {
    const form = event.target as HTMLFormElement
    if (event.defaultPrevented || form.method !== 'post') return
    event.preventDefault()
    recorder.log('warn', '[playbug] a form would have been sent to the real server, so it was stopped.')
  }
  addEventListener('submit', posting)
  const { submit } = HTMLFormElement.prototype
  HTMLFormElement.prototype.submit = function (this: HTMLFormElement) {
    if (this.method === 'post') recorder.log('warn', '[playbug] a form was not sent to the real server.')
    else submit.call(this)
  }

  const servedBefore = seen.served
  let stopped = false
  const save = () => {
    seen.served = servedBefore + recorder.served
    keep(state)
  }
  const letGo = () => {
    stopped = true
    removeEventListener('error', thrown)
    removeEventListener('unhandledrejection', rejected)
    removeEventListener('submit', posting)
    HTMLFormElement.prototype.submit = submit
    recorder.sealed = false
    recorder.heard = null
    keep(null)
  }

  const open = (at: number) => {
    const url = new URL(plan.start, location.origin)
    url.searchParams.set('playbug', token)
    if (storm) url.searchParams.set('playbug-run', String(at))
    // The same address again, with only a `#` in it, would not load anything.
    if (url.hash && url.pathname + url.search === location.pathname + location.search) location.reload()
    else location.replace(url.href)
  }
  const session = `${server.replace(/\/$/, '')}/c/${replay.id}`

  const walk = async (hud: Hud) => {
    const limit = storm ? LIMIT_MS.storm : LIMIT_MS.walk
    const pace = storm ? { quiet: 260, most: 4_000, find: 2_500 } : { quiet: 420, most: 6_000, find: 5_000 }
    await quiet(recorder, pace.quiet, pace.most)
    // One missing step settles a run of a storm. The first run has to show all that is always missing.
    const enough = () => Boolean(storm && run && seen.missed.length)
    while (state.step < plan.steps.length && !stopped && !enough()) {
      if (Date.now() - state.since > limit) {
        add(seen.missed, 'the rest of the steps in time')
        break
      }
      await hud.ready()
      if (stopped) return
      const step = plan.steps[state.step] as WalkStep
      hud.step(state.step, sayStep(step))
      // Before it is done: a step that loads another page never comes back here.
      state.step++
      seen.steps++
      save()
      if (step.kind === 'reload') {
        location.reload()
        return
      }
      if (step.kind === 'go') {
        const end = performance.now() + 2_500
        while (address() !== step.target && performance.now() < end) await sleep(60)
        if (pathOf(address()) !== pathOf(step.target)) {
          location.assign(step.target)
          return
        }
      } else {
        const element = step.target === 'body' ? document.body : await appear(step, pace.find)
        if (!element) add(seen.missed, sayStep(step).replace(/^\S+ (?=.)/, ''))
        else {
          await hud.point(element, step.kind)
          if (step.kind === 'click') press(element)
          else if (step.kind === 'input') {
            if (!fill(element, step.detail ?? '')) add(seen.missed, sayStep(step))
          } else if (step.kind === 'submit') element.closest('form')?.requestSubmit()
          else {
            const key = { key: step.detail ?? 'Enter', code: step.detail ?? 'Enter', bubbles: true, cancelable: true }
            element.dispatchEvent(new KeyboardEvent('keydown', key))
            element.dispatchEvent(new KeyboardEvent('keyup', key))
          }
        }
      }
      await quiet(recorder, pace.quiet, pace.most)
      save()
    }
    if (stopped) return
    // An error is often a moment behind the click that caused it.
    await sleep(storm ? 300 : 900)
    if (stopped) return
    seen.pointed = plan.pointed.map(({ selector }) => {
      try {
        const element = document.querySelector<HTMLElement>(selector)
        return element ? (element.innerText || (element as HTMLInputElement).value || '').trim().slice(0, 2_000) : null
      } catch {
        // Written by an older panel, in a form this browser does not read. The same as not there.
        return null
      }
    })
    seen.words = readable().length
    save()
    letGo()
    const problem = await postResult(server, token, run, seen)
    if (storm && !problem && run + 1 < storm.runs) return open(run + 1)
    if (storm) {
      rewind(false)
      sessionStorage.removeItem(START)
    }
    hud.done(
      storm
        ? {
            verdict: 'done',
            why: `The page went through all ${storm.runs} runs. Which ones broke it is on the session.`,
          }
        : judgeWalk(plan, seen),
      { session, problem, again: () => open(0) },
    )
  }

  const begin = () => {
    const hud = openHud({
      steps: plan.steps.length,
      storm,
      stop: () => {
        letGo()
        if (storm) rewind(false)
      },
    })
    walk(hud).catch((error: unknown) => {
      // The app is the developer's and goes on working. Only the walk is over.
      console.warn('[playbug] the walk stopped:', error)
      letGo()
      hud.done(
        { verdict: 'unsure', why: 'The walk stopped by itself. The console says why.' },
        { session, problem: null },
      )
    })
  }
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', begin, { once: true })
  else begin()
}
