import {
  type Deployment,
  findPlace,
  type ProjectConfig,
  type ProjectInput,
  projectConfigSchema,
  type Site,
} from '@playbug/core'
import { newId, newIngestKey } from './crypto.js'
import type { Row, Sql } from './sql.js'

export interface Project {
  id: string
  key: string
  name: string
  sites: Site[]
  config: ProjectConfig
  createdAt: number
}

export interface Placement {
  project: Project
  site: Site
}

export interface AccessRequest {
  id: string
  userId: string
  userName: string
  host: string
  note: string
  createdAt: number
}

/** Refused for a reason the owner can act on. */
export class ProjectError extends Error {}

/** What a project is and which sites it owns: the allowlist, and where an upload belongs. */
export class Projects {
  constructor(private sql: Sql) {}

  async list(): Promise<Project[]> {
    const [projects, sites] = await Promise.all([
      this.sql.query('select * from projects order by lower(name), id'),
      this.sql.query('select * from project_sites order by position, pattern'),
    ])
    return projects.map(row => toProject(row, sites))
  }

  async get(id: string): Promise<Project | null> {
    return (await this.list()).find(project => project.id === id) ?? null
  }

  /** Which project a page belongs to. Null means no project lists it, and nothing may be recorded or stored. */
  async place(url: string): Promise<Placement | null> {
    return findPlace(await this.list(), url)
  }

  async create(input: ProjectInput): Promise<Project> {
    const id = newId()
    await this.write(id, input, async tx => {
      const [row] = await tx.query(
        `insert into projects (id, key, name, config, created_at) values ($1, $2, $3, $4::text::jsonb, $5)
         on conflict (key) do nothing returning id`,
        [id, input.key, input.name, JSON.stringify(input.config), Date.now()],
      )
      if (!row) throw new ProjectError(`Another project already uses the key ${input.key}.`)
      await tx.query('insert into ingest_keys (key, project_id, created_at) values ($1, $2, $3)', [
        newIngestKey(),
        id,
        Date.now(),
      ])
    })
    return (await this.get(id)) as Project
  }

  async update(id: string, input: ProjectInput): Promise<Project | null> {
    await this.write(id, input, async tx => {
      const [clash] = await tx.query('select id from projects where key = $1 and id <> $2', [input.key, id])
      if (clash) throw new ProjectError(`Another project already uses the key ${input.key}.`)
      await tx.query('update projects set key = $2, name = $3, config = $4::text::jsonb where id = $1', [
        id,
        input.key,
        input.name,
        JSON.stringify(input.config),
      ])
    })
    return this.get(id)
  }

  private write(id: string, { sites }: ProjectInput, row: (tx: Pick<Sql, 'query'>) => Promise<void>): Promise<void> {
    return this.sql.transaction(async tx => {
      await row(tx)
      await tx.query('delete from project_sites where project_id = $1', [id])
      for (const [position, site] of sites.entries()) {
        const [owner] = await tx.query(
          `insert into project_sites (id, project_id, pattern, environment, position) values ($1, $2, $3, $4, $5)
           on conflict (pattern) do nothing returning id`,
          [newId(), id, site.pattern, site.environment, position],
        )
        // One site, one project: an upload from it has to belong somewhere, not anywhere.
        if (!owner) throw new ProjectError(`${site.pattern} is listed twice, or another project already has it.`)
      }
    })
  }

  /** Adds one site to a project that exists. What the panel's "Enable here" does. */
  async addSite(id: string, site: Site): Promise<Project | null> {
    const project = await this.get(id)
    if (!project) return null
    return this.update(id, { ...project, sites: [...project.sites, site] })
  }

  /** Refuses while sessions belong to it: deleting a project is not how somebody deletes evidence. */
  async remove(id: string): Promise<boolean> {
    const [row] = await this.sql.query('select count(*) as n from capsules where project_id = $1', [id])
    const n = Number(row?.n ?? 0)
    if (n) throw new ProjectError(`This project has ${n} session${n === 1 ? '' : 's'}. Delete them first.`)
    return (await this.sql.query('delete from projects where id = $1 returning id', [id])).length > 0
  }

  // ── ingest keys, for an app that embeds the recorder itself ───────────────

  async byIngestKey(key: string): Promise<Project | null> {
    const [row] = await this.sql.query('select project_id from ingest_keys where key = $1', [key])
    return row ? this.get(String(row.project_id)) : null
  }

  async ingestKey(projectId: string): Promise<string | null> {
    const [row] = await this.sql.query(
      'select key from ingest_keys where project_id = $1 order by created_at desc limit 1',
      [projectId],
    )
    return row ? String(row.key) : null
  }

  async rotateIngestKey(projectId: string): Promise<string> {
    const key = newIngestKey()
    await this.sql.transaction(async tx => {
      await tx.query('delete from ingest_keys where project_id = $1', [projectId])
      await tx.query('insert into ingest_keys (key, project_id, created_at) values ($1, $2, $3)', [
        key,
        projectId,
        Date.now(),
      ])
    })
    return key
  }

  // ── asking for a site ─────────────────────────────────────────────────────

  /** False when the same person already asked about the same host and nobody has answered. */
  async requestAccess(userId: string, host: string, note: string): Promise<boolean> {
    const rows = await this.sql.query(
      `insert into access_requests (id, user_id, host, note, created_at) values ($1, $2, $3, $4, $5)
       on conflict (user_id, host) do update
         set note = excluded.note, created_at = excluded.created_at, resolved_at = null
         where access_requests.resolved_at is not null
       returning id`,
      [newId(), userId, host, note, Date.now()],
    )
    return rows.length > 0
  }

  async accessRequests(): Promise<AccessRequest[]> {
    const rows = await this.sql.query(
      `select access_requests.*, users.name as user_name from access_requests
       join users on users.id = access_requests.user_id where resolved_at is null order by access_requests.created_at`,
    )
    return rows.map(row => ({
      id: String(row.id),
      userId: String(row.user_id),
      userName: String(row.user_name),
      host: String(row.host),
      note: String(row.note),
      createdAt: Number(row.created_at),
    }))
  }

  async resolveAccess(id: string): Promise<void> {
    await this.sql.query('update access_requests set resolved_at = $2 where id = $1', [id, Date.now()])
  }
}

function toProject(row: Row, sites: Row[]): Project {
  return {
    id: String(row.id),
    key: String(row.key),
    name: String(row.name),
    // Parsed on the way out so a setting added later has its default on an old row.
    config: projectConfigSchema.catch(projectConfigSchema.parse({})).parse(row.config),
    sites: sites
      .filter(site => site.project_id === row.id)
      .map(site => ({ pattern: String(site.pattern), environment: site.environment as Deployment })),
    createdAt: Number(row.created_at),
  }
}
