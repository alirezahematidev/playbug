import { randomBytes } from 'node:crypto'
import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import {
  type AnswerChange,
  type Capsule,
  type CapsuleDetail,
  type CapsuleSummary,
  type Deployment,
  defaultSettings,
  failureSignature,
  normaliseError,
  normalisePath,
  type Settings,
  type Status,
  type WalkSeen,
  settingsSchema,
} from '@playbug/core'
import type { BlobStore } from './blobs.js'
import type { Param, Row, Sql } from './sql.js'

const zip = promisify(gzip)
const unzip = promisify(gunzip)

/** Correlated, but `capsules_signature` makes it an index probe per row. */
const SUMMARY = `capsules.*,
  (select count(*) from capsules peer
   where peer.signature = capsules.signature and peer.project_id is not distinct from capsules.project_id) as cluster,
  (select jsonb_build_object('attempts', attempts, 'error', error) from jira_outbox
   where capsule_id = capsules.id) as pending_ticket`

/** Where every session's payload sits, and the only prefix the sweep may delete under. */
const PREFIX = 'capsules/'

/**
 * How old an unreferenced blob has to be before it is an orphan. An upload writes
 * its blob first and its row second, so a young one is probably just mid-upload.
 */
const ORPHAN_AFTER_MS = 6 * 3_600_000

export interface CapsuleFilters {
  project?: string
  deployment?: Deployment[]
  status?: Status[]
  severity?: string[]
  /** A user's id, or a name for sessions from somebody Playbug does not know. */
  reporter?: string
  /** A user's id, or `unassigned`. */
  assignee?: string
  /** Words in the report, or on one recorded line: `/api/checkout 500`. */
  search?: string
  build?: string
  hasJira?: boolean
  /** False leaves out sessions somebody said are the same bug as another. */
  merged?: boolean
  /** Every session that failed the same way. */
  signature?: string
  /** Every session where this went wrong, whatever else did. A signature only names what failed first. */
  failed?: { path: string; status: number } | { error: string }
  route?: string
  /** Left out of the answer: the session somebody is already looking at. */
  not?: string
  limit?: number
  offset?: number
}

/** Where an upload belongs, decided by the server from its address and who sent it. */
export interface Placed {
  projectId: string | null
  deployment: Deployment | null
  reporterId: string | null
}

/** An upload under an id that is already somebody else's session. */
export class TakenError extends Error {
  constructor(id: string) {
    super(`Session ${id} already exists and belongs to somebody else`)
    this.name = 'TakenError'
  }
}

/** Enough to search and count by. The recording itself has the rest. */
const TRAFFIC_ROWS = 3000
const TRAFFIC_TEXT = 1000

/** A session linked to a Jira issue, with where it was recorded. */
export interface LinkedSession {
  id: string
  title: string
  status: string
  createdAt: number
  /** The app build it was recorded against, when the app told us one. */
  build: string | null
  /** The origin it was recorded on — the deployment, for the escape rate. */
  url: string
}

export interface Comment {
  id: number
  capsuleId: string
  userId: string | null
  author: string
  body: string
  createdAt: number
}

/** Everything too heavy for a list view. Named one by one: see `insert`. */
type Payload = Pick<
  Capsule,
  'exchanges' | 'logs' | 'actions' | 'domEvents' | 'shots' | 'untracked' | 'frames' | 'observed'
>

/**
 * Text Postgres will take. It refuses a NUL anywhere, and half a surrogate pair in
 * JSON, and both arrive in real sessions: binary in a console line, an emoji cut by
 * a length cap. Refusing the upload over one character would lose the session.
 */
const clean = (text: string): string => text.replaceAll('\0', '').toWellFormed()
const json = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) => (typeof inner === 'string' ? clean(inner) : inner))

/** A search term as a literal: `%` and `_` are LIKE's wildcards, and QA types both. */
const escapeLike = (term: string): string => term.replace(/[\\%_]/g, '\\$&')

