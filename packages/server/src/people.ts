import { type Prefs, prefsSchema } from '@playbug/core'
import { newId } from './crypto.js'
import { once } from './once.js'
import type { Row, Sql } from './sql.js'

/**
 * Somebody a session, a comment or a view belongs to. Nobody signs in: the owner is whoever is
 * at this machine, and everybody else is the name they gave. A name is a label, never a proof.
 */
export interface User {
  id: string
  /** What follows an @ in a comment. Made from the name. */
  username: string
  name: string
  owner: boolean
  jiraUsername: string | null
  prefs: Prefs
  createdAt: number
}

/** Refused for a reason the person can act on. Routes answer 400 with the message. */
export class PersonError extends Error {}

const toUser = (row: Row): User => ({
  id: String(row.id),
  username: String(row.username),
  name: String(row.name),
  owner: Boolean(row.owner),
  jiraUsername: row.jira_username === null ? null : String(row.jira_username),
  // A preference this version does not know is not worth failing every request over.
  prefs: prefsSchema.catch(prefsSchema.parse({})).parse(row.prefs),
  createdAt: Number(row.created_at),
})

/** As it is kept and shown: one line, no runs of spaces, nothing invisible at the ends. */
export const cleanName = (value: string): string =>
  value
    .normalize('NFC')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)

const fold = (name: string): string => cleanName(name).toLowerCase()

/** Letters of any alphabet, because a name in Persian has to be possible to mention too. */
const slug = (name: string): string =>
  fold(name)
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '.')
    .replace(/^\.+|\.+$/g, '') || 'somebody'

/** The names after an @ in a comment. An address in the middle of a sentence is not one. */
export const mentionsIn = (text: string): string[] =>
  [...text.matchAll(/(?<![\p{L}\p{N}_.@-])@([\p{L}\p{N}](?:[\p{L}\p{M}\p{N}._-]*[\p{L}\p{M}\p{N}])?)/gu)].map(
    found => found[1] as string,
  )

export class People {
  private joining = new Map<string, Promise<User>>()

  constructor(private sql: Sql) {}

  async list(): Promise<User[]> {
    return (await this.sql.query('select * from users order by lower(name), id')).map(toUser)
  }

  async get(id: string): Promise<User | null> {
    const [row] = await this.sql.query('select * from users where id = $1', [id])
    return row ? toUser(row) : null
  }

  /** Whoever runs this Playbug, made with `name` the first time it starts. */
  async owner(name = 'Owner'): Promise<User> {
    const [row] = await this.sql.query('select * from users where owner')
    return row ? toUser(row) : once(this.joining, '', async () => this.add(name, true))
  }

  /** Compared here rather than in SQL, whose lower() depends on the database's language. */
  async find(given: string): Promise<User | null> {
    const wanted = fold(given)
    return (wanted && (await this.list()).find(user => fold(user.name) === wanted)) || null
  }

  /** The person of that name, made if this is the first we hear of them. Null for no name at all. */
  async named(given: string): Promise<User | null> {
    if (!cleanName(given)) return null
    const make = async () => (await this.find(given)) ?? this.add(given)
    // Two requests of one page arrive together, and must not make two of the same person.
    return (await this.find(given)) ?? once(this.joining, fold(given), make)
  }

  async byUsernames(usernames: string[]): Promise<User[]> {
    if (!usernames.length) return []
    const wanted = new Set(usernames.map(name => name.normalize('NFC').toLowerCase()))
    return (await this.list()).filter(user => wanted.has(user.username.toLowerCase()))
  }

  async byJiraUsername(name: string): Promise<User | null> {
    const [row] = await this.sql.query(
      'select * from users where lower(jira_username) = lower($1) order by created_at limit 1',
      [name],
    )
    return row ? toUser(row) : null
  }

  private async add(given: string, owner = false): Promise<User> {
    const name = cleanName(given) || 'Owner'
    const base = slug(name)
    for (let nth = 1; ; nth++) {
      const [row] = await this.sql.query(
        `insert into users (id, username, name, owner, created_at) values ($1, $2, $3, $4, $5)
         on conflict do nothing returning *`,
        [newId(), nth === 1 ? base : `${base}${nth}`, name, owner, Date.now()],
      )
      if (row) return toUser(row)
      // Somebody whose name only reads the same, such as "Sara A" and "Sara-A".
      if (nth > 1000) throw new Error(`No username is free for ${name}`)
    }
  }

  async updateProfile(
    id: string,
    patch: { name?: string; jiraUsername?: string | null; prefs?: Prefs },
  ): Promise<User | null> {
    const name = patch.name === undefined ? null : cleanName(patch.name)
    if (name !== null) {
      if (!name) throw new PersonError('A name needs at least one letter.')
      const taken = (await this.list()).some(user => user.id !== id && fold(user.name) === fold(name))
      if (taken) throw new PersonError(`Somebody here is already called ${name}. Choose another name.`)
    }
    const [row] = await this.sql.query(
      `update users set
         name = coalesce($2, name),
         jira_username = case when $3 then $4 else jira_username end,
         prefs = coalesce($5::text::jsonb, prefs)
       where id = $1 returning *`,
      [
        id,
        name,
        patch.jiraUsername !== undefined,
        patch.jiraUsername || null,
        patch.prefs ? JSON.stringify(patch.prefs) : null,
      ],
    )
    return row ? toUser(row) : null
  }
}
