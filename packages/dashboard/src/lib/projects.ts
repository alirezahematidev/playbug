import { useSyncExternalStore } from 'react'
import { useSession } from '../components/session'
import { useProjects, useUpdateMe } from './api'

const CHOSEN = 'playbug.project'
const LEGACY_DEV_SERVER = 'playbug.devServer'

/** Storage can be blocked, and then the choice simply lasts as long as the page. */
const stored = (key: string): string | null => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

let chosen = stored(CHOSEN)
const watching = new Set<() => void>()

/**
 * The project somebody is looking at, kept across screens and visits. Undefined is all
 * of them, and so is one that has since been deleted. One answer for the whole page: the
 * switcher is in the sidebar, and the list it changes is not.
 */
export function useChosenProject() {
  const { data: projects, isLoading } = useProjects()
  const id = useSyncExternalStore(
    listener => {
      watching.add(listener)
      return () => watching.delete(listener)
    },
    () => chosen,
  )
  const project = projects?.find(entry => entry.id === id)
  const choose = (next: string | undefined) => {
    chosen = next ?? null
    for (const listener of watching) listener()
    try {
      if (next) localStorage.setItem(CHOSEN, next)
      else localStorage.removeItem(CHOSEN)
    } catch (error) {
      console.warn('[playbug] this browser will not remember the project:', error)
    }
  }
  return { projects: projects ?? [], project, choose, isLoading }
}

/** Where *this person's* dev server runs, for one project. Kept beside their name, so it follows them. */
export function useDevServer(projectId: string | null) {
  const { user } = useSession()
  const update = useUpdateMe()
  const kept = projectId ? user.prefs.devServers[projectId] : undefined
  return {
    devServer: kept || stored(LEGACY_DEV_SERVER) || 'http://localhost:5173',
    /** Whether that is this person's answer rather than a guess. */
    chosen: Boolean(kept),
    error: update.error,
    save: (value: string) => {
      if (!projectId || value === kept) return
      update.mutate({ prefs: { ...user.prefs, devServers: { ...user.prefs.devServers, [projectId]: value } } })
    },
  }
}