/** Numbered placeholders, collected as the statement is built. */
class Params {
  readonly values: Param[] = []
  add(value: Param): string {
    this.values.push(value)
    return `$${this.values.length}`
  }
}

/** What opening a replay link does: hands over the page, walks to the bug, or breaks every answer in turn. */
export type ReplayMode = 'open' | 'walk' | 'storm'

export interface ReplayRuns {
  id: string
  mode: Exclude<ReplayMode, 'open'>
  by: string
  createdAt: number
  /** How many answers were changed for it. */
  edited: number
  results: { run: number; at: number; origin: string; seen: WalkSeen }[]
}

/**
 * Sessions, their discussion and the settings. Rows are in Postgres, the heavy half
 * of each session is in object storage, and only this class knows about both.
 */
export class Store {
  constructor(
    private sql: Sql,
    private blobs: BlobStore,
  ) {}

  close(): Promise<void> {
    return this.sql.close()
  }

  /** Whether both halves answer, for a readiness probe. Throws with the one that does not. */
  async ready(): Promise<void> {
    await this.sql.query('select 1')
    await this.blobs.get(`${PREFIX}readiness-probe`)
  }

  // ── capsules ──────────────────────────────────────────────────────────────

  /**
   * Stores a session. Sending the same one again is an ordinary retry, so it replaces
   * the recording and leaves everything people have done to it since: a panel that
   * never heard the first answer must not reopen a bug that was triaged meanwhile.
   */
  async insert(
    capsule: Capsule,
    placed: Placed = { projectId: null, deployment: null, reporterId: null },
  ): Promise<{ created: boolean }> {
    // Every heavy array, named one by one on purpose. A field added to the capsule
    // schema and not added here uploads, validates, stores and comes back empty.
    const payload: Payload = {
      exchanges: capsule.exchanges,
      logs: capsule.logs,
      actions: capsule.actions,
      domEvents: capsule.domEvents,
      shots: capsule.shots,
      untracked: capsule.untracked,
      frames: capsule.frames,
      observed: capsule.observed,
    }
    const body = await zip(JSON.stringify(payload))
    // The blob before the row, so a session that is listed can always be opened. A
    // new key each time: a second upload of the same id must not overwrite the copy
    // the row still points at until the row has moved.
    const key = `${PREFIX}${capsule.id}-${randomBytes(6).toString('hex')}.json.gz`
    await this.blobs.put(key, body)

    const params = new Params()
    const columns: [name: string, value: string][] = [
      ['id', params.add(capsule.id)],
      ['project_id', params.add(placed.projectId)],
      ['deployment', params.add(placed.deployment)],
      ['reporter_id', params.add(placed.reporterId)],
      ['created_at', params.add(Math.round(capsule.createdAt))],
      ['received_at', params.add(Date.now())],
      ['title', params.add(clean(capsule.title))],
      ['note', params.add(clean(capsule.note))],
      ['reporter', params.add(clean(capsule.reporter))],
      ['severity', params.add(capsule.severity)],
      ['status', params.add(capsule.status)],
      ['tags', `${params.add(json(capsule.tags))}::text::jsonb`],
      ['route', params.add(clean(capsule.environment.route))],
      ['build', params.add(capsule.environment.build === undefined ? null : clean(capsule.environment.build))],
      ['error_count', params.add(Math.round(capsule.errorCount))],
      ['failed_requests', params.add(capsule.exchanges.filter(e => e.failed || e.status >= 400).length)],
      ['duration_ms', params.add(Math.round(capsule.durationMs))],
      ['redacted', `${params.add(json(capsule.redacted))}::text::jsonb`],
      ['environment', `${params.add(json(capsule.environment))}::text::jsonb`],
      [
        'counts',
        `${params.add(
          json({
            exchanges: capsule.exchanges.length,
            logs: capsule.logs.length,
            actions: capsule.actions.length,
            domEvents: capsule.domEvents.length,
            shots: capsule.shots.length,
          }),
        )}::text::jsonb`,
      ],
      ['report', `${params.add(json(reportOf(capsule)))}::text::jsonb`],
      ['jira', `${params.add(capsule.jira ? json(capsule.jira) : null)}::text::jsonb`],
      ['signature', params.add(failureSignature(capsule))],
      ['blob_key', params.add(key)],
      ['blob_bytes', params.add(body.byteLength)],
    ]

    let before: Row | undefined
    try {
      before = await this.sql.transaction(async tx => {
        const [existing] = await tx.query(
          'select blob_key, project_id, reporter_id from capsules where id = $1 for update',
          [capsule.id],
        )
        // Ids are minted by whoever records, so one can be sent that is taken.
        if (
          existing &&
          ((existing.project_id ?? null) !== placed.projectId || (existing.reporter_id ?? null) !== placed.reporterId)
        ) {
          throw new TakenError(capsule.id)
        }
        await tx.query(
          `insert into capsules (${columns.map(([name]) => name).join(', ')})
           values (${columns.map(([, value]) => value).join(', ')})
           on conflict (id) do update set ${columns
             .filter(([name]) => !TRIAGE.has(name))
             .map(([name]) => `${name} = excluded.${name}`)
             .join(', ')}`,
          params.values,
        )
        await tx.query('delete from traffic where capsule_id = $1', [capsule.id])
        await tx.query(
          `insert into traffic (capsule_id, kind, method, path, status, failed, text)
           select $1, kind, method, path, status, failed, text
           from jsonb_to_recordset($2::text::jsonb)
             as line (kind text, method text, path text, status integer, failed boolean, text text)`,
          [capsule.id, json(trafficOf(capsule))],
        )
        return existing
      })
    } catch (error) {
      await this.dropBlob(key)
      throw error
    }
    if (before) await this.dropBlob(String(before.blob_key))
    return { created: !before }
  }

