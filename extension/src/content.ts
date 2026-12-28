import { placeOf, readConfig, readWorkspace, recorderConfig } from './config'
import type { Note } from './gathered'
import { cancelPick, describe, markOverlay, pick } from './pick'

// Inlined rather than imported: this script runs on every allowed page, and
// importing from @playbug/core drags zod into the bundle for two strings.
// Kept in sync with packages/core/src/bridge.ts.
const AGENT_SOURCE = 'playbug-agent'
const PANEL_SOURCE = 'playbug-panel'

/**
 * Isolated-world bridge. The agent lives in the page's MAIN world so it can
 * patch fetch; this relays between it and the side panel, which cannot touch
 * page globals at all.
 */
const ports = new Set<chrome.runtime.Port>()

/**
 * What the panel has asked this page for. The page can post any message the agent can, so
 * nothing that starts a recording, reads one back or uploads one is believed unless
 * somebody pressed the button for it.
 */
const expected = { start: false, pack: false }

/** The recorder's last word on this page, for whoever asks while the panel is closed. */
let latest: { failures?: unknown[]; last?: string } = {}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== 'playbug') return
  ports.add(port)
  port.onDisconnect.addListener(() => ports.delete(port))
  port.onMessage.addListener(message => {
    // Screenshots, marks and pointing never reach the page world: the overlays and what
    // comes of them all live on this side.
    if (message?.type === 'shot') return startShot()
    if (message?.type === 'mark') return mark()
    if (message?.type === 'point') return void point(null)
    if (message?.type === 'pickText') return void pickText()
    if (message?.type === 'cancelPick') return cancelPick()
    if (message?.type === 'fullShot') return startFullShot()
    if (message?.type === 'edit') return openEditor(message.shot)
    if (message?.type === 'start') expected.start = true
    if (message?.type === 'pack') expected.pack = true
    window.postMessage({ source: PANEL_SOURCE, ...message }, '*')
  })
  window.postMessage({ source: PANEL_SOURCE, type: 'requestState' }, '*')
})

window.addEventListener('message', event => {
  if (event.source !== window) return
  const message = event.data as { source?: string; type?: string; payload?: string; [key: string]: unknown } | undefined
  if (message?.source !== AGENT_SOURCE) return

  // The recording's own plumbing, not anything the panel wants to see: where a
  // slice of the session goes, and what the browser is told when Record is
  // pressed. Both end at the service worker.
  if (message.type === 'link') return relayLink(message)
  if (message.type === 'session') return relaySession(message.session as unknown)

  if (message.type === 'capsule' && message.payload) {
    if (!expected.pack) return
    expected.pack = false
    const { payload, startedAt, live, ignored } = message
    chrome.runtime.sendMessage({ type: 'playbug:pack', payload, startedAt, live, ignored }, response => {
      const failure = chrome.runtime.lastError?.message
      if (!response?.ok) {
        return tell({ type: 'packFailed', error: response?.error ?? `The extension did not answer: ${failure}` })
      }
      // Only now. Until the extension has it on disk, the page's copy is the only one.
      window.postMessage({ source: PANEL_SOURCE, type: 'discard' }, '*')
      tell({ type: 'packed', id: response.id })
    })
    return
  }
  if (message.type === 'packFailed') {
    expected.pack = false
    return tell({ type: 'packFailed', error: String(message.error) })
  }
  if (message.type === 'mark') return mark()
  if (message.type === 'node') {
    nodes.get(message.id as number)?.(message.nodeId as number | undefined)
    return
  }
  if (message.type === 'state') {
    const before = latest.failures?.length ?? 0
    latest = (message.state as typeof latest | undefined) ?? {}
    if ((latest.failures?.length ?? 0) !== before) {
      chrome.runtime.sendMessage({ type: 'playbug:failed' }, () => void chrome.runtime.lastError)
    }
  }
  if (message.type === 'state' || message.type === 'ready') tell(message)
})

// ── marks, and pointing at things ───────────────────────────────────────────

/** Answers to `findNode`, by the number it was asked with. */
const nodes = new Map<number, (nodeId: number | undefined) => void>()
let asked = 0

/** The recording's own name for an element, or nothing when the page does not say in time. */
function nodeOf(selector: string): Promise<number | undefined> {
  const id = ++asked
  return new Promise(resolve => {
    const done = (nodeId: number | undefined) => {
      nodes.delete(id)
      clearTimeout(timer)
      resolve(typeof nodeId === 'number' ? nodeId : undefined)
    }
    const timer = setTimeout(() => done(undefined), 1000)
    nodes.set(id, done)
    window.postMessage({ source: PANEL_SOURCE, type: 'findNode', id, selector }, '*')
  })
}

