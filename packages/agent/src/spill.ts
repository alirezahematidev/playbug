/**
 * The default `SessionLink`: slices of a recording parked in IndexedDB instead
 * of in the tab's heap.
 *
 * A twenty-minute recording on a chatty app is tens of megabytes of rrweb events
 * and response bodies held in the tab that is already misbehaving — which is the
 * tab least able to afford them. Slices go out here while the recording runs and
 * come back in `settle()`, so only the last couple of seconds are ever resident.
 *
 * Every call resolves rather than rejects into the page: storage can be denied
 * outright (private mode, a blocked origin, a full quota) and a recorder that
 * cannot park a slice has to degrade to holding everything, never to breaking
 * the page it is recording. The caller decides what to do with `false`.
 *
 * This store is per-origin and per-browser-profile, which is exactly its limit:
 * it carries a recording across a reload, and no further. A session that spans
 * tabs and origins is parked in the extension's service worker instead — see the
 * `SessionLink` implementation in `injected.ts`.
 *
 * Keys are `<session>-<writer>-<seq>`: the session is the recording's start time,
 * so a second tab recording the same origin cannot mix its slices into this
 * capsule, and a lexical range is enough to read one session back or to sweep
 * away what a crashed tab left behind.
 */
import type { SessionLink } from '@playbug/core/browser'

const DB_NAME = 'playbug'
const STORE = 'dom-chunks'
/** A recording nobody drained is rubbish an hour later, and it is on their disk. */
const STALE_AFTER_MS = 3_600_000

let db: Promise<IDBDatabase> | null = null

function open(): Promise<IDBDatabase> {
  if (db) return db
  db = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('no indexedDB'))
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('indexedDB blocked'))
  })
  // A failed open must not be cached as a permanently poisoned promise: the next
  // recording gets to try again.
  db = db.catch(error => {
    db = null
    throw error
  })
  return db
}

function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | null): Promise<T | null> {
  return open().then(
    connection =>
      new Promise<T | null>((resolve, reject) => {
        const tx = connection.transaction(STORE, mode)
        const request = work(tx.objectStore(STORE))
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error ?? new Error('spill transaction aborted'))
        // Resolve on the transaction, not the request: a write is only really
        // out of the heap once the transaction commits.
        tx.oncomplete = () => resolve(request ? request.result : null)
      }),
  )
}

const range = (session: string): IDBKeyRange => IDBKeyRange.bound(`${session}-`, `${session}-￿`)

export const localLink: SessionLink = {
  put(session, key, slice) {
    return run('readwrite', store => store.put(slice, `${session}-${key}`))
      .then(() => true)
      .catch((error: unknown) => {
        console.warn('[playbug] this slice of the recording could not be parked on disk, keeping it in memory', error)
        return false
      })
  },

  drain(session) {
    return run<unknown[]>('readonly', store => store.getAll(range(session)) as IDBRequest<unknown[]>)
      .then(slices => slices ?? [])
      .catch((error: unknown) => {
        console.warn('[playbug] the parked part of this recording could not be read back', error)
        return null
      })
  },

  clear(session) {
    const cutoff = `${Date.now() - STALE_AFTER_MS}-`
    return run('readwrite', store => {
      if (session) store.delete(range(session))
      store.delete(IDBKeyRange.upperBound(cutoff))
      return null
    })
      .then(() => undefined)
      .catch(() => undefined)
  },
}