  /** Never throws: the row is already right, and the sweep takes whatever is left behind. */
  private async dropBlob(key: string): Promise<void> {
    await this.blobs
      .remove(key)
      .catch((error: unknown) => console.warn(`[playbug] ${key} was not deleted; the sweep will retry it:`, error))
  }

  /** The row alone. What to ask when nothing needs the recording itself. */
  async summary(id: string): Promise<CapsuleSummary | null> {
    const [row] = await this.sql.query(`select ${SUMMARY} from capsules where id = $1`, [id])
    return row ? toSummary(row) : null
  }

  /** What somebody has to do to check a fix. Without the recording, which is megabytes. */
  async written(id: string): Promise<Pick<Report, 'steps' | 'expected' | 'actual'> | null> {
    const [row] = await this.sql.query('select report from capsules where id = $1', [id])
    if (!row) return null
    const { steps = '', expected = '', actual = '' } = row.report as Partial<Report>
    return { steps, expected, actual }
  }

  async get(id: string): Promise<CapsuleDetail | null> {
    const [row] = await this.sql.query(`select ${SUMMARY} from capsules where id = $1`, [id])
    if (!row) return null
    const body = await this.blobs.get(String(row.blob_key))
    // Said, never rendered: a session with its recording missing would otherwise
    // open as one in which nothing happened.
    if (!body) throw new Error(`The recording for session ${id} is missing from object storage`)
    const payload = JSON.parse((await unzip(body)).toString('utf8')) as Partial<Payload>
    const report = row.report as Partial<Report>
    return {
      ...toSummary(row),
      steps: report.steps ?? '',
      expected: report.expected ?? '',
      actual: report.actual ?? '',
      culprit: report.culprit ?? null,
      pointed: report.pointed ?? [],
      exchanges: payload.exchanges ?? [],
      logs: payload.logs ?? [],
      actions: payload.actions ?? [],
      domEvents: payload.domEvents ?? [],
      // Payloads written before a field existed have no key for it at all.
      shots: payload.shots ?? [],
      untracked: payload.untracked ?? [],
      frames: payload.frames ?? [],
      observed: payload.observed ?? [],
    }
  }