function keep(note: Pick<Note, 'at' | 'near' | 'pointed'>): void {
  chrome.runtime.sendMessage(
    {
      type: 'playbug:note',
      note: { ...note, id: crypto.randomUUID(), origin: location.origin, label: '' } satisfies Note,
    },
    response => {
      const failure = chrome.runtime.lastError?.message
      if (!response?.ok) tell({ type: 'noted', error: `That was not kept: ${response?.error ?? failure}` })
    },
  )
}

const mark = (): void => keep({ at: Date.now(), near: latest.last ?? '' })

/** `chosen` is the element under a right click, which has already been pointed at. */
async function point(chosen: Element | null): Promise<void> {
  const at = Date.now()
  const element = chosen ?? (await pick('Click what’s wrong. Esc to cancel'))
  tell({ type: 'picked' })
  if (!element) return
  const { selector, text, box } = describe(element)
  keep({ at, near: text, pointed: { selector, text, box, nodeId: await nodeOf(selector) } })
}

async function pickText(): Promise<void> {
  const element = await pick('Click what should not be sent. Esc to cancel')
  if (!element) return tell({ type: 'picked' })
  const { text, texts } = describe(element)
  tell({ type: 'picked', hide: { label: text || 'An element', texts } })
}

/** What was right-clicked, for the menu item that points at it. */
let clicked: Element | null = null
document.addEventListener(
  'contextmenu',
  event => (clicked = event.target instanceof Element ? event.target : null),
  true,
)

function tell(message: Record<string, unknown>): void {
  for (const port of ports) {
    try {
      port.postMessage(message)
    } catch {
      // The panel closed between the message and this line.
      ports.delete(port)
    }
  }
}

// ── the recording, which is held outside this page ──────────────────────────
//
// A session follows QA into other tabs and onto other origins, so it cannot live
// in any one document — see the long note in `background.ts`. This is the relay:
// the page world cannot reach `chrome.*` at all, and the worker cannot reach the
// page, so every message between them comes through here.

/**
 * Which tab this is, which is the only thing needed to work out whether this
 * document is the one that should be recording the DOM. A content script cannot
 * find that out on its own; the worker reads it off the sender.
 */
const myTab: Promise<number | null> = new Promise(resolve => {
  chrome.runtime.sendMessage({ type: 'playbug:tab' }, response => {
    void chrome.runtime.lastError
    resolve((response?.tabId as number | undefined) ?? null)
  })
})

/** Tells the page what the browser currently holds, and whose turn the DOM is. */
async function pushSession(): Promise<void> {
  const stored = await chrome.storage.local.get('session').catch(() => ({}) as Record<string, unknown>)
  const session = stored.session as
    | { id: string; startedAt: number; totals: unknown; owner?: number | null }
    | undefined
  window.postMessage(
    {
      source: PANEL_SOURCE,
      type: 'sessionState',
      // Named one by one. The rest of the record is about other tabs on other sites, and
      // whatever is posted here can be read by this one.
      session: session ? { id: session.id, startedAt: session.startedAt, totals: session.totals } : null,
      owner: session ? session.owner === (await myTab) : false,
    },
    '*',
  )
}

void pushSession()

// The session record is the broadcast: every tab in the browser hears this, which
// is what makes joining a recording, being handed the DOM and being told it is
// over one message rather than three round trips.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.session) void pushSession()
})

function relayLink(message: { [key: string]: unknown }): void {
  // Reading a recording back is how a session is packed. It holds other tabs' traffic, on
  // other sites, so a page does not get it by asking.
  if (message.op === 'drain' && !expected.pack) {
    window.postMessage({ source: PANEL_SOURCE, type: 'linkResult', id: message.id, ok: false }, '*')
    return
  }
  chrome.runtime.sendMessage(
    {
      type: 'playbug:link',
      op: message.op,
      session: message.session,
      key: message.key,
      slice: message.slice,
      counts: message.counts,
      failures: message.failures,
    },
    response => {
      // A worker that has gone away answers nothing. Reading the error marks it
      // handled; the agent hears `ok: false` and keeps hold of its slice.
      void chrome.runtime.lastError
      window.postMessage(
        {
          source: PANEL_SOURCE,
          type: 'linkResult',
          id: message.id,
          ok: Boolean(response?.ok),
          slices: response?.slices,
        },
        '*',
      )
    },
  )
}

function relaySession(session: unknown): void {
  if (session) {
    if (!expected.start) return
    expected.start = false
  }
  chrome.runtime.sendMessage({ type: 'playbug:session', session }, () => void chrome.runtime.lastError)
}

/**
 * Tells the agent where the server is, so a replay link works with the panel closed, and
 * how this project wants to be recorded.
 *
 * Nothing about the person. Whatever is posted here or written to the DOM can be read by every
 * script on the page. Reading storage is asynchronous, so this lands after the agent has
 * started: the attribute is for the times it does not.
 */
