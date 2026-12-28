import { useEffect, useState } from 'react'

export type Keys = Partial<Record<'report' | 'mark' | 'shot', string>>

/**
 * The shortcuts as they really are. Somebody can change them in Chrome, and Chrome leaves
 * one out when another extension already has it, so what the manifest asked for is a guess.
 */
export function useKeys(): Keys {
  const [keys, setKeys] = useState<Keys>({})
  useEffect(() => {
    const read = () =>
      void chrome.commands
        .getAll()
        .then(all =>
          setKeys(
            Object.fromEntries(all.flatMap(({ name, shortcut }) => (name && shortcut ? [[name, shortcut]] : []))),
          ),
        )
        .catch((error: unknown) => console.warn('[playbug] could not read the shortcuts:', error))
    read()
    // They are changed on a page of Chrome's own, so coming back is when to look again.
    window.addEventListener('focus', read)
    return () => window.removeEventListener('focus', read)
  }, [])
  return keys
}