  async list(filters: CapsuleFilters = {}): Promise<{ capsules: CapsuleSummary[]; total: number }> {
    const where: string[] = []
    const params = new Params()

    if (filters.project) where.push(`project_id = ${params.add(filters.project)}`)
    if (filters.deployment?.length) where.push(`deployment = any(${params.add(filters.deployment)}::text[])`)
    if (filters.status?.length) where.push(`status = any(${params.add(filters.status)}::text[])`)
    if (filters.severity?.length) where.push(`severity = any(${params.add(filters.severity)}::text[])`)
    if (filters.reporter) {
      const reporter = params.add(filters.reporter)
      where.push(`(reporter_id = ${reporter} or (reporter_id is null and reporter = ${reporter}))`)
    }
    if (filters.build) where.push(`build = ${params.add(filters.build)}`)
    if (filters.route) where.push(`route = ${params.add(filters.route)}`)
    if (filters.not) where.push(`id <> ${params.add(filters.not)}`)
    if (filters.assignee === 'unassigned') where.push('assignee_id is null')
    else if (filters.assignee) where.push(`assignee_id = ${params.add(filters.assignee)}`)
    if (filters.hasJira !== undefined) where.push(filters.hasJira ? 'jira is not null' : 'jira is null')
    if (filters.merged !== undefined) where.push(filters.merged ? 'duplicate_of is not null' : 'duplicate_of is null')
    if (filters.signature) where.push(`signature = ${params.add(filters.signature)}`)
    if (filters.failed) {
      const line =
        'error' in filters.failed
          ? `kind = 'console' and path = ${params.add(clean(filters.failed.error))}`
          : `kind = 'request' and path = ${params.add(clean(filters.failed.path))} and status = ${params.add(filters.failed.status)}`
      where.push(`id in (select capsule_id from traffic where failed and ${line})`)
    }
    const search = clean(filters.search ?? '').trim()
    if (search) {
      const like = (term: string) => `${params.add(`%${escapeLike(term)}%`)} escape '\\'`
      const whole = like(search)
      const fields = ['title', 'note', 'route', 'reporter', `(jira ->> 'key')`, 'id']
      // Every word on the same recorded line, so `/api/checkout 500` is that call
      // failing and not a session where one thing was called and another failed.
      const line = search
        .split(/\s+/)
        .slice(0, 6)
        .map(word => `text ilike ${like(word)}`)
      where.push(
        `(${fields.map(field => `${field} ilike ${whole}`).join(' or ')}
          or id in (select capsule_id from traffic where ${line.join(' and ')}))`,
      )
    }

    const clause = where.length ? `where ${where.join(' and ')}` : ''
    const [count] = await this.sql.query(`select count(*) as n from capsules ${clause}`, [...params.values])
    const page = `limit ${params.add(filters.limit ?? 50)} offset ${params.add(filters.offset ?? 0)}`
    const rows = await this.sql.query(
      `select ${SUMMARY} from capsules ${clause} order by created_at desc, id ${page}`,
      params.values,
    )
    return { capsules: rows.map(toSummary), total: Number(count?.n ?? 0) }
  }

