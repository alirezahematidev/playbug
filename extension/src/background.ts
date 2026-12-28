import type { Capsule, Failure, LiveSession, SessionTotals, Shot, Slice } from '@playbug/core'
import { api, Refusal } from './api'
import { flash, paint, paintAll } from './badge'
import { cropShot, fullPageShot } from './capture'
import {
  type Connection,
  listedPatterns,
  placeOf,
  readConfig,
  readConnection,
  readWorkspace,
  type Workspace,
} from './config'
import { addNote, clearNotes, keepShot, type Note, NOTES, notesFor } from './gathered'
import { discard, flush, OUTBOX_ALARM } from './outbox'
import { type Held, withNotes } from './report'
import { put, read, run } from './store'
import { activeTab, ask } from './tabs'

// ── where Playbug runs ─────────────────────────────────────────────────────────
//
// Only on the sites a project lists. The agent reads response bodies, so a page nobody
// listed gets no content script at all, rather than one that decides to keep quiet.
//
// The list is the server's, and the last answer is kept: a server that is unreachable
// changes nothing. Pointing at another Playbug removes it, and with it every content script.

const SCRIPTS = [
  { id: 'playbug-agent', js: ['injected.js'], world: 'MAIN' },
  { id: 'playbug-bridge', js: ['content.js'], world: 'ISOLATED' },
] as const

const REFRESH_ALARM = 'playbug-refresh'
/** How long a site the owner adds can take to reach somebody who never opens the panel. */
const REFRESH_MINUTES = 10

/** Asks the server who this is and where it may record. Every way that can fail is a state the panel shows. */
async function refresh(): Promise<void> {
  const { name, serverUrl } = await readConfig()
  /** Somebody typed another address, or another name, while the answer was on its way. */
  const stale = async () => {
    const now = await readConfig()
    return now.name !== name || now.serverUrl !== serverUrl
  }
  try {
    let answer = await api.workspace()
    // A name nobody there has heard of: a first visit, or a Playbug whose folder was replaced.
    if (!answer.user && name) {
      await api.join()
      answer = await api.workspace()
    }
    if (await stale()) return
    const { user } = answer
    if (!user) return await nameless()
    await chrome.storage.local.set({
      workspace: { ...answer, user } satisfies Workspace,
      connection: { state: 'ok' } satisfies Connection,
    })
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    if (await stale()) return
    if (error.reason === 'name') return nameless(error.message)
    const state = error.reason === 'outdated' ? 'outdated' : 'unreachable'
    await chrome.storage.local.set({ connection: { state, error: error.message } satisfies Connection })
  }
}

/** Nothing is recorded for somebody who cannot send it yet. */
async function nameless(error?: string): Promise<void> {
  await chrome.storage.local.remove('workspace')
  await chrome.storage.local.set({ connection: { state: 'nameless', error } satisfies Connection })
}

/** Chrome refuses a whole registration over one bad pattern, so each is tried alone first. */
async function usable(patterns: string[]): Promise<string[]> {
  const verdicts = await Promise.all(
    patterns.map(pattern =>
      chrome.permissions.contains({ origins: [pattern] }).then(
        () => true,
        (error: unknown) => {
          console.warn(`[playbug] Chrome will not take the site ${pattern}:`, error)
          return false
        },
      ),
    ),
  )
  return patterns.filter((_, at) => verdicts[at])
}

async function register(): Promise<void> {
  const matches = await usable(listedPatterns(await readWorkspace()))
  const existing = await chrome.scripting.getRegisteredContentScripts()
  const same =
    existing.length === (matches.length ? SCRIPTS.length : 0) &&
    existing.every(script => [...(script.matches ?? [])].sort().join() === [...matches].sort().join())
  if (!same) {
    if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: existing.map(script => script.id) })
    if (matches.length) {
      await chrome.scripting.registerContentScripts(
        SCRIPTS.map(({ id, js, world }) => ({
          id,
          js: [...js],
          world,
          matches,
          runAt: 'document_start',
          allFrames: false,
        })),
      )
    }
  }
  await joinOpenTabs()
  await menus(matches)
}

