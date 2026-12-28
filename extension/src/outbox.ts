import type { Capsule } from '@playbug/core'
import { api, Refusal, type TicketChoices } from './api'
import { readConfig, readWorkspace } from './config'
import { all, drop, edit, get, put } from './store'

/**
 * Every report goes through here. It is on disk before anything is sent and it leaves
 * when the server has said it has it, so a server that is down, a browser that is closed
 * and a worker Chrome stopped all cost a wait and not the report.
 */

export interface Queued {
  id: string
  title: string
  at: number
  bytes: number
  /** Whose report it is, and where it goes. Nobody else may send it. */
  serverUrl: string
  userId: string
  /** What happens once the server has it. */
  assigneeId?: string
  addTo?: { id: string; label: string }
  ticket?: TicketChoices
  /** The recording. Dropped as soon as the server has it. */
  body?: string | ArrayBuffer
  /** Its address there, once it has. */
  url?: string
  attempts: number
  nextAt: number
  error?: string
  /** The server said no, and saying it again changes nothing until somebody does something. */
  refused?: boolean
}

/** What the panel lists. Everything but the recording. */
export type Waiting = Omit<Queued, 'body' | 'ticket'> & {
  sending?: boolean
  /** Written under another name, or for another Playbug. It waits for that one to be back. */
  foreign?: boolean
}

/** What became of one that arrived. */
export interface Delivered {
  id: string
  title: string
  at: number
  url: string
  addedTo?: { id: string; label: string }
  ticket?: { state: 'filed'; key: string; url: string } | { state: 'pending' } | { state: 'failed'; error: string }
  choices?: TicketChoices
  /** Something after the upload that did not work, in words. The report itself is safe. */
  problem?: string
}

export const OUTBOX = 'outbox'
export const DELIVERED = 'delivered'
export const OUTBOX_ALARM = 'playbug-outbox'

const BACKOFF_MS = [30_000, 60_000, 120_000, 300_000, 600_000, 1_800_000]

/** Nothing answered, or it said "not now". Everything else is an answer. */
const passing = (error: unknown): boolean =>
  !(error instanceof Refusal) ||
  error.status === 0 ||
  error.status >= 500 ||
  // These two end when somebody says their name or updates, and the report should go then.
  error.reason === 'name' ||
  [408, 426, 429].includes(error.status)

const words = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** Whether a report belongs to whoever this browser is now. */
async function ownership(): Promise<(entry: Pick<Queued, 'serverUrl' | 'userId'>) => boolean> {
  const [{ serverUrl }, workspace] = await Promise.all([readConfig(), readWorkspace()])
  return entry => entry.serverUrl === serverUrl && entry.userId === workspace?.user.id
}

/** Tells the panels. They cannot be handed the entries themselves: those are megabytes. */
async function publish(sending?: string): Promise<void> {
  const [entries, mine] = await Promise.all([all<Queued>('outbox'), ownership()])
  await edit<Waiting[]>(OUTBOX, [], () =>
    entries
      .sort((a, b) => a.at - b.at)
      .map(({ body: _body, ticket: _ticket, ...rest }) => ({
        ...rest,
        ...(rest.id === sending ? { sending: true } : {}),
        ...(mine(rest) ? {} : { foreign: true }),
      })),
  )
}

/** Chrome wakes the worker for this one, so it is set before anything is tried and not after. */
async function wakeFor(entries: Queued[]): Promise<void> {
  const next = entries.filter(entry => !entry.refused).map(entry => entry.nextAt)
  if (!next.length) return void (await chrome.alarms.clear(OUTBOX_ALARM))
  // Half a minute is the shortest Chrome allows, and it is also how a worker stopped
  // in the middle of an upload gets back to it.
  await chrome.alarms.create(OUTBOX_ALARM, { when: Math.max(Date.now() + 30_000, Math.min(...next)) })
}

/** Stores a report. Resolves once it is on disk, which is when the panel may let go of it. */
export async function queue(
  entry: Pick<Queued, 'id' | 'title' | 'bytes' | 'serverUrl' | 'userId' | 'assigneeId' | 'addTo' | 'ticket' | 'body'>,
): Promise<void> {
  await put('outbox', entry.id, { ...entry, at: Date.now(), attempts: 0, nextAt: 0 } satisfies Queued)
}