  async update(
    id: string,
    patch: Partial<
      Pick<
        Capsule,
        'status' | 'severity' | 'title' | 'note' | 'tags' | 'jira' | 'steps' | 'expected' | 'actual' | 'area'
      >
    > & { assigneeId?: string | null; duplicateOf?: string | null },
  ): Promise<void> {
    const params = new Params()
    const sets: string[] = []
    if (patch.status) sets.push(`status = ${params.add(patch.status)}`)
    if (patch.severity) sets.push(`severity = ${params.add(patch.severity)}`)
    if (patch.title) sets.push(`title = ${params.add(clean(patch.title))}`)
    if (patch.note !== undefined) sets.push(`note = ${params.add(clean(patch.note))}`)
    if (patch.tags) sets.push(`tags = ${params.add(json(patch.tags))}::text::jsonb`)
    if (patch.jira !== undefined) sets.push(`jira = ${params.add(patch.jira ? json(patch.jira) : null)}::text::jsonb`)
    if (patch.assigneeId !== undefined) sets.push(`assignee_id = ${params.add(patch.assigneeId)}`)
    if (patch.duplicateOf !== undefined) sets.push(`duplicate_of = ${params.add(patch.duplicateOf)}`)
    const report = Object.fromEntries(
      (['steps', 'expected', 'actual', 'area'] as const).flatMap(key =>
        patch[key] === undefined ? [] : [[key, patch[key]]],
      ),
    )
    if (Object.keys(report).length) sets.push(`report = report || ${params.add(json(report))}::text::jsonb`)
    if (!sets.length) return
    await this.sql.query(`update capsules set ${sets.join(', ')} where id = ${params.add(id)}`, params.values)
  }

  /** Deletes a session. Answers whether it was there. */
  async remove(id: string): Promise<boolean> {
    const [row] = await this.sql.query('delete from capsules where id = $1 returning blob_key', [id])
    if (!row) return false
    await this.dropBlob(String(row.blob_key))
    return true
  }

  async ids(): Promise<string[]> {
    return (await this.sql.query('select id from capsules order by created_at, id')).map(row => String(row.id))
  }

  /** Which of these sessions are here. Existence only, so it never reads a recording. */
  async have(ids: string[]): Promise<Set<string>> {
    const rows = await this.sql.query('select id from capsules where id = any($1::text[])', [ids])
    return new Set(rows.map(row => String(row.id)))
  }

  /**
   * Ages sessions out: the row first, then the recording, so nothing listed is ever
   * missing its half. Counted from when this server received a session, not from when it
   * was recorded: otherwise everything `playbug import` brings over is deleted at next boot.
   */
  async purge(retentionDays: number): Promise<number> {
    if (!retentionDays) return 0
    const cutoff = Date.now() - retentionDays * 86_400_000
    const rows = await this.sql.query('delete from capsules where received_at < $1 returning blob_key', [cutoff])
    for (const row of rows) await this.dropBlob(String(row.blob_key))
    return rows.length
  }

  /** Deletes recordings no row points at: an upload that died between its two writes, or a delete that failed. */
  async sweepOrphans(now = Date.now()): Promise<number> {
    const old = (await this.blobs.list(PREFIX)).filter(blob => blob.modified < now - ORPHAN_AFTER_MS)
    if (!old.length) return 0
    const rows = await this.sql.query('select blob_key from capsules where blob_key = any($1::text[])', [
      old.map(blob => blob.key),
    ])
    const used = new Set(rows.map(row => String(row.blob_key)))
    const orphans = old.filter(blob => !used.has(blob.key))
    for (const blob of orphans) await this.dropBlob(blob.key)
    return orphans.length
  }

  async stats(project?: string): Promise<{
    total: number
    open: number
    byStatus: Record<string, number>
    /** Names of people Playbug does not know. */
    reporters: string[]
    unplaced: number
  }> {
    const where = project ? 'where project_id = $1' : ''
    const params = project ? [project] : []
    const [statuses, reporters, unplaced] = await Promise.all([
      this.sql.query(`select status, count(*) as n from capsules ${where} group by status`, params),
      this.sql.query(
        `select distinct reporter from capsules where reporter <> '' and reporter_id is null order by reporter limit 100`,
      ),
      this.sql.query('select count(*) as n from capsules where project_id is null'),
    ])
    const byStatus = Object.fromEntries(statuses.map(row => [String(row.status), Number(row.n)]))
    return {
      total: Object.values(byStatus).reduce((a, b) => a + b, 0),
      open: (byStatus.open ?? 0) + (byStatus.reopened ?? 0),
      byStatus,
      reporters: reporters.map(row => String(row.reporter)),
      unplaced: Number(unplaced[0]?.n ?? 0),
    }
  }

