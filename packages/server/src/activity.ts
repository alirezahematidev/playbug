import type { Row, Sql } from './sql.js'

/** What the history of a session, or of the workspace, can say. */
export type ActivityKind =
  | 'uploaded'
  | 'status'
  | 'assigned'
  | 'edited'
  | 'commented'
  | 'merged'
  | 'deleted'
  | 'ticket_filed'
  | 'ticket_linked'
  | 'ticket_unlinked'
  | 'replay_link_created'
  | 'replay_link_revoked'
  | 'project_changed'
  | 'site_enabled'
  | 'settings_changed'
  | 'secret_changed'
  | 'test_account_applied'
  | 'test_account_changed'

export interface ActivityEntry {
  id: number
  at: number
  userId: string | null
  actor: string
  kind: ActivityKind
  capsuleId: string | null
  data: Record<string, unknown>
}

export type NotificationKind = 'assigned' | 'status' | 'comment' | 'mention' | 'access' | 'blocker' | 'returned'

export interface Notification {
  id: number
  kind: NotificationKind
  capsuleId: string | null
  text: string
  createdAt: number
  readAt: number | null
}

interface Actor {
  id: string | null
  name: string
}

/** What happened, and who should hear about it. */
export class Activity {
  constructor(private sql: Sql) {}

  async record(
    actor: Actor,
    kind: ActivityKind,
    about: { capsuleId?: string | null; projectId?: string | null; data?: Record<string, unknown> } = {},
  ): Promise<void> {
    await this.sql.query(
      `insert into activity (at, user_id, actor, kind, capsule_id, project_id, data)
       values ($1, $2, $3, $4, $5, $6, $7::text::jsonb)`,
      [
        Date.now(),
        actor.id,
        actor.name,
        kind,
        about.capsuleId ?? null,
        about.projectId ?? null,
        JSON.stringify(about.data ?? {}).replaceAll('\\u0000', ''),
      ],
    )
  }

  async forCapsule(id: string): Promise<ActivityEntry[]> {
    return (await this.sql.query('select * from activity where capsule_id = $1 order by at, id', [id])).map(toEntry)
  }

  async recent(limit = 100): Promise<ActivityEntry[]> {
    return (await this.sql.query('select * from activity order by at desc, id desc limit $1', [limit])).map(toEntry)
  }

  /** One row per person, never the one who did it: nobody needs telling what they just did. */
  async notify(
    userIds: (string | null | undefined)[],
    from: string | null,
    kind: NotificationKind,
    text: string,
    capsuleId: string | null = null,
  ): Promise<void> {
    const people = [...new Set(userIds)].filter((id): id is string => Boolean(id) && id !== from)
    if (!people.length) return
    await this.sql.query(
      `insert into notifications (user_id, kind, capsule_id, text, created_at)
       select id, $2, $3, $4, $5 from users where id = any($1::text[])`,
      [people, kind, capsuleId, text.slice(0, 500), Date.now()],
    )
  }

  async notifications(userId: string, limit = 50): Promise<{ unread: number; items: Notification[] }> {
    const [rows, [count]] = await Promise.all([
      this.sql.query('select * from notifications where user_id = $1 order by created_at desc, id desc limit $2', [
        userId,
        limit,
      ]),
      this.sql.query('select count(*) as n from notifications where user_id = $1 and read_at is null', [userId]),
    ])
    return {
      unread: Number(count?.n ?? 0),
      items: rows.map(row => ({
        id: Number(row.id),
        kind: row.kind as NotificationKind,
        capsuleId: row.capsule_id === null ? null : String(row.capsule_id),
        text: String(row.text),
        createdAt: Number(row.created_at),
        readAt: row.read_at === null ? null : Number(row.read_at),
      })),
    }
  }

  /** All of them, or one. */
  async markRead(userId: string, id?: number): Promise<void> {
    await this.sql.query(
      `update notifications set read_at = $2 where user_id = $1 and read_at is null and ($3::bigint is null or id = $3)`,
      [userId, Date.now(), id ?? null],
    )
  }
}

const toEntry = (row: Row): ActivityEntry => ({
  id: Number(row.id),
  at: Number(row.at),
  userId: row.user_id === null ? null : String(row.user_id),
  actor: String(row.actor),
  kind: row.kind as ActivityKind,
  capsuleId: row.capsule_id === null ? null : String(row.capsule_id),
  data: row.data as Record<string, unknown>,
})
