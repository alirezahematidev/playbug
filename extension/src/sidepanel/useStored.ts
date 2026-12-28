import { useCallback, useEffect, useState } from 'react'

/** One value in `chrome.storage.local`, and every change the worker or another panel makes to it. */
export function useStored<T>(key: string, empty: T): T {
  const [value, setValue] = useState(empty)
  // The first `empty` for good: a literal in the caller is a new one on every render.
  const [fallback] = useState(empty)
  useEffect(() => {
    let live = true
    let changed = false
    chrome.storage.local
      .get(key)
      .then(stored => {
        if (live && !changed) setValue(((stored as Record<string, T | undefined>)[key] ?? fallback) as T)
      })
      .catch((error: unknown) => console.warn(`[playbug] could not read ${key}:`, error))
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local' || !changes[key]) return
      changed = true
      setValue((changes[key].newValue as T | undefined) ?? fallback)
    }
    chrome.storage.onChanged.addListener(onChanged)
    return () => {
      live = false
      chrome.storage.onChanged.removeListener(onChanged)
    }
  }, [key, fallback])
  return value
}

/**
 * A value in the panel's own `localStorage`, which is there on the first paint and
 * survives the panel closing: somebody checks one detail in another tab, and the report
 * they were writing is still what they come back to.
 */
export function useKept<T>(key: string, empty: T): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(() => readKept(key, empty))
  const set = useCallback(
    (next: T) => {
      setValue(next)
      keep(key, next)
    },
    [key],
  )
  return [value, set]
}

export function readKept<T>(key: string, empty: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw === null ? empty : (JSON.parse(raw) as T)
  } catch (error) {
    console.warn(`[playbug] could not read ${key}:`, error)
    return empty
  }
}

export function keep(key: string, value: unknown): void {
  try {
    if (value === null || value === undefined) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(value))
  } catch (error) {
    // Full, or switched off. What is on screen is still there, only not after a close.
    console.warn(`[playbug] could not keep ${key}:`, error)
  }
}