  /** Gives sessions imported from before projects existed somewhere to live. */
  async adopt(projectId: string, place: (url: string) => Promise<Deployment | null>): Promise<number> {
    const rows = await this.sql.query(`select id, environment ->> 'url' as url from capsules where project_id is null`)
    let adopted = 0
    for (const row of rows) {
      const deployment = await place(String(row.url))
      if (!deployment) continue
      await this.sql.query('update capsules set project_id = $2, deployment = $3 where id = $1', [
        String(row.id),
        projectId,
        deployment,
      ])
      adopted++
    }
    return adopted
  }

  /** Sessions grouped by the Jira issue they are linked to, with where each was recorded. */
  async sessionsByJiraKey(): Promise<Map<string, LinkedSession[]>> {
    const rows = await this.sql.query(
      `select id, title, status, created_at, build, environment ->> 'url' as url, jira ->> 'key' as key
       from capsules where coalesce(jira ->> 'key', '') <> '' order by created_at desc, id`,
    )
    const out = new Map<string, LinkedSession[]>()
    for (const row of rows) {
      const key = String(row.key)
      const sessions = out.get(key) ?? []
      sessions.push({
        id: String(row.id),
        title: String(row.title),
        status: String(row.status),
        createdAt: Number(row.created_at),
        build: row.build === null ? null : String(row.build),
        url: String(row.url ?? ''),
      })
      out.set(key, sessions)
    }
    return out
  }

  // ── comments ──────────────────────────────────────────────────────────────

  async addComment(
    capsuleId: string,
    author: { id: string | null; name: string },
    body: string,
    at = Date.now(),
  ): Promise<Comment> {
    const [row] = await this.sql.query(
      'insert into comments (capsule_id, user_id, author, body, created_at) values ($1, $2, $3, $4, $5) returning *',
      [capsuleId, author.id, clean(author.name), clean(body), at],
    )
    return toComment(row as Row)
  }

  async comments(capsuleId: string): Promise<Comment[]> {
    const rows = await this.sql.query('select * from comments where capsule_id = $1 order by created_at, id', [
      capsuleId,
    ])
    return rows.map(toComment)
  }

  async duplicatesOf(id: string): Promise<string[]> {
    return (await this.sql.query('select id from capsules where duplicate_of = $1', [id])).map(row => String(row.id))
  }

  // ── replay links ──────────────────────────────────────────────────────────

  async addReplayLink(link: {
    id: string
    capsuleId: string
    createdBy: string
    expiresAt: number
    changes?: AnswerChange[]
    mode?: ReplayMode
  }): Promise<void> {
    await this.sql.query(
      `insert into replay_links (id, capsule_id, created_by, created_at, expires_at, changes, mode)
       values ($1, $2, $3, $4, $5, $6::text::jsonb, $7)`,
      [
        link.id,
        link.capsuleId,
        link.createdBy,
        Date.now(),
        Math.floor(link.expiresAt),
        json(link.changes ?? []),
        link.mode ?? 'open',
      ],
    )
  }

  /** The ones that still open. The token is not here: it was shown once, to whoever made it. */
  async replayLinks(
    capsuleId: string,
  ): Promise<
    { id: string; createdBy: string; createdAt: number; expiresAt: number; edited: number; mode: ReplayMode }[]
  > {
    const rows = await this.sql.query(
      `select replay_links.*, users.name from replay_links left join users on users.id = replay_links.created_by
       where capsule_id = $1 and revoked_at is null and expires_at > $2 order by replay_links.created_at desc`,
      [capsuleId, Date.now()],
    )
    return rows.map(row => ({
      id: String(row.id),
      createdBy: String(row.name ?? ''),
      createdAt: Number(row.created_at),
      expiresAt: Number(row.expires_at),
      edited: Array.isArray(row.changes) ? row.changes.length : 0,
      mode: row.mode as ReplayMode,
    }))
  }

