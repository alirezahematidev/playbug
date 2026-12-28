import { useSyncExternalStore } from 'react'

/** Whether the window matches, for what a class cannot do: a click that means something else. */
export const useMedia = (query: string): boolean =>
  useSyncExternalStore(
    listener => {
      const list = window.matchMedia(query)
      list.addEventListener('change', listener)
      return () => list.removeEventListener('change', listener)
    },
    () => window.matchMedia(query).matches,
  )
