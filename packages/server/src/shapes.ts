import {
  type ApiChange,
  type Capsule,
  changesIn,
  type JsonType,
  type Known,
  lessonsIn,
  type Surprise,
  surprisesIn,
} from '@playbug/core'
import type { Store } from './db.js'
import type { Row, Sql } from './sql.js'

export interface EndpointSummary {
  endpoint: string
  projectId: string
  sessions: number
  fields: number
  lastAt: number
  changes: number
}

const toKnown = (row: Row): Known => ({
  endpoint: String(row.endpoint),
  path: String(row.path),
  type: String(row.type) as JsonType | 'any',
  sessions: Number(row.sessions),
  first: {
    id: String(row.first_id),
    at: Number(row.first_at),
    build: row.first_build === null ? null : String(row.first_build),
  },
  firstNth: Number(row.first_nth),
  lastNth: Number(row.last_nth),
  lastAt: Number(row.last_at),
})

/** Postgres text cannot hold a null character, and a key in somebody's JSON can. */
const plain = (text: string) => text.replaceAll('\0', '')

/**
 * What every API answers with, as the sessions people recorded show it. Nobody writes it
 * down, and nothing but names and types is kept: see `shape.ts` in core.
 */
export class Shapes {
  constructor(
    private sql: Sql,
    private store: Store,
  ) {}

  /** Learns from a session once. False when it already has, or when no project has the session. */
  async learn(capsule: Capsule): Promise<boolean> {
    const lessons = lessonsIn(capsule).map(({ endpoint, path, type }) => ({
      endpoint: plain(endpoint).slice(0, 500),
      path: plain(path).slice(0, 500),
      type,
    }))
    return this.sql.transaction(async tx => {
      const [row] = await tx.query(
        `update capsules set learned = true where id = $1 and not learned and project_id is not null returning project_id`,
        [capsule.id],
      )
      if (!row) return false
      if (!lessons.length) return true
      // `''` is the answer itself, so its count is how many sessions had the endpoint. The
      // order keeps two sessions that arrive together from each waiting for the other's row.
      await tx.query(
        `with lesson as (
           select distinct endpoint, path, type
           from jsonb_to_recordset($2::text::jsonb) as given (endpoint text, path text, type text)
         ), nth as (
           select endpoint, 1 + coalesce(
             (select sessions from shapes where project_id = $1 and shapes.endpoint = lesson.endpoint and path = '' and type = 'any'),
             0) as nth
           from (select distinct endpoint from lesson) as lesson
         )
         insert into shapes (project_id, endpoint, path, type, sessions, first_id, first_at, first_build, first_nth, last_nth, last_at)
         select $1, endpoint, path, type, 1, $3, $4, $5, nth, nth, $4
         from lesson join nth using (endpoint)
         order by endpoint, path, type
         on conflict (project_id, endpoint, path, type) do update set
           sessions = shapes.sessions + 1, last_nth = excluded.last_nth, last_at = greatest(shapes.last_at, excluded.last_at)`,
        [
          String(row.project_id),
          JSON.stringify(lessons),
          capsule.id,
          Math.round(capsule.createdAt),
          capsule.environment.build === undefined ? null : plain(capsule.environment.build),
        ],
      )
      return true
    })
  }

  /** Sessions from before there was anything to learn with, oldest first. Returns how many it read. */
  async catchUp(limit = 200): Promise<number> {
    const rows = await this.sql.query(
      'select id from capsules where not learned and project_id is not null order by created_at limit $1',
      [limit],
    )
    for (const { id } of rows) {
      try {
        const capsule = await this.store.get(String(id))
        if (capsule) await this.learn(capsule)
      } catch (error) {
        // One recording that cannot be read must not stop the ones behind it, now or next time.
        console.warn(`[playbug] nothing was learned from session ${String(id)}:`, error)
        await this.sql.query('update capsules set learned = true where id = $1', [String(id)])
      }
    }
    return rows.length
  }

  private async known(projectId: string, endpoints: string[]): Promise<Known[]> {
    const rows = await this.sql.query(
      'select * from shapes where project_id = $1 and endpoint = any($2::text[]) order by path, sessions desc, type',
      [projectId, endpoints],
    )
    return rows.map(toKnown)
  }

  /** What this session's answers did that nobody else's did. */
  async surprises(capsule: Capsule & { projectId: string | null }): Promise<Surprise[]> {
    if (!capsule.projectId) return []
    const [row] = await this.sql.query('select learned from capsules where id = $1', [capsule.id])
    const endpoints = [...new Set(lessonsIn(capsule).map(lesson => lesson.endpoint))]
    return surprisesIn(capsule, await this.known(capsule.projectId, endpoints), Boolean(row?.learned))
  }

  async endpoints(
    project?: string,
  ): Promise<{ endpoints: EndpointSummary[]; changes: (ApiChange & { projectId: string })[] }> {
    const rows = await this.sql.query(
      `select * from shapes where $1::text is null or project_id = $1 order by project_id, endpoint, path`,
      [project ?? null],
    )
    const groups = Map.groupBy(rows, row => `${String(row.project_id)} ${String(row.endpoint)}`)
    const all = [...groups.values()].map(group => {
      const known = group.map(toKnown)
      const root = known.find(row => row.path === '' && row.type === 'any')
      const projectId = String(group[0]?.project_id)
      return {
        changes: changesIn(known).map(change => ({ ...change, projectId })),
        endpoint: known[0]?.endpoint ?? '',
        projectId,
        sessions: root?.sessions ?? 0,
        fields: known.filter(row => row.type === 'any' && row.path !== '').length,
        lastAt: root?.lastAt ?? 0,
      }
    })
    return {
      endpoints: all
        .map(({ changes, ...rest }) => ({ ...rest, changes: changes.length }))
        .sort((a, b) => b.sessions - a.sessions || a.endpoint.localeCompare(b.endpoint)),
      changes: all
        .flatMap(entry => entry.changes)
        .sort((a, b) => b.at - a.at)
        .slice(0, 50),
    }
  }

  async endpoint(project: string, endpoint: string): Promise<{ fields: Known[]; changes: ApiChange[] } | null> {
    const fields = await this.known(project, [endpoint])
    return fields.length ? { fields, changes: changesIn(fields) } : null
  }
}
