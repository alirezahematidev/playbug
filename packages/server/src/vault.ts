import { seal, unseal } from './crypto.js'
import type { Sql } from './sql.js'

export type SecretName = 'jira' | 'teams' | 'state'

export interface SecretInfo {
  configured: boolean
  host: string
  updatedAt: number | null
}

/** `workspace`, `project:<id>` or `account:<id>`. */
export type Scope = 'workspace' | `project:${string}` | `account:${string}`

/**
 * Credentials for other systems. They go in and are used here; nothing hands one back
 * to a browser. The host a secret was given for is stored beside it, so a changed
 * address can be refused before anything is sent to it.
 */
export class Vault {
  constructor(
    private sql: Sql,
    private key: string,
  ) {}

  async put(scope: Scope, name: SecretName, value: string, host = ''): Promise<void> {
    await this.sql.query(
      `insert into secrets (scope, name, host, sealed, updated_at) values ($1, $2, $3, $4, $5)
       on conflict (scope, name) do update
         set host = excluded.host, sealed = excluded.sealed, updated_at = excluded.updated_at`,
      [scope, name, host, seal(this.key, `${scope}/${name}`, value), Date.now()],
    )
  }

  async remove(scope: Scope, name: SecretName): Promise<void> {
    await this.sql.query('delete from secrets where scope = $1 and name = $2', [scope, name])
  }

  /** What may be shown: that there is one, and where it goes. */
  async info(scope: Scope, name: SecretName): Promise<SecretInfo> {
    const [row] = await this.sql.query('select host, updated_at from secrets where scope = $1 and name = $2', [
      scope,
      name,
    ])
    return row
      ? { configured: true, host: String(row.host), updatedAt: Number(row.updated_at) }
      : { configured: false, host: '', updatedAt: null }
  }

  /**
   * The value, for a call this server is about to make. `host` must be the one it was
   * saved for when the caller names one; anything else reads as not configured.
   */
  async read(scope: Scope, name: SecretName, host?: string): Promise<string | null> {
    const [row] = await this.sql.query('select host, sealed from secrets where scope = $1 and name = $2', [scope, name])
    if (!row || (host !== undefined && String(row.host) !== host)) return null
    try {
      return unseal(this.key, `${scope}/${name}`, String(row.sealed))
    } catch {
      throw new Error(
        `The saved ${name} secret does not open with the key in this Playbug’s folder (secret.key). Put the old key back, or enter the secret again.`,
      )
    }
  }
}

export const hostOf = (url: string): string => {
  try {
    return new URL(url).host.toLowerCase()
  } catch {
    return ''
  }
}