/**
 * A page open since before its site was listed, or before the extension was installed,
 * has no agent, and a registration only reaches the next load. Putting it in now is what
 * lets somebody enable a site without losing the bug on their screen.
 */
async function joinOpenTabs(): Promise<void> {
  const workspace = await readWorkspace()
  const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] })
  await Promise.all(
    tabs.map(async ({ id, url, discarded }) => {
      if (id === undefined || !url || discarded || !placeOf(workspace, url)) return
      if (await ask(id, { type: 'playbug:here' })) return
      try {
        for (const { js, world } of SCRIPTS) {
          await chrome.scripting.executeScript({
            target: { tabId: id },
            files: [...js],
            world,
            injectImmediately: true,
          })
        }
      } catch (error) {
        // An error page, or a tab that closed. The panel offers a reload where it matters.
        console.warn(`[playbug] could not join a tab that was already open:`, error)
      }
    }),
  )
}

/**
 * One at a time. Both halves are read-modify-write on the browser's own list, and two
 * overlapping runs register the same id twice, which Chrome refuses for the whole batch.
 */
let queue: Promise<void> = Promise.resolve()

function sync(work: () => Promise<void>): Promise<void> {
  queue = queue.then(work).catch(error => console.warn('[playbug] could not update where Playbug runs:', error))
  return queue
}

const resync = (): Promise<void> =>
  sync(async () => {
    await refresh()
    await register()
    // The server has just answered, or the list of who and where has changed: either is a
    // reason a report that was waiting can go now.
    void flush((await readConnection()).state === 'ok' ? 'now' : 'due')
    void paintAll()
  })

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch(error => console.warn('[playbug] the toolbar button will not open the panel:', error))
  for (const { id, title } of MENUS) {
    chrome.contextMenus.create({ id, title, contexts: ['all'], visible: false }, () => {
      // An update finds the ones the last version made, which are the same ones.
      void chrome.runtime.lastError
    })
  }
  void resync()
})
chrome.runtime.onStartup.addListener(() => void resync())

void chrome.alarms.create(REFRESH_ALARM, { periodInMinutes: REFRESH_MINUTES })
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === REFRESH_ALARM) void resync()
  if (alarm.name === OUTBOX_ALARM) void flush()
})

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return
  // A new server or a new person is a new list. A changed list is only a registration.
  if (changes.config) void resync()
  else if (changes.workspace) void sync(register)
  if (
    changes.connection ||
    changes.workspace ||
    Boolean(changes.session?.newValue) !== Boolean(changes.session?.oldValue)
  ) {
    void paintAll()
  }
})
self.addEventListener('online', () => void flush('now'))

// ── with the panel closed ────────────────────────────────────────────────────

const MENUS = [
  { id: 'playbug-report', title: 'Report what just happened' },
  { id: 'playbug-point', title: 'Point at what’s wrong here' },
] as const

/** Only offered where Playbug runs: a menu item that explains why it cannot help is still in the way. */
async function menus(patterns: string[]): Promise<void> {
  await Promise.all(
    MENUS.map(({ id }) =>
      chrome.contextMenus
        .update(id, patterns.length ? { documentUrlPatterns: patterns, visible: true } : { visible: false })
        .catch((error: unknown) => console.warn('[playbug] could not update the right-click menu:', error)),
    ),
  )
}

/**
 * Opens the panel and leaves word of why. Opening has to be the first thing asked, because
 * Chrome only allows it while it can still see the key press that asked for it.
 */
function openToReport(tab: chrome.tabs.Tab | undefined): void {
  if (tab?.windowId !== undefined) {
    void chrome.sidePanel.open({ windowId: tab.windowId }).catch((error: unknown) => {
      console.warn('[playbug] Chrome would not open the panel:', error)
      if (tab.id !== undefined) void flash(tab.id, '!')
    })
  }
  void chrome.storage.session
    .set({ intent: { kind: 'report', at: Date.now() } })
    .catch((error: unknown) => console.warn('[playbug] could not tell the panel what was asked for:', error))
}

