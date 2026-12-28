import type { Sql } from './sql.js'

/**
 * What this failure did before this session: which build it first showed up in, the last
 * one where the same request worked, and whether somebody already fixed it.
 *
 * Read from sessions people recorded, so it says "last seen working" and never "last
 * working": a build nobody recorded is a build nobody can speak for.
 */
export interface FailureHistory {
  /** Sessions that failed this way, this one included. */
  sessions: number
  first: Sighting
  /** The builds it was seen in, newest first. */
  builds: { build: string | null; sessions: number; at: number; id: string }[]
  /** `GET /api/cart`, when a request is what failed. */
  request: string | null
  /** The newest session before the first failure where that request worked, in another build. */
  worked: Sighting | null
  fixed: Fix | null
}

export interface Sighting {
  id: string
  build: string | null
  at: number
}

export interface Fix {
  id: string
  title: string
  at: number
  by: string
  byId: string | null
  reason: string | null
  /** This session is on the build the fixed one was reported in, so the fix may just not be here yet. */
  sameBuild: boolean
}

interface About {
  id: string
  projectId: string | null
  signature: string | null
  createdAt: number
  environment: { build?: string | null }
}

const BUILDS = 8

/** Null for a session with nothing to compare: no failure, or one nobody else has had or fixed. */
export async function historyOf(sql: Sql, about: About): Promise<FailureHistory | null> {
  if (!about.signature) return null
  const same = 'signature = $1 and project_id is not distinct from $2'
  const params = [about.signature, about.projectId]
  const [groups, [first], fixed] = await Promise.all([
    sql.query(
      `select build, count(*) as n, max(created_at) as at, (array_agg(id order by created_at desc))[1] as id
       from capsules where ${same} group by build order by at desc`,
      params,
    ),
    sql.query(`select id, build, created_at from capsules where ${same} order by created_at, id limit 1`, params),
    fixOf(sql, about),
  ])
  if (!first) return null

  const [, method, path] = /^([A-Z]+) (\S+) → /.exec(about.signature) ?? []
  const [worked] =
    method && path
      ? await sql.query(
          `select id, build, created_at from capsules
           where project_id is not distinct from $1 and created_at < $2
             and build is not null and build <> all($3::text[])
             and exists (select 1 from traffic where capsule_id = capsules.id
               and kind = 'request' and method = $4 and path = $5 and not failed)
             and not exists (select 1 from traffic where capsule_id = capsules.id
               and kind = 'request' and method = $4 and path = $5 and failed)
           order by created_at desc, id limit 1`,
          [
            about.projectId,
            Number(first.created_at),
            groups.flatMap(row => (row.build === null ? [] : [String(row.build)])),
            method,
            path,
          ],
        )
      : []

  const sighting = (row: Record<string, unknown>): Sighting => ({
    id: String(row.id),
    build: row.build === null ? null : String(row.build),
    at: Number(row.created_at),
  })
  const sessions = groups.reduce((sum, row) => sum + Number(row.n), 0)
  if (sessions < 2 && !worked) return null
  return {
    sessions,
    first: sighting(first),
    builds: groups.slice(0, BUILDS).map(row => ({
      build: row.build === null ? null : String(row.build),
      sessions: Number(row.n),
      at: Number(row.at),
      id: String(row.id),
    })),
    request: method && path ? `${method} ${path}` : null,
    worked: worked ? sighting(worked) : null,
    fixed,
  }
}

/**
 * The fix this session says did not hold. Only one that was still standing when this was
 * recorded: a bug reopened since is simply open, and nobody needs telling it came back.
 */
export async function fixOf(sql: Sql, about: About): Promise<Fix | null> {
  if (!about.signature) return null
  const [row] = await sql.query(
    `select * from (
       select distinct on (capsules.id) capsules.id, capsules.title, capsules.build,
         activity.at, activity.actor, activity.user_id,
         activity.data ->> 'to' as "to", activity.data ->> 'reason' as reason
       from capsules join activity on activity.capsule_id = capsules.id and activity.kind = 'status'
       where capsules.signature = $1 and capsules.project_id is not distinct from $2
         and capsules.id <> $3 and activity.at < $4
       order by capsules.id, activity.at desc, activity.id desc
     ) last where "to" in ('fixed', 'verified') order by at desc limit 1`,
    [about.signature, about.projectId, about.id, about.createdAt],
  )
  if (!row) return null
  return {
    id: String(row.id),
    title: String(row.title),
    at: Number(row.at),
    by: String(row.actor),
    byId: row.user_id === null ? null : String(row.user_id),
    reason: row.reason === null ? null : String(row.reason),
    sameBuild: Boolean(about.environment.build) && row.build === about.environment.build,
  }
}

/** In words, for somebody who reads this without the page: an agent, a ticket, a message. */
export function describeHistory(history: FailureHistory): string[] {
  const { sessions, first, worked, request, fixed } = history
  const build = (sighting: { build: string | null }) =>
    sighting.build ? `build ${sighting.build}` : 'an unnamed build'
  const day = (at: number) => new Date(at).toISOString().slice(0, 10)
  return [
    `Seen in ${sessions} session${sessions === 1 ? '' : 's'}, first in ${build(first)} on ${day(first.at)}.`,
    ...(worked
      ? [`${request} was last seen working in ${build(worked)} on ${day(worked.at)} (session ${worked.id}).`]
      : []),
    ...(fixed
      ? [
          `${fixed.by || 'Somebody'} marked it fixed on ${day(fixed.at)} (session ${fixed.id})${fixed.reason ? `: ${fixed.reason}` : ''}. ${fixed.sameBuild ? 'This session is still on the build it was reported in, so the fix may not be deployed here.' : 'It has come back since.'}`,
        ]
      : []),
  ]
}