async function configure(): Promise<void> {
  const [{ serverUrl }, workspace] = await Promise.all([readConfig(), readWorkspace()])
  const place = placeOf(workspace, location.href)
  document.documentElement.dataset.playbugServer = serverUrl
  window.postMessage(
    {
      source: PANEL_SOURCE,
      type: 'configure',
      serverUrl,
      config: workspace && place ? recorderConfig(workspace, place.project) : undefined,
    },
    '*',
  )
}

const logged = (error: unknown): void => console.warn('[playbug] could not set up the recorder on this page:', error)

void configure().catch(logged)
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.workspace || changes.config)) void configure().catch(logged)
})

/**
 * The two things a full-page capture needs from the page: how tall it is, and
 * somewhere to scroll to. The worker drives the loop, because only an extension
 * world can call `captureVisibleTab`.
 *
 * `instant`, not smooth: a smooth scroll is still animating when the capture is
 * taken, and the stitch comes back with a torn seam.
 */
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  // Asked before the scripts are put into a tab that was already open: twice is two recorders.
  if (message?.type === 'playbug:here') {
    sendResponse(true)
    return undefined
  }

  // Asked by the worker, which paints the toolbar and hears the shortcuts.
  if (message?.type === 'playbug:failures') {
    sendResponse(latest.failures?.length ?? 0)
    return undefined
  }
  if (message?.type === 'playbug:mark' || message?.type === 'playbug:shoot' || message?.type === 'playbug:point') {
    if (message.type === 'playbug:mark') mark()
    else if (message.type === 'playbug:shoot') startShot()
    else void point(message.here ? clicked : null)
    sendResponse(true)
    return undefined
  }

  if (message?.type === 'playbug:metrics') {
    const element = document.scrollingElement ?? document.documentElement
    sendResponse({
      scrollHeight: element.scrollHeight,
      innerHeight: window.innerHeight,
      innerWidth: window.innerWidth,
      scrollY: window.scrollY,
    })
    return undefined
  }

  if (message?.type === 'playbug:scrollTo') {
    window.scrollTo({ top: message.y as number, behavior: 'instant' })
    // The real position, not the requested one: the page may be shorter than
    // asked, and the stitch has to draw where the pixels actually are.
    requestAnimationFrame(() => requestAnimationFrame(() => sendResponse({ y: window.scrollY })))
    return true
  }

  return undefined
})

// ── area screenshots ────────────────────────────────────────────────────────
// The overlay lives here rather than in the agent: it must work whether or not
// a recording is running, and the crop needs chrome.tabs.captureVisibleTab,
// which only an extension world can call.

let overlay: HTMLElement | null = null

function endShot(): void {
  overlay?.remove()
  overlay = null
}

/** The picture itself is kept by the worker, so one taken with the panel closed is not lost. */
function reply(payload: { shot?: unknown; error?: string }): void {
  tell({ source: AGENT_SOURCE, type: 'shot', ...payload })
}

/**
 * The whole page, stitched in the service worker — the only side that can
 * photograph a tab. Routed through here rather than straight from the panel so
 * that every capture takes the same path and answers on the same port, and so
 * the worker can read the tab from the sender instead of being told which it is.
 */
function startFullShot(): void {
  chrome.runtime.sendMessage({ type: 'playbug:fullShot' }, response => {
    void chrome.runtime.lastError
    reply(response?.ok ? { shot: response.shot } : { error: response?.error ?? 'The full-page screenshot failed.' })
  })
}

