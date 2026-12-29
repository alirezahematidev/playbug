import { Activity } from './activity.js'
import type { BlobStore } from './blobs.js'
import { Store } from './db.js'
import { Filing } from './filing.js'
import { JiraAccess } from './jira-access.js'
import type { LinkDeps } from './links.js'
import { People, type User } from './people.js'
import { Projects } from './projects.js'
import { Shapes } from './shapes.js'
import { SourceMaps } from './sourcemaps.js'
import type { Sql } from './sql.js'
import { Teams } from './teams.js'
import { Vault } from './vault.js'

export interface ServiceOptions {
  sql: Sql
  blobs: BlobStore
  /** Seals saved tokens and signs replay links. Kept in a file beside the data. */
  secretKey: string
  /** Where people reach this server. In every ticket, card and link. */
  publicUrl: string
  /** True when nobody set one and it is the localhost fallback: nobody else can reach this Playbug. */
  publicUrlDefaulted?: boolean
  /** The same place by the machine's name. To show beside `publicUrl`, never to build a link from. */
  namedUrl?: string | null
}

/** Everything a route can reach, built once. */
export interface Services extends Required<ServiceOptions> {
  store: Store
  people: People
  projects: Projects
  vault: Vault
  activity: Activity
  teams: Teams
  access: JiraAccess
  filing: Filing
  sourceMaps: SourceMaps
  shapes: Shapes
  links: LinkDeps
}

export function createServices(options: ServiceOptions): Services {
  const { sql, blobs, secretKey, publicUrl } = options
  const store = new Store(sql, blobs)
  const people = new People(sql)
  const projects = new Projects(sql)
  const vault = new Vault(sql, secretKey)
  const activity = new Activity(sql)
  const teams = new Teams(vault)
  const access = new JiraAccess(store, vault)
  return {
    publicUrlDefaulted: false,
    namedUrl: null,
    ...options,
    store,
    people,
    projects,
    vault,
    activity,
    teams,
    access,
    sourceMaps: new SourceMaps(blobs),
    shapes: new Shapes(sql, store),
    filing: new Filing({ sql, store, people, projects, access, activity, teams, publicUrl }),
    links: { store, people, projects, access, activity },
  }
}

/** What somebody has to do before a link from here opens on another computer. */
export const HOW_TO_SHARE =
  'Stop Playbug and start it again with playbug --share, or with --public-url and the address people open'

export const actorOf = (user: User): { id: string; name: string } => ({ id: user.id, name: user.name })
