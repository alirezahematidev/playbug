/**
 * Entry for the Chrome extension. Runs in the page's MAIN world so it can patch
 * fetch/XHR, and talks to the content script over postMessage — the side panel
 * is the UI, so no widget is mounted here.
 */
import type { LiveSession, PanelMessage, SessionLink, Slice } from '@playbug/core'
import { AGENT_SOURCE, PANEL_SOURCE, sliceCounts } from '@playbug/core/browser'
import { consoleFailure, newestFirst, requestFailure } from './failures.js'
import { Recorder } from './recorder.js'
import { replayInto } from './replay.js'

declare global {
  interface Window {
    __playbug?: Recorder
  }
}

// The content script stamps this onto <html>, but it has to read chrome.storage to
// get it and that is asynchronous — so it is usually still missing here. `configure`
// below is the reliable delivery; this is the fast path when the attribute did make it
// in time, which is the only way to arm replay before the app's first request.
//
// An address and nothing else. This world is the page's own, so whatever is here can be
// read by every script on it: no token is ever sent to it.
let { playbugServer: server } = document.documentElement.dataset

/**
 * The `SessionLink` that makes a recording bigger than a page.
 *
 * The page world cannot reach `chrome.*` at all, so every call goes out as a
 * `postMessage` to the content script, which forwards it to the service worker —
 * the only part of this that outlives a navigation and the only store a second
 * tab on a second origin can read.
 *
 * Everything here resolves and nothing rejects. A hung answer is the case worth
 * being careful about: `settle()` waits on these before building the capsule, so
 * a worker that never replies would leave the panel on "Sending…" for good. They
 * time out into the same degraded answer a refusal gives — the caller keeps its
 * slice, or `settle()` says the recording could not be read — rather than into silence.
 */
const LINK_TIMEOUT_MS = 8_000
const waiting = new Map<number, (result: { ok: boolean; slices?: unknown[] }) => void>()
let linkSeq = 0

function call(
  op: 'put' | 'drain' | 'clear',
  session: string,
  key?: string,
  slice?: Slice,
): Promise<{ ok: boolean; slices?: unknown[] }> {
  const id = ++linkSeq
  return new Promise(resolve => {
    const settle = (result: { ok: boolean; slices?: unknown[] }): void => {
      if (!waiting.delete(id)) return
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      console.warn(`[playbug] the extension did not answer a "${op}" for this recording in time`)
      settle({ ok: false })
    }, LINK_TIMEOUT_MS)
    waiting.set(id, settle)
    post({
      type: 'link',
      id,
      op,
      session,
      key,
      slice,
      counts: slice ? sliceCounts(slice) : undefined,
      failures: slice
        ? newestFirst([...slice.exchanges.map(requestFailure), ...slice.logs.map(consoleFailure)])
        : undefined,
    })
  })
}

const bridgeLink: SessionLink = {
  put: (session, key, slice) => call('put', session, key, slice as Slice).then(result => result.ok),
  drain: session => call('drain', session).then(result => (result.ok ? (result.slices ?? []) : null)),
  clear: session => call('clear', session ?? '').then(() => undefined),
}

const recorder =
  window.__playbug ??
  // serverOrigin keeps the agent from recording Playbug's own API traffic
  // when the dashboard happens to be on an allowed site.
  new Recorder({
    serverOrigin: server,
    link: bridgeLink,
    // The panel presses Record here; the browser has to know, because the next
    // page QA opens is usually not this one.
    onSession: session => post({ type: 'session', session }),
    // Kept by the extension, because a mark is worth making on a page nobody is
    // recording and has to outlive the page when somebody is.
    onMark: () => post({ type: 'mark' }),
  })

// Set when the extension puts this file into a page that already has it, after an update.
// The first copy is still listening, and two would answer every button twice.
const already = Boolean(window.__playbug)