  /** What a link that still works serves differently, and how. Null when it was revoked or never existed. */
  async replayLink(id: string, capsuleId: string): Promise<{ changes: AnswerChange[]; mode: ReplayMode } | null> {
    const rows = await this.sql.query(
      'select changes, mode from replay_links where id = $1 and capsule_id = $2 and revoked_at is null',
      [id, capsuleId],
    )
    return rows[0] ? { changes: rows[0].changes as AnswerChange[], mode: rows[0].mode as ReplayMode } : null
  }

  /** What a page saw while it walked. The last word on each run is the one that counts. */
  async saveReplayResult(linkId: string, run: number, origin: string, seen: WalkSeen): Promise<void> {
    await this.sql.query(
      `insert into replay_results (link_id, run, at, origin, seen) values ($1, $2, $3, $4, $5::text::jsonb)
       on conflict (link_id, run) do update set at = excluded.at, origin = excluded.origin, seen = excluded.seen`,
      [linkId, run, Date.now(), clean(origin), json(seen)],
    )
  }

  /** The walks and storms of a session, newest first, with what came back from each so far. */
  async replayRuns(capsuleId: string): Promise<ReplayRuns[]> {
    const rows = await this.sql.query(
      `select l.id, l.mode, l.created_at, l.changes, l.revoked_at, u.name, r.run, r.at, r.origin, r.seen
       from replay_links l
       left join users u on u.id = l.created_by
       left join replay_results r on r.link_id = l.id
       where l.capsule_id = $1 and l.mode <> 'open'
         and l.id in (select id from replay_links where capsule_id = $1 and mode <> 'open' order by created_at desc limit 20)
       order by l.created_at desc, l.id, r.run`,
      [capsuleId],
    )
    const links = new Map<string, ReplayRuns>()
    for (const row of rows) {
      const link = links.get(String(row.id)) ?? {
        id: String(row.id),
        mode: row.mode as ReplayRuns['mode'],
        by: String(row.name ?? ''),
        createdAt: Number(row.created_at),
        edited: Array.isArray(row.changes) ? row.changes.length : 0,
        results: [],
      }
      links.set(link.id, link)
      if (row.run === null) continue
      link.results.push({
        run: Number(row.run),
        at: Number(row.at),
        origin: String(row.origin),
        seen: row.seen as WalkSeen,
      })
    }
    return [...links.values()]
  }

  async revokeReplayLink(capsuleId: string, id: string): Promise<boolean> {
    const rows = await this.sql.query(
      'update replay_links set revoked_at = $3 where id = $1 and capsule_id = $2 and revoked_at is null returning id',
      [id, capsuleId, Date.now()],
    )
    return rows.length > 0
  }

  // ── settings ──────────────────────────────────────────────────────────────

  async setting(key: string): Promise<unknown> {
    return (await this.sql.query('select value from settings where key = $1', [key]))[0]?.value
  }

  async saveSetting(key: string, value: unknown): Promise<void> {
    await this.sql.query(
      `insert into settings (key, value) values ($1, $2::text::jsonb)
       on conflict (key) do update set value = excluded.value`,
      [key, json(value)],
    )
  }

  /**
   * The stored settings, or the defaults when there are none or they no longer
   * parse. The second is logged: "Jira went unconfigured by itself" is otherwise a
   * mystery. A database that cannot be reached throws, and must not read as defaults.
   */
  async settings(): Promise<Settings> {
    const stored = await this.setting('settings')
    if (stored === undefined) return defaultSettings
    const parsed = settingsSchema.safeParse(stored)
    if (parsed.success) return parsed.data
    console.error(
      '[playbug] the stored settings do not match the schema, so the defaults are in use:',
      parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; '),
    )
    return defaultSettings
  }

  async saveSettings(settings: Settings): Promise<Settings> {
    await this.saveSetting('settings', settings)
    return settings
  }
}

const text = (value: unknown): string | null => (value === null || value === undefined ? null : String(value))

