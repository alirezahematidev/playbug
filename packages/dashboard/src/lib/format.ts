const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })

export function relativeTime(timestamp: number): string {
  // Timestamps from another machine — Jira, mostly — can land slightly ahead of
  // the browser clock. "in 14 seconds" for something that already happened reads
  // as a bug, so anything in the near future is simply now.
  const skew = timestamp - Date.now()
  if (skew > 0 && skew < 60_000) return 'just now'
  const seconds = Math.round(skew / 1000)
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['second', 60],
    ['minute', 60],
    ['hour', 24],
    ['day', 7],
    ['week', 4.35],
    ['month', 12],
    ['year', Infinity],
  ]
  let value = seconds
  for (const [unit, span] of units) {
    if (Math.abs(value) < span) return rtf.format(Math.round(value), unit)
    value /= span
  }
  return rtf.format(Math.round(value), 'year')
}

/** For a column of them: `4m`, `2h`, `3d`, and then the date. */
export function ago(timestamp: number): string {
  const seconds = Math.max(0, (Date.now() - timestamp) / 1000)
  if (seconds < 60) return 'now'
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`
  if (seconds < 7 * 86_400) return `${Math.floor(seconds / 86_400)}d`
  return new Date(timestamp).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

export const duration = (ms: number): string =>
  // Negative is a real answer here: an observed call from before Record started
  // sits behind the timeline's origin, and `-4200ms` rather than `−4.2s` is how
  // it used to read.
  ms < 0
    ? `−${duration(-ms)}`
    : ms >= 60_000
      ? `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`
      : ms >= 1000
        ? `${(ms / 1000).toFixed(1)}s`
        : `${Math.round(ms)}ms`

/**
 * A duration measured in days, not milliseconds.
 *
 * `duration` above is for a request — it tops out at minutes and seconds, which
 * renders a two-week cycle time as "20160m 0s". Anything on the metrics tab is
 * days or hours, and one decimal is as much precision as a median of nine
 * tickets can honestly carry.
 */
export const span = (ms: number): string => {
  if (ms >= 86_400_000) return `${(ms / 86_400_000).toFixed(ms < 864_000_000 ? 1 : 0)}d`
  if (ms >= 3_600_000) return `${Math.round(ms / 3_600_000)}h`
  return `${Math.max(1, Math.round(ms / 60_000))}m`
}

export const bytes = (n: number): string =>
  n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} kB` : `${n} B`

export function pathOf(url: string): string {
  try {
    const parsed = new URL(url)
    return parsed.pathname + parsed.search
  } catch {
    return url
  }
}

export function originOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

export function prettyJson(text: string | undefined): { code: string; lang: 'json' | 'text' } {
  if (!text) return { code: '', lang: 'text' }
  try {
    return { code: JSON.stringify(JSON.parse(text), null, 2), lang: 'json' }
  } catch {
    return { code: text, lang: 'text' }
  }
}

/**
 * The recorded page on the developer's own machine, with the token that opens the
 * recording. Built as a URL: a route with a #fragment would otherwise swallow it.
 */
export function replayUrl(devServer: string, route: string, token: string): string {
  const base = /^https?:\/\//i.test(devServer.trim()) ? devServer.trim() : `http://${devServer.trim()}`
  const url = new URL(`${base.replace(/\/+$/, '')}${route.startsWith('/') ? '' : '/'}${route}`)
  url.searchParams.set('playbug', token)
  return url.href
}