/** A mark or a screenshot, asked for from the page. Says on the toolbar whether it happened. */
async function inPage(tab: chrome.tabs.Tab | undefined, message: Record<string, unknown>, done: string): Promise<void> {
  const id = tab?.id ?? (await activeTab())?.id
  if (id === undefined) return
  await flash(id, (await ask(id, message)) ? done : 'off')
}

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'report') openToReport(tab)
  if (command === 'mark') void inPage(tab, { type: 'playbug:mark' }, '⚑')
  if (command === 'shot') void inPage(tab, { type: 'playbug:shoot' }, '⌗')
})
chrome.contextMenus.onClicked.addListener(({ menuItemId }, tab) => {
  if (menuItemId === 'playbug-report') openToReport(tab)
  if (menuItemId === 'playbug-point') void inPage(tab, { type: 'playbug:point', here: true }, '⚑')
})

// ── the session, which is bigger than any one page ───────────────────────────
//
// A recording follows QA: out of the list into the detail page, into a second tab
// for the payment provider, back again. Every one of those is a different document
// with a different `Recorder` in it, and two of them are on different origins, so
// there is nowhere in page-land all of it can be kept. It is kept here instead.
//
// Two things live in this file and nowhere else:
//
//   * **the session record**, in `chrome.storage.local`, which is also the
//     broadcast: every content script listens for it changing, so joining a
//     recording, being handed the DOM and being told it is over are one message.
//     Deliberately small — ids, a clock and seven counters — because Chrome hands
//     the whole value to every listener on every write.
//
//   * **the slices**, in IndexedDB, which is where the recording actually is. Not
//     in `chrome.storage.local`: the same broadcast would then ship megabytes of
//     rrweb events to every tab every couple of seconds.

const SESSION_KEY = 'session'
/** A recording nobody drained is rubbish an hour later, and it is on their disk. */
const STALE_AFTER_MS = 3_600_000

/** The session as stored: what the agent knows, plus whose turn it is to record the DOM. */
interface StoredSession extends LiveSession {
  owner: number | null
  /** Every tab it has reached. */
  tabs?: number[]
  /** What went wrong so far, newest first. Never sent to a page: it is about other sites too. */
  failures?: Failure[]
}

/** Enough to choose from. The session record is copied to every tab on every write. */
const FAILURES_KEPT = 20

const range = (session: string): IDBKeyRange => IDBKeyRange.bound(`${session}-`, `${session}-\uffff`)

/**
 * Stores one slice, and says whether that key was new.
 *
 * Re-parking the same key is normal, not a mistake: a document being torn down
 * flushes its last slice and *also* leaves it in `sessionStorage`, because that
 * asynchronous flush may not get out — and the next document re-parks it under the
 * key the dying one would have used. Whichever way round it lands there is one
 * copy, so the session's totals may only be added the first time.
 */
async function putSlice(session: string, key: string, slice: Slice): Promise<{ ok: boolean; fresh: boolean }> {
  const at = `${session}-${key}`
  try {
    const existing = await run<IDBValidKey>('slices', 'readonly', store => store.getKey(at) as IDBRequest<IDBValidKey>)
    await run('slices', 'readwrite', store => store.put(slice, at))
    return { ok: true, fresh: existing === null || existing === undefined }
  } catch (error) {
    // The page keeps its slice when this answers false. Never silent: this is the
    // path a lost recording would go down.
    console.warn('[playbug] a slice of the recording could not be stored', error)
    return { ok: false, fresh: false }
  }
}

/**
 * Throws when they cannot be read, and deletes nothing: the page clears them once it has
 * them. Deleting here lost the recording whenever the answer did not make it back.
 */
const readSlices = async (session: string): Promise<unknown[]> =>
  (await run<unknown[]>('slices', 'readonly', store => store.getAll(range(session)) as IDBRequest<unknown[]>)) ?? []

async function clearSlices(session?: string): Promise<void> {
  const cutoff = `${Date.now() - STALE_AFTER_MS}-`
  await run('slices', 'readwrite', store => {
    if (session) store.delete(range(session))
    // Session ids start with the millisecond they were minted, so this sweeps up
    // what a tab that crashed mid-recording left behind.
    store.delete(IDBKeyRange.upperBound(cutoff))
    return null
  }).catch(() => undefined)
}

