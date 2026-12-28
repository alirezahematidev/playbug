import { closedStatuses, type Deployment, environments, type Severity, severities } from '@playbug/core'
import type { Sql } from './sql.js'

/**
 * How the team is doing, out of Playbug's own rows: what was reported, how long it took
 * to fix and check, what breaks most, and how much of it reached production.
 *
 * A number with nothing under it is null, never zero. "No bug was fixed in this
 * window" and "bugs are fixed instantly" must not draw the same chart.
 */
export interface Metrics {
  days: number
  /** One entry per day, oldest first, days with nothing included. */
  perDay: { day: string; total: number; bySeverity: Record<Severity, number> }[]
  total: number
  /** Still waiting on somebody, right now, whatever the window. */
  open: number
  openToFixed: Span
  fixedToVerified: Span
  topRequests: { method: string; path: string; status: number; sessions: number }[]
  topErrors: { text: string; sessions: number }[]
  byDeployment: { deployment: Deployment | null; sessions: number }[]
  /** Share of placed sessions that were found in production. */
  escapeRate: number | null
}

export interface Span {
  medianMs: number | null
  count: number
}

const DAY = 86_400_000

const median = (values: number[]): number | null => {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2
    ? (sorted[middle] as number)
    : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2
}

const span = (values: number[]): Span => ({ medianMs: median(values), count: values.length })

/** A move from one status to another, as the activity log keeps it. */
interface Move {
  capsuleId: string
  at: number
  to: string
}

/**
 * How long each bug took to fix, and each fix to verify. A bug that was reopened is
 * timed to its last fix, because the first one did not work; a verdict counts from
 * the fix it confirmed.
 */
export function timeToFix(
  created: Map<string, number>,
  moves: Move[],
): { openToFixed: number[]; fixedToVerified: number[] } {
  const fixedAt = new Map<string, number>()
  const verified: number[] = []
  for (const move of [...moves].sort((a, b) => a.at - b.at)) {
    if (move.to === 'fixed') fixedAt.set(move.capsuleId, move.at)
    else if (move.to === 'reopened') fixedAt.delete(move.capsuleId)
    else if (move.to === 'verified' && fixedAt.has(move.capsuleId)) {
      verified.push(move.at - (fixedAt.get(move.capsuleId) as number))
    }
  }
  const openToFixed = [...fixedAt].flatMap(([id, at]) => {
    const from = created.get(id)
    return from === undefined ? [] : [Math.max(0, at - from)]
  })
  return { openToFixed, fixedToVerified: verified }
}

export async function readMetrics(
  sql: Sql,
  { days, project, now = Date.now() }: { days: number; project?: string; now?: number },
): Promise<Metrics> {
  // Whole UTC days, so the first bar is a day and not the part of one this was opened in.
  const today = Math.floor(now / DAY)
  const since = (today - days + 1) * DAY
  const mine = project ? 'and capsules.project_id = $2' : ''
  const params = project ? [since, project] : [since]
  const inWindow = `capsules.created_at >= $1 ${mine}`

  const [daily, open, moves, requests, errors, deployments] = await Promise.all([
    sql.query(
      `select created_at / ${DAY} as day, severity, count(*) as n from capsules where ${inWindow} group by 1, 2`,
      params,
    ),
    sql.query(
      `select count(*) as n from capsules where status <> all($1::text[]) ${project ? 'and project_id = $2' : ''}`,
      project ? [[...closedStatuses, 'fixed'], project] : [[...closedStatuses, 'fixed']],
    ),
    sql.query(
      `select capsules.id, capsules.created_at, activity.at, activity.data ->> 'to' as "to"
       from activity join capsules on capsules.id = activity.capsule_id
       where activity.kind = 'status' and capsules.id in (
         select capsule_id from activity where kind = 'status' and at >= $1 and capsule_id is not null) ${mine}`,
      params,
    ),
    sql.query(
      `select traffic.method, traffic.path, traffic.status, count(distinct capsule_id) as n
       from traffic join capsules on capsules.id = traffic.capsule_id
       where traffic.kind = 'request' and traffic.failed and traffic.method is not null and ${inWindow}
       group by 1, 2, 3 order by n desc, 2, 1, 3 limit 10`,
      params,
    ),
    sql.query(
      `select traffic.path as text, count(distinct capsule_id) as n
       from traffic join capsules on capsules.id = traffic.capsule_id
       where traffic.kind = 'console' and traffic.failed and ${inWindow}
       group by 1 order by n desc, 1 limit 10`,
      params,
    ),
    sql.query(`select deployment, count(*) as n from capsules where ${inWindow} group by 1`, params),
  ])

  const perDay = Array.from({ length: days }, (_, index) => {
    const day = today - days + 1 + index
    const bySeverity = Object.fromEntries(severities.map(severity => [severity, 0])) as Record<Severity, number>
    for (const row of daily) {
      if (Number(row.day) === day && String(row.severity) in bySeverity) {
        bySeverity[row.severity as Severity] += Number(row.n)
      }
    }
    return {
      day: new Date(day * DAY).toISOString().slice(0, 10),
      total: Object.values(bySeverity).reduce((a, b) => a + b, 0),
      bySeverity,
    }
  })

  const times = timeToFix(
    new Map(moves.map(row => [String(row.id), Number(row.created_at)])),
    moves.map(row => ({ capsuleId: String(row.id), at: Number(row.at), to: String(row.to) })),
  )

  const byDeployment = [...environments, null].flatMap(deployment => {
    const row = deployments.find(entry => entry.deployment === deployment)
    return row ? [{ deployment, sessions: Number(row.n) }] : []
  })
  const placed = byDeployment.filter(entry => entry.deployment !== null).reduce((sum, entry) => sum + entry.sessions, 0)
  const escaped = byDeployment.find(entry => entry.deployment === 'production')?.sessions ?? 0

  return {
    days,
    perDay,
    total: perDay.reduce((sum, entry) => sum + entry.total, 0),
    open: Number(open[0]?.n ?? 0),
    openToFixed: span(times.openToFixed),
    fixedToVerified: span(times.fixedToVerified),
    topRequests: requests.map(row => ({
      method: String(row.method),
      path: String(row.path),
      status: Number(row.status),
      sessions: Number(row.n),
    })),
    topErrors: errors.map(row => ({ text: String(row.text), sessions: Number(row.n) })),
    byDeployment,
    escapeRate: placed ? escaped / placed : null,
  }
}
