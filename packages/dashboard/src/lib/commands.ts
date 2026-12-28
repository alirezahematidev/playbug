import { type ReactNode, useEffect, useSyncExternalStore } from 'react'

/** Something ⌘K can do. */
export interface Command {
  id: string
  label: string
  /** Other words somebody may look for it by. */
  words?: string
  hint?: string
  icon?: ReactNode
  /** The key that does the same thing, shown so it can be learnt. */
  keys?: string
  run: () => void
}

/** What the screen that is open adds, by screen. The last one to register is listed first. */
let offered: { owner: symbol; title: string; commands: Command[] }[] = []
const listeners = new Set<() => void>()
const tell = () => {
  for (const listener of listeners) listener()
}

/** Offers these in ⌘K for as long as the component is on screen. */
export function useCommands(title: string, commands: Command[]): void {
  useEffect(() => {
    const owner = Symbol(title)
    offered = [{ owner, title, commands }, ...offered]
    tell()
    return () => {
      offered = offered.filter(entry => entry.owner !== owner)
      tell()
    }
  }, [title, commands])
}

export const useOffered = () =>
  useSyncExternalStore(
    listener => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => offered,
  )

/** Every word has to be somewhere, in any order: "dark theme" finds "Theme: dark". */
export const matching = (commands: Command[], text: string): Command[] => {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  return commands.filter(command => {
    const all = `${command.label} ${command.words ?? ''}`.toLowerCase()
    return words.every(word => all.includes(word))
  })
}
