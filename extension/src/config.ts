import { findPlace, toMatchPatterns } from '@playbug/core/browser'
import type { api } from './api'

type Answer<T extends (...args: never[]) => unknown> = Awaited<ReturnType<T>>

/** Who the server says this is, and what they may record. Its answer, kept once it knows a name. */
export type Workspace = Answer<typeof api.workspace> & {
  user: NonNullable<Answer<typeof api.workspace>['user']>
}
export type Project = Workspace['projects'][number]
export type Site = Project['sites'][number]
export type Place = { project: Project; site: Site }

export interface ExtensionConfig {
  serverUrl: string
  /** What somebody on another computer is called. Empty on Playbug's own, which needs none. */
  name: string
}

/** Why the last answer is not a fresh one. The kept workspace still applies to all but `nameless`. */
export interface Connection {
  state: 'ok' | 'unreachable' | 'outdated' | 'nameless'
  error?: string
}

/** Set by `PLAYBUG_SERVER_URL` when the extension is built. */
declare const __PLAYBUG_SERVER_URL__: string | undefined

/** A team builds the extension with its own address, so nobody has to type one. */
export const DEFAULT_SERVER =
  typeof __PLAYBUG_SERVER_URL__ === 'string' ? __PLAYBUG_SERVER_URL__ : 'http://localhost:4477'

async function stored<T>(key: string): Promise<T | undefined> {
  return ((await chrome.storage.local.get(key)) as Record<string, T | undefined>)[key]
}

/**
 * Version 1 kept the person's Jira token here, and version 2 a token of its own for a while.
 * Neither is read back, so an upgrade never sends one anywhere.
 */
export async function readConfig(): Promise<ExtensionConfig> {
  const saved = await stored<Partial<ExtensionConfig>>('config')
  return { serverUrl: saved?.serverUrl || DEFAULT_SERVER, name: saved?.name ?? '' }
}

/** The list of sites belongs to the Playbug it came from, so with a new address Playbug runs nowhere until that one answers. */
export async function pointAt(address: string): Promise<void> {
  const serverUrl = address.trim().replace(/\/+$/, '')
  if (!/^https?:\/\//.test(serverUrl) || !URL.canParse(serverUrl)) {
    throw new Error('An address starts with http:// or https://')
  }
  const { name } = await readConfig()
  await chrome.storage.local.remove(['workspace', 'connection'])
  await chrome.storage.local.set({ config: { serverUrl, name } satisfies ExtensionConfig })
}

export async function saveName(name: string): Promise<void> {
  const { serverUrl } = await readConfig()
  await chrome.storage.local.set({ config: { serverUrl, name: name.trim() } satisfies ExtensionConfig })
}

export const readWorkspace = async (): Promise<Workspace | null> => (await stored<Workspace>('workspace')) ?? null
export const readConnection = async (): Promise<Connection> =>
  (await stored<Connection>('connection')) ?? { state: 'ok' }

/** The project and environment a page belongs to. Null means nobody listed it. */
export const placeOf = (workspace: Workspace | null, url: string): Place | null =>
  workspace && findPlace(workspace.projects, url)

/** Every pattern the workspace lists, as Chrome spells them. */
export const listedPatterns = (workspace: Workspace | null): string[] => [
  ...new Set(
    (workspace?.projects ?? []).flatMap(project => project.sites.flatMap(site => toMatchPatterns(site.pattern))),
  ),
]

/** How to record one project: the workspace's rules with the project's added, never replaced. */
export const recorderConfig = (workspace: Workspace, project: Project) => ({
  capture: {
    ...workspace.capture,
    ignoreUrls: [...workspace.capture.ignoreUrls, ...project.ignoreUrls],
  },
  redaction: {
    extraKeys: [...workspace.redaction.extraKeys, ...project.redaction.extraKeys],
    extraHeaders: [...workspace.redaction.extraHeaders, ...project.redaction.extraHeaders],
  },
})

/**
 * A saved sign-in: the cookies and localStorage that put the app in some state QA cannot
 * otherwise reach, such as an admin account or an expired trial. Kept in this browser only.
 */
export interface Preset {
  name: string
  /** The host it was saved on. It is offered nowhere else, and it puts the site back exactly as it was. */
  site?: string
  /** Applied to the active tab's URL. */
  cookies?: {
    name: string
    value: string
    domain?: string
    path?: string
    secure?: boolean
    httpOnly?: boolean
    sameSite?: `${chrome.cookies.SameSiteStatus}`
    expirationDate?: number
  }[]
  /** `null` removes the key, which is how a preset signs someone out. */
  storage?: Record<string, string | null>
}

export async function readPresets(): Promise<Preset[]> {
  const presets = await stored<Preset[]>('presets')
  return Array.isArray(presets) ? presets : []
}

export async function writePresets(presets: Preset[]): Promise<void> {
  await chrome.storage.local.set({ presets })
}