async function readSession(): Promise<StoredSession | null> {
  const stored = await chrome.storage.local.get(SESSION_KEY).catch(() => ({}) as Record<string, unknown>)
  return (stored[SESSION_KEY] as StoredSession | undefined) ?? null
}

/**
 * Every write to the session record is read-modify-write, and several tabs park
 * slices at once. Serialised through one promise chain — the worker is single
 * threaded, but an `await` in the middle of one update is all it takes for the
 * next to read the totals it is about to overwrite.
 */
let writes: Promise<unknown> = Promise.resolve()

function editSession(change: (session: StoredSession | null) => StoredSession | null): Promise<void> {
  const next = writes.then(async () => {
    const session = change(await readSession())
    if (session) await chrome.storage.local.set({ [SESSION_KEY]: session })
    else await chrome.storage.local.remove(SESSION_KEY)
  })
  // A failed write must not poison the chain for everything queued behind it.
  writes = next.catch(error => console.warn('[playbug] could not update the recording', error))
  return writes as Promise<void>
}

/**
 * Hands the DOM recording to whichever tab is in front.
 *
 * rrweb numbers nodes per recorder, so two pages recording at once put two id
 * spaces into one event stream and the replay mutates nodes belonging to the other
 * document. Everything else — requests, console, clicks — keeps recording in every
 * tab the session has reached; only rrweb is exclusive.
 *
 * It is also what makes a tab *join*: a page picks the session up the first time it
 * is named owner, so opening a recording does not patch forty background tabs
 * somebody has had open since Tuesday.
 */
async function handOver(): Promise<void> {
  const owner = (await activeTab())?.id ?? null
  await editSession(session => (session && session.owner !== owner ? { ...session, owner } : session))
}

chrome.tabs.onActivated.addListener(({ tabId }) => {
  void handOver()
  void paint(tabId)
})
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === 'complete' || change.url) void paint(tabId)
})
chrome.windows.onFocusChanged.addListener(() => void handOver())

const addTotals = (totals: SessionTotals, counts: Partial<SessionTotals>): SessionTotals => ({
  exchanges: totals.exchanges + (counts.exchanges ?? 0),
  logs: totals.logs + (counts.logs ?? 0),
  actions: totals.actions + (counts.actions ?? 0),
  domEvents: totals.domEvents + (counts.domEvents ?? 0),
  frames: totals.frames + (counts.frames ?? 0),
  observed: totals.observed + (counts.observed ?? 0),
  errors: totals.errors + (counts.errors ?? 0),
})