if (!already) {
  window.__playbug = recorder

  // Replay is armed by the address alone, so a link works without the panel open. The
  // recording is fetched before the network is patched and applied straight after, so
  // the app's first request is already covered.
  // `install()` only observes — console, errors, clicks. The page's `fetch` and
  // `XMLHttpRequest` stay untouched until a recording starts or a replay arms
  // (see `Recorder.patch`), so a page nobody is recording keeps its native
  // network APIs. `loadReplay` below patches before the app's first request.
  if (server) replayInto(recorder, server, () => recorder.install())
  else recorder.install()
}

const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * Everything this file does happens inside somebody else's page, so nothing here
 * may throw into it.
 *
 * `postMessage` structure-clones, and a value it cannot clone throws
 * synchronously — from inside the recorder's own emit loop, which is where a
 * single bad state push would have taken the recorder down with it.
 */
const post = (message: Record<string, unknown>): void => {
  try {
    window.postMessage({ source: AGENT_SOURCE, ...message }, '*')
  } catch (error) {
    // The panel is what a failure here would normally be reported *to*, so the
    // page's console is the only place left to say it.
    console.warn('[playbug] the agent could not reach the panel:', describe(error))
  }
}

if (!already) recorder.subscribe(state => post({ type: 'state', state }))

window.addEventListener('message', event => {
  if (already || event.source !== window) return
  const message = event.data as PanelMessage | undefined
  if (message?.source !== PANEL_SOURCE) return

  try {
    handle(message)
  } catch (error) {
    // A panel command that throws degrades to that command doing nothing. It is
    // never an uncaught error in an app somebody is already trying to debug —
    // a page that works worse with the agent installed than without it is the
    // end of the product.
    console.warn(`[playbug] the agent could not handle "${message.type}":`, error)
    // Into the session's own console tab as well, so it is in the capsule rather
    // than only in a console nobody kept.
    recorder.log('warn', `[playbug] "${message.type}" failed: ${describe(error)}`)
  }
})

function handle(message: PanelMessage): void {
  switch (message.type) {
    case 'start':
      recorder.start()
      break
    case 'stop':
      recorder.stop()
      break
    case 'discard':
      recorder.discard()
      break
    case 'mark':
      recorder.mark()
      break
    case 'exitReplay':
      recorder.exitReplay()
      break
    case 'requestState':
      post({ type: 'state', state: recorder.state() })
      break
    case 'setForce':
      recorder.setForce(message.key, message.force)
      break
    case 'linkResult': {
      waiting.get(message.id)?.({ ok: message.ok, slices: message.slices })
      break
    }
    /**
     * The session as the browser holds it. Sent on load and on every change, so
     * this one message covers joining a recording that started in another tab,
     * being handed the DOM when QA switches to this tab, and being told the
     * recording is over because they pressed Stop somewhere else.
     */
    case 'sessionState': {
      if (message.session) recorder.join(message.session as LiveSession, message.owner)
      else recorder.leaveSession()
      break
    }
    case 'configure': {
      const late = !server
      server = message.serverUrl || server
      // Without this the agent records Playbug's own API traffic.
      recorder.configure({ ...message.config, serverOrigin: server })
      if (!late || !server) break
      replayInto(recorder, server)
      break
    }
    case 'report':
      recorder.takeBuffer()
      break
    case 'findNode':
      post({ type: 'node', id: message.id, nodeId: recorder.nodeIdOf(message.selector) })
      break
    case 'pack': {
      void recorder
        .settle()
        .then(() => {
          // Whether Record was pressed is read before anything is built: a page with
          // nothing parked and nothing recorded is only what it was already keeping.
          const live = recorder.recorded
          const capsule = recorder.build({ title: '', note: '', reporter: '', severity: 'major', tags: [] })
          post({
            type: 'capsule',
            payload: recorder.serialise(capsule),
            startedAt: recorder.zero,
            live,
            ignored: recorder.ignoredCount,
          })
        })
        .catch((error: unknown) => {
          // This one cannot only be logged. The panel is sitting on "Putting the report
          // together" waiting for a capsule that is never going to arrive, and the session
          // it is holding is the thing QA cannot record a second time.
          console.warn('[playbug] the session could not be packed:', error)
          post({ type: 'packFailed', error: `The session could not be packed: ${describe(error)}` })
        })
      break
    }
  }
}

post({ type: 'ready', href: location.href })
