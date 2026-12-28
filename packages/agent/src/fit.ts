import type { Capsule, LogEntry } from '@playbug/core'
import { trimDomEvents } from './trim.js'

/**
 * A session as the JSON that is sent, cut down to `limit` bytes when it is larger. Drops
 * the heaviest payloads first rather than failing an upload outright.
 */
export function fit(capsule: Capsule, limit: number): string {
  let payload = JSON.stringify(capsule)
  if (payload.length <= limit) return payload
  const trimmed: Capsule = { ...capsule, exchanges: capsule.exchanges.map(e => ({ ...e })) }
  for (const exchange of trimmed.exchanges) {
    if (payload.length <= limit) break
    if (exchange.resBody) {
      exchange.resBody = undefined
      exchange.truncated = true
    }
    payload = JSON.stringify(trimmed)
  }
  // The DOM comes next, trimmed rather than dropped: the oldest events go and
  // the session keeps its end, which is the half the bug is in. Only ever cut
  // at a checkout — see `trim.ts` — and say so in the session's own console,
  // because a replay that is quietly forty seconds long instead of four
  // minutes reads as a broken recorder.
  if (payload.length > limit) {
    const had = trimmed.domEvents.length
    // Everything the capsule costs apart from the DOM — including the line
    // about the trim, which is written into the capsule and has to be paid for
    // before the budget is handed out, not after.
    const overhead =
      payload.length -
      JSON.stringify(trimmed.domEvents).length +
      JSON.stringify(trimNote(capsule.durationMs, 0, had)).length
    const kept = trimDomEvents(trimmed.domEvents, limit - overhead)
    trimmed.logs = [...trimmed.logs, trimNote(capsule.durationMs, kept.length, had)]
    trimmed.domEvents = kept
    payload = JSON.stringify(trimmed)
  }
  // Screenshots go last: QA chose to take each one, so they outrank a body
  // and the DOM stream. Dropping them beats an upload the server refuses.
  if (payload.length > limit) payload = JSON.stringify({ ...trimmed, domEvents: [], shots: [] })
  return payload
}

const trimNote = (t: number, kept: number, had: number): LogEntry => ({
  t,
  level: 'warn',
  text: kept
    ? `[playbug] the DOM recording was trimmed to its last ${kept} of ${had} events to fit the upload limit. The replay starts partway through the session.`
    : `[playbug] the DOM recording (${had} events) did not fit the upload limit and was dropped. There is no replay for this session.`,
})