/** Columns people change after the upload, which a second upload must leave alone. */
const TRIAGE = new Set(['id', 'received_at', 'title', 'note', 'severity', 'status', 'tags', 'jira', 'report'])

type Report = Pick<Capsule, 'steps' | 'expected' | 'actual' | 'area' | 'culprit' | 'pointed'>

const reportOf = ({ steps, expected, actual, area, culprit, pointed }: Capsule): Report => ({
  steps,
  expected,
  actual,
  area,
  culprit,
  pointed,
})

/** One line per request and console message. `path` is what groups two occurrences of one failure. */
function trafficOf(capsule: Capsule) {
  const requests = capsule.exchanges.map(exchange => {
    const failed = Boolean(exchange.failed) || exchange.status >= 400
    const answer = failed ? (exchange.resBody ?? '') : ''
    return {
      kind: 'request',
      method: exchange.method.toUpperCase(),
      path: normalisePath(exchange.url),
      status: Math.round(exchange.status),
      failed,
      text: `${exchange.method.toUpperCase()} ${exchange.url} ${exchange.failed ? 'failed' : exchange.status} ${answer}`,
    }
  })
  // Seen and not recorded, which is all there is when somebody reports without recording.
  // Nothing says which method these were, so nothing here pretends to know.
  const seen = capsule.observed
    .filter(call => (call.status ?? 0) >= 400)
    .map(call => ({
      kind: 'request',
      method: null,
      path: normalisePath(call.url),
      status: Math.round(call.status ?? 0),
      failed: true,
      text: `${call.url} ${call.status}`,
    }))
  const lines = capsule.logs.map(entry => ({
    kind: 'console',
    method: null,
    path: normaliseError(entry.text),
    status: null,
    failed: entry.level === 'error',
    text: `${entry.level} ${entry.text}`,
  }))
  // What broke first, so a long session loses its quiet lines and not its failures.
  return [...requests, ...seen, ...lines]
    .sort((a, b) => Number(b.failed) - Number(a.failed))
    .slice(0, TRAFFIC_ROWS)
    .map(line => ({ ...line, text: line.text.slice(0, TRAFFIC_TEXT) }))
}

function toComment(row: Row): Comment {
  return {
    id: Number(row.id),
    capsuleId: String(row.capsule_id),
    userId: row.user_id === null ? null : String(row.user_id),
    author: String(row.author),
    body: String(row.body),
    createdAt: Number(row.created_at),
  }
}

function toSummary(row: Row): CapsuleSummary {
  return {
    id: String(row.id),
    createdAt: Number(row.created_at),
    receivedAt: Number(row.received_at),
    projectId: text(row.project_id),
    deployment: row.deployment as Deployment | null,
    reporterId: text(row.reporter_id),
    assigneeId: text(row.assignee_id),
    area: (row.report as Partial<Report>).area ?? '',
    duplicateOf: text(row.duplicate_of),
    pendingTicket: (row.pending_ticket as CapsuleSummary['pendingTicket']) ?? null,
    title: String(row.title),
    note: String(row.note),
    reporter: String(row.reporter),
    severity: row.severity as CapsuleSummary['severity'],
    status: row.status as Status,
    tags: row.tags as string[],
    environment: row.environment as CapsuleSummary['environment'],
    redacted: row.redacted as string[],
    errorCount: Number(row.error_count),
    failedRequests: Number(row.failed_requests),
    durationMs: Number(row.duration_ms),
    jira: (row.jira as CapsuleSummary['jira']) ?? null,
    signature: row.signature === null ? null : String(row.signature),
    // Floored at one: an unsigned session matches no peers, itself included.
    cluster: Math.max(1, Number(row.cluster ?? 1)),
    counts: {
      exchanges: 0,
      logs: 0,
      actions: 0,
      domEvents: 0,
      shots: 0,
      ...(row.counts as Partial<CapsuleSummary['counts']>),
    },
  }
}
