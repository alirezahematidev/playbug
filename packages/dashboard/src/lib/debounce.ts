import { useEffect, useState } from 'react'

/**
 * The settled value of something a person is typing.
 *
 * Both search boxes in this app are wired straight into a query key, so every
 * keystroke was a round trip: cheap against our own SQLite, a JQL call per
 * character against somebody's Jira. The input stays controlled on the raw value
 * so typing never lags; only the fetch waits.
 */
export function useDebounced<T>(value: T, ms = 350): T {
  const [settled, setSettled] = useState(value)

  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])

  return settled
}
