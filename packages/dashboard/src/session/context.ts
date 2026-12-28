import type { AnswerChange, CapsuleDetail, Cause, Json } from '@playbug/core'
import { createContext, useContext } from 'react'

export const tabIds = ['network', 'console', 'steps', 'streams', 'shots', 'discussion', 'jira', 'details'] as const
export type TabId = (typeof tabIds)[number]

/** What to look at once a tab is open. It all goes in the address, so a link can say it too. */
export interface Target {
  /** A request, by id. */
  req?: string
  /** A field in its answer. */
  path?: string
  /** A console line, by its place in the recording. */
  log?: number
  /** What to narrow the request list to. */
  q?: string
}

/** A question asked of the recorded page: where some words came from, or where a value went. */
export interface Ask {
  /** Clicking the video asks, rather than doing nothing. */
  asking: boolean
  /** The words that were clicked, and when they were on the page. */
  picked: { text: string; at: number } | null
  /** A value out of an answer, to be marked wherever the page says it. */
  finding: { value: Json } | null
}

export interface OpenSession {
  capsule: CapsuleDetail
  causes: Cause[]
  open: (tab: TabId, target?: Target) => void
  /** Answers changed for the next replay, by request. The recording keeps its own. */
  edits: ReadonlyMap<string, AnswerChange>
  edit: (id: string, change: AnswerChange | null) => void
  discardEdits: () => void
  reproduce: () => void
  ask: Ask
  setAsk: (change: Partial<Ask>) => void
  /** Marks a value on the page. Missing when there is no video to mark it in. */
  findOnPage?: (value: Json) => void
}

export const SessionContext = createContext<OpenSession | null>(null)

export function useOpenSession(): OpenSession {
  const session = useContext(SessionContext)
  if (!session) throw new Error('useOpenSession outside of a session')
  return session
}
