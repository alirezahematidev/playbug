import { useCallback, useEffect, useState } from 'react'

export interface Answer<T> {
  /** The last good one, kept while the next is on its way. */
  data: T | null
  error: string | null
  loading: boolean
  again: () => void
}

/**
 * Something the panel asked the server. `key` is what the question depends on: null asks
 * nothing, and a new one drops the answer to the old.
 */
export function useAnswer<T>(key: string | null, ask: () => Promise<T>): Answer<T> {
  const [answer, setAnswer] = useState<{ key: string | null; data: T | null; error: string | null }>({
    key: null,
    data: null,
    error: null,
  })
  const [turn, setTurn] = useState(0)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (key === null) return
    let live = true
    setLoading(true)
    ask()
      .then(data => live && setAnswer({ key, data, error: null }))
      .catch((error: Error) => {
        console.warn('[playbug] the server could not answer:', error)
        if (live) setAnswer(kept => ({ key, data: kept.key === key ? kept.data : null, error: error.message }))
      })
      .finally(() => live && setLoading(false))
    return () => {
      live = false
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `key` is everything `ask` depends on, said by the caller. The function itself is new on every render.
  }, [key, turn])

  const current = answer.key === key ? answer : null
  return {
    data: current?.data ?? null,
    error: current?.error ?? null,
    loading: key !== null && (loading || !current),
    again: useCallback(() => setTurn(at => at + 1), []),
  }
}