/**
 * Uploads run here, not in the page: the service worker has host permissions,
 * so a session can be filed from an origin that never allowed CORS.
 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // A content script cannot find out which tab it is in; only this side can see
  // that, and it is how a page knows whether it is the one holding the DOM.
  if (message?.type === 'playbug:tab') {
    sendResponse({ tabId: sender.tab?.id ?? null })
    return undefined
  }

  /** Record, or Stop, pressed in a page. From here it belongs to the browser. */
  if (message?.type === 'playbug:session') {
    void (async () => {
      const session = message.session as LiveSession | null
      if (session) {
        await clearSlices(session.id)
        // The tab it started in is the tab QA is looking at, but ask rather than
        // assume: the worker may have been asleep through the last few switches.
        const owner = sender.tab?.id ?? (await activeTab())?.id ?? null
        await editSession(() => ({ ...session, owner, tabs: owner === null ? [] : [owner], failures: [] }))
      } else {
        // The slices stay: the page that pressed Stop still has to drain them to
        // build the capsule. They are swept by age, and by the next Record.
        await editSession(() => null)
      }
      sendResponse({ ok: true })
    })()
    return true
  }

  /** One `SessionLink` call, relayed from the agent by the content script. */
  if (message?.type === 'playbug:link') {
    void (async () => {
      try {
        if (message.op === 'put') {
          const { ok, fresh } = await putSlice(message.session as string, message.key as string, message.slice as Slice)
          if (fresh) {
            await editSession(session =>
              session && session.id === message.session
                ? {
                    ...session,
                    totals: addTotals(session.totals, message.counts ?? {}),
                    tabs: [
                      ...new Set([...(session.tabs ?? []), ...(sender.tab?.id === undefined ? [] : [sender.tab.id])]),
                    ],
                    failures: [...((message.failures as Failure[] | undefined) ?? []), ...(session.failures ?? [])]
                      .sort((a, b) => b.t - a.t)
                      .slice(0, FAILURES_KEPT),
                  }
                : session,
            )
          }
          sendResponse({ ok })
          return
        }
        if (message.op === 'drain') {
          sendResponse({ ok: true, slices: await readSlices(message.session as string) })
          return
        }
        await clearSlices((message.session as string) || undefined)
        sendResponse({ ok: true })
      } catch (error) {
        // The agent treats this exactly like a refusal: it keeps its slice, or it tells
        // the panel that the recording could not be read.
        console.warn('[playbug] a recording store call failed', error)
        sendResponse({ ok: false })
      }
    })()
    return true
  }

  if (message?.type === 'playbug:shot') {
    void (async () => {
      try {
        const windowId = sender.tab?.windowId
        if (windowId === undefined) throw new Error('Lost the tab before the screenshot was taken.')
        const shot = await cropShot(await chrome.tabs.captureVisibleTab(windowId, { format: 'png' }), message.rect)
        sendResponse({ ok: true, shot: await kept(shot) })
      } catch (error) {
        sendResponse({ ok: false, error: (error as Error).message })
      }
    })()
    return true
  }

  if (message?.type === 'playbug:fullShot') {
    void (async () => {
      try {
        // The sender is the content script in the tab being captured, so the tab
        // is not something the caller has to get right.
        const tabId = sender.tab?.id
        if (tabId === undefined) throw new Error('Lost the tab before the screenshot was taken.')
        sendResponse({ ok: true, shot: await kept(await fullPageShot(tabId)) })
      } catch (error) {
        sendResponse({ ok: false, error: (error as Error).message })
      }
    })()
    return true
  }

  /** The panel opening, or having just enabled a site. Answered once the scripts are in place. */
  if (message?.type === 'playbug:refresh') {
    void resync()
      .then(readConnection)
      .then(connection => sendResponse({ connection }))
    return true
  }

  /** A page nobody is recording, or one that is, saw something fail. */
  if (message?.type === 'playbug:failed') {
    if (sender.tab?.id !== undefined) void paint(sender.tab.id)
    return undefined
  }

  const work = jobs[message?.type as string]
  if (!work) return undefined
  void work(message)
    .then(answer => sendResponse({ ok: true, ...answer }))
    .catch((error: unknown) => {
      console.warn(`[playbug] ${message.type} failed:`, error)
      sendResponse({ ok: false, error: (error as Error).message })
    })
  return true
})

/** A screenshot, on disk before anybody is told it was taken. */
async function kept(shot: Omit<Shot, 'id' | 't'>): Promise<Shot> {
  const whole: Shot = { ...shot, id: crypto.randomUUID(), t: 0 }
  await keepShot(whole)
  return whole
}

/** What the content script and the panel ask for, and wait to hear about. */
const jobs: Record<string, (message: Record<string, unknown>) => Promise<Record<string, unknown> | void>> = {
  'playbug:keepShot': async ({ shot }) => void (await keepShot(shot as Shot)),
  'playbug:note': async ({ note }) => void (await addNote(note as Note)),

  /** A stopped recording, on its way out of the page it was made in. */
  'playbug:pack': async ({ payload, startedAt, live, ignored }) => {
    const capsule = JSON.parse(payload as string) as Capsule
    const started = startedAt as number
    const { origin } = new URL(capsule.environment.url)
    const notes = notesFor(await read<Note[]>(NOTES, []), origin, live ? started : null)
    const held: Held = {
      id: capsule.id,
      at: Date.now(),
      capsule: withNotes(capsule, notes, started),
      startedAt: started,
      live: Boolean(live),
      ignored: Number(ignored) || 0,
      shots: [],
    }
    await put('reports', held.id, held)
    // In the report now. One left behind would turn up in the next.
    await clearNotes()
    return { id: held.id }
  },

  /** Something is new in the outbox, or somebody pressed Send now. */
  'playbug:outbox': async ({ everything }) => void (await flush(everything ? 'everything' : 'now')),
  'playbug:unqueue': async ({ id }) => void (await discard(id as string)),
}