function startShot(): void {
  if (overlay) return

  const root = document.createElement('div')
  markOverlay(root)
  // Inline styles and the top of the stacking order: this has to sit above an
  // app's own modals, and it must not depend on a stylesheet the page can win.
  //
  // `touch-action:none` is what makes this work on a touch pointer at all — in
  // DevTools device mode, on a tablet, on a real phone. Without it the browser
  // reads the first finger movement as a scroll of the page underneath, takes
  // the pointer for itself, and the drag dies after `pointerdown`: no moves, no
  // box, and a `pointercancel` nobody was listening for. `preventDefault` on
  // pointerdown does not help — the gesture decision is made from this property,
  // not from the event.
  root.style.cssText =
    'position:fixed;inset:0;z-index:2147483647;cursor:crosshair;background:rgba(9,10,18,.35);user-select:none;touch-action:none;-webkit-user-select:none'

  const box = document.createElement('div')
  box.style.cssText =
    'position:fixed;display:none;pointer-events:none;border:1px solid #fff;background:rgba(255,255,255,.14);box-shadow:0 0 0 1px rgba(9,10,18,.5)'

  const hint = document.createElement('div')
  // No Esc on a touch device, and a tap is the gesture people already try.
  hint.textContent = 'Drag to capture — tap or Esc to cancel'
  hint.style.cssText =
    'position:fixed;top:12px;left:50%;transform:translateX(-50%);padding:6px 12px;border-radius:999px;background:rgba(9,10,18,.85);color:#fff;font:500 12px/1.4 system-ui,sans-serif;pointer-events:none'

  root.append(box, hint)
  document.documentElement.append(root)
  overlay = root

  let origin: { x: number; y: number } | null = null
  let rect = { x: 0, y: 0, w: 0, h: 0 }

  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    cancel()
  }

  const cancel = () => {
    document.removeEventListener('keydown', onKey, true)
    endShot()
    // No error: a cancelled drag is a decision, not a failure.
    reply({})
  }

  root.addEventListener('pointerdown', event => {
    event.preventDefault()
    // Without capture, releasing outside the viewport never fires pointerup and
    // the overlay is stuck over the page.
    root.setPointerCapture(event.pointerId)
    origin = { x: event.clientX, y: event.clientY }
    box.style.display = 'block'
  })

  root.addEventListener('pointermove', event => {
    if (!origin) return
    rect = {
      x: Math.min(origin.x, event.clientX),
      y: Math.min(origin.y, event.clientY),
      w: Math.abs(event.clientX - origin.x),
      h: Math.abs(event.clientY - origin.y),
    }
    box.style.left = `${rect.x}px`
    box.style.top = `${rect.y}px`
    box.style.width = `${rect.w}px`
    box.style.height = `${rect.h}px`
  })

  // The browser can still take the pointer away — a system gesture, a phone call,
  // the tab losing focus mid-drag. Left unhandled that is an overlay stuck over
  // someone's app with no way out but a reload.
  root.addEventListener('pointercancel', cancel)

  root.addEventListener('pointerup', () => {
    document.removeEventListener('keydown', onKey, true)
    // A click with no drag is how people dismiss an overlay they opened by
    // mistake, so treat anything too small to see as a cancel.
    if (rect.w < 4 || rect.h < 4) return cancel()

    const shape = { ...rect, viewportWidth: window.innerWidth }
    endShot()
    // captureVisibleTab photographs the tab, overlay included. Two frames is
    // what it takes for the removal above to be on screen first.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        chrome.runtime.sendMessage({ type: 'playbug:shot', rect: shape }, response => {
          void chrome.runtime.lastError
          reply(response?.ok ? { shot: response.shot } : { error: response?.error ?? 'The screenshot failed.' })
        })
      }),
    )
  })

  document.addEventListener('keydown', onKey, true)
}

/**
 * The markup editor, over the page it is describing.
 *
 * An iframe rather than a drawing surface built here: the editor is the panel's
 * own React component served from an extension page, so there is one editor and
 * not a second one written in DOM calls that drifts from it. The page's own CSS
 * cannot reach inside an iframe either, which a bare overlay would have to fight
 * on every customer's app.
 *
 * The picture goes over `postMessage` once the frame says it is listening; a
 * screenshot is megabytes of base64 and the URL is not the place for it.
 */
let editor: HTMLIFrameElement | null = null

function openEditor(shot: unknown): void {
  if (editor) return

  const frame = document.createElement('iframe')
  frame.src = chrome.runtime.getURL('editor.html')
  // Above the app's own modals, and its own stacking context so nothing on the
  // page can sit on top of it. The colour scheme is the editor's own: when the two differ
  // Chrome paints the frame solid, and the page behind it is gone.
  frame.style.cssText =
    'position:fixed;inset:0;width:100vw;height:100vh;z-index:2147483647;border:0;color-scheme:light dark'
  frame.allow = 'clipboard-write'

  const done = (marked: unknown) => {
    window.removeEventListener('message', onMessage)
    frame.remove()
    editor = null
    // A cancel answers too: the panel is showing "opened in the page" until it
    // hears back, and a silent close would strand it there.
    if (!marked) return reply({})
    chrome.runtime.sendMessage({ type: 'playbug:keepShot', shot: marked }, response => {
      const failure = chrome.runtime.lastError?.message
      reply(response?.ok ? { shot: marked } : { error: `The marks were not kept: ${response?.error ?? failure}` })
    })
  }

  const onMessage = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow) return
    if (event.data?.type === 'playbug:editor-ready')
      frame.contentWindow?.postMessage({ type: 'playbug:edit', shot }, '*')
    if (event.data?.type === 'playbug:edited') done(event.data.shot)
  }

  window.addEventListener('message', onMessage)
  document.documentElement.append(frame)
  editor = frame
}