async function follow(entry: Queued & { url: string }): Promise<Delivered> {
  const { id, title, url, addTo, assigneeId, ticket } = entry
  const delivered: Delivered = { id, title, at: Date.now(), url, addedTo: addTo, choices: ticket }
  const problems: string[] = []
  /** A "no" to one of these is said and left there. A "not now" keeps the report queued. */
  const step = async (what: string, work: () => Promise<unknown>) => {
    try {
      await work()
    } catch (error) {
      if (passing(error)) throw error
      console.warn(`[playbug] ${what}:`, error)
      problems.push(`${what}: ${words(error)}`)
    }
  }
  if (assigneeId) await step('It could not be assigned', () => api.change(id, { assigneeId }))
  if (addTo) {
    await step(`It could not be added to ${addTo.label}`, async () => {
      await api.merge(id, addTo.id)
    })
  } else if (ticket) {
    try {
      const filed = await api.fileTicket(id, ticket)
      delivered.ticket =
        filed.state === 'filed' ? { state: 'filed', key: filed.ref.key, url: filed.ref.url } : { state: 'pending' }
    } catch (error) {
      if (passing(error)) throw error
      delivered.ticket = { state: 'failed', error: words(error) }
    }
  }
  return problems.length ? { ...delivered, problem: problems.join(' ') } : delivered
}

/** Answers whether anything is there to send the next one to. */
async function send(entry: Queued): Promise<boolean> {
  try {
    if (!entry.url) {
      if (entry.body === undefined) throw new Refusal('This report lost its recording on the way.', 400)
      const { id, url } = await api.upload(entry.body)
      if (id !== entry.id) throw new Refusal('The server answered for another report.', 502)
      entry.url = url
      delete entry.body
      // Before the rest, so a worker that stops here comes back to the rest and not to the upload.
      await put('outbox', entry.id, entry)
    }
    const delivered = await follow({ ...entry, url: entry.url })
    await edit<Delivered[]>(DELIVERED, [], list =>
      [delivered, ...list.filter(({ id }) => id !== entry.id)].slice(0, 10),
    )
    await drop('outbox', entry.id)
    return true
  } catch (error) {
    console.warn('[playbug] a report is still waiting:', error)
    // Thrown away while it was going up, and putting it back would undo that.
    if (!(await get<Queued>('outbox', entry.id))) return true
    const wait = BACKOFF_MS[Math.min(entry.attempts, BACKOFF_MS.length - 1)] as number
    await put('outbox', entry.id, {
      ...entry,
      attempts: entry.attempts + 1,
      nextAt: Date.now() + wait,
      error: words(error),
      refused: !passing(error),
    } satisfies Queued)
    return !(error instanceof Refusal && error.status === 0)
  }
}

/** Chrome stops a worker that looks idle, and one waiting for a slow upload does. */
async function awake<T>(work: () => Promise<T>): Promise<T> {
  const timer = setInterval(() => void chrome.runtime.getPlatformInfo(), 20_000)
  try {
    return await work()
  } finally {
    clearInterval(timer)
  }
}

let running: Promise<void> = Promise.resolve()

/**
 * Sends what is due. `now` is the server having just answered something else, so there is
 * no reason left to wait. `everything` is somebody pressing Send now, which is worth
 * asking again about one that was refused.
 */
export function flush(what: 'due' | 'now' | 'everything' = 'due'): Promise<void> {
  running = running
    .then(async () => {
      const entries = await all<Queued>('outbox')
      if (!entries.length) return void (await publish())
      await wakeFor(entries)
      const mine = await ownership()
      for (const { id } of entries.sort((a, b) => a.at - b.at)) {
        // Read again: it can have been thrown away while the one before it was going up.
        const entry = await get<Queued>('outbox', id)
        if (
          !entry ||
          !mine(entry) ||
          (entry.refused ? what !== 'everything' : what === 'due' && entry.nextAt > Date.now())
        )
          continue
        await publish(id)
        if (!(await awake(() => send(entry)))) break
      }
      await wakeFor(await all<Queued>('outbox'))
      await publish()
    })
    .catch((error: unknown) => console.warn('[playbug] the outbox could not be read:', error))
  return running
}

export async function discard(id: string): Promise<void> {
  await drop('outbox', id)
  await publish()
}

/** One that was refused, back as a file somebody can hand to a person who can help. */
export async function rescue(id: string): Promise<Pick<Capsule, 'id'> & { body: string }> {
  const entry = await get<Queued>('outbox', id)
  if (!entry?.body) throw new Error('That report is not here any more.')
  const { body } = entry
  if (typeof body === 'string') return { id, body }
  const plain = new Response(body).body?.pipeThrough(new DecompressionStream('gzip'))
  return { id, body: await new Response(plain).text() }
}
