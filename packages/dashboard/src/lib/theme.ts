import { useSyncExternalStore } from 'react'

export type Theme = 'system' | 'light' | 'dark'
const KEY = 'playbug.theme'
const listeners = new Set<() => void>()

/** Private browsing can refuse storage. The theme then lasts as long as the tab. */
let chosen: Theme = (() => {
  try {
    const saved = localStorage.getItem(KEY)
    return saved === 'light' || saved === 'dark' ? saved : 'system'
  } catch {
    return 'system'
  }
})()

const apply = () => {
  if (chosen === 'system') delete document.documentElement.dataset.theme
  else document.documentElement.dataset.theme = chosen
}
apply()

export function setTheme(next: Theme): void {
  chosen = next
  apply()
  try {
    localStorage.setItem(KEY, next)
  } catch (error) {
    console.warn('[playbug] the browser would not keep the theme:', error)
  }
  for (const listener of listeners) listener()
}

export const useTheme = (): Theme =>
  useSyncExternalStore(
    listener => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => chosen,
  )
