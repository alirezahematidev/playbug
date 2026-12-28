/**
 * What the extension keeps on disk, in one database the worker and the panel share.
 *
 *   * `slices`: a recording while it runs, as each page hands it over.
 *   * `reports`: one that has stopped and is waiting for its words.
 *   * `outbox`: one somebody has sent and the server has not confirmed.
 *
 * Not `chrome.storage.local`, which copies every write to every listener in every tab.
 */
export type StoreName = 'slices' | 'reports' | 'outbox'

const DB_NAME = 'playbug-sessions'
const STORES: StoreName[] = ['slices', 'reports', 'outbox']

let db: Promise<IDBDatabase> | null = null

function open(): Promise<IDBDatabase> {
  if (db) return db
  db = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 2)
    request.onupgradeneeded = () => {
      for (const name of STORES) {
        if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name)
      }
    }
    request.onsuccess = () => {
      // Two contexts hold this open. Without it, the next version's upgrade waits for
      // whichever of them nobody closes.
      request.result.onversionchange = () => {
        request.result.close()
        db = null
      }
      resolve(request.result)
    }
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('indexedDB blocked'))
  })
  // A failed open must not be cached as a permanently poisoned promise.
  db = db.catch(error => {
    db = null
    throw error
  })
  return db
}

/** Settles with the transaction, not the request: a write is only stored once that commits. */
export function run<T>(
  name: StoreName,
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T> | null,
): Promise<T | null> {
  return open().then(
    connection =>
      new Promise<T | null>((resolve, reject) => {
        const tx = connection.transaction(name, mode)
        const request = work(tx.objectStore(name))
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error ?? new Error(`the ${name} transaction was aborted`))
        tx.oncomplete = () => resolve(request ? (request.result ?? null) : null)
      }),
  )
}

export const get = <T>(name: StoreName, key: string): Promise<T | null> =>
  run<T>(name, 'readonly', store => store.get(key) as IDBRequest<T>)

export const all = async <T>(name: StoreName): Promise<T[]> =>
  (await run<T[]>(name, 'readonly', store => store.getAll() as IDBRequest<T[]>)) ?? []

export const put = (name: StoreName, key: string, value: unknown): Promise<unknown> =>
  run(name, 'readwrite', store => store.put(value, key))

export const drop = (name: StoreName, key: string): Promise<unknown> =>
  run(name, 'readwrite', store => {
    store.delete(key)
    return null
  })

/**
 * Changes one value in `chrome.storage.local`. The worker and every open panel edit the
 * same lists, and an `await` between a read and its write is all it takes to lose one of
 * the two, so each key has a lock they all share.
 */
export async function edit<T>(key: string, empty: T, change: (value: T) => T): Promise<T> {
  return navigator.locks.request(`playbug:${key}`, async () => {
    const stored = (await chrome.storage.local.get(key)) as Record<string, T | undefined>
    const next = change(stored[key] ?? empty)
    await chrome.storage.local.set({ [key]: next })
    return next
  }) as Promise<T>
}

export async function read<T>(key: string, empty: T): Promise<T> {
  return ((await chrome.storage.local.get(key)) as Record<string, T | undefined>)[key] ?? empty
}
