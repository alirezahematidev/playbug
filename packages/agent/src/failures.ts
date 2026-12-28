import type { Exchange, Failure, LogEntry, Observed } from '@playbug/core'

/**
 * What went wrong, short enough for a list somebody picks from. The recorder, the worker
 * and the report form all name a failure through here, so the one QA ticked while
 * recording is found again in the finished session.
 */

const pathOf = (url: string): string => {
  try {
    return new URL(url).pathname
  } catch {
    return url.split('?')[0] ?? url
  }
}

export const requestFailure = ({ id, t, method, url, status, failed }: Exchange): Failure | null =>
  failed || status >= 400
    ? { kind: 'request', ref: id, t, label: pathOf(url).slice(0, 200), method, status: failed ? 0 : status }
    : null

export function consoleFailure({ t, level, text }: LogEntry): Failure | null {
  if (level !== 'error') return null
  const label = (text.split('\n')[0] ?? '').replace(/^Uncaught (\(in promise\) )?/, '').slice(0, 200)
  return { kind: 'console', ref: `${t}:${label}`, t, label }
}

/** From the browser's own timeline, which knows an answer's status and not how it was asked for. */
export const observedFailure = ({ t, url, status }: Observed): Failure | null =>
  status && status >= 400
    ? { kind: 'request', ref: `${t}:${url}`.slice(0, 64), t, label: pathOf(url).slice(0, 200), status }
    : null

/** Newest first, which is usually the one QA has just seen. */
export const newestFirst = (failures: (Failure | null)[]): Failure[] =>
  failures.filter(failure => failure !== null).sort((a, b) => b.t - a.t)
