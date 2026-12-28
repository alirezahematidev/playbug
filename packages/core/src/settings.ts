import { z } from 'zod'
import { siteSchema } from './sites.js'

/** The connection, shared by every project. The token is never here: see the server's vault. */
export const jiraConnectionSchema = z.object({
  enabled: z.boolean().default(false),
  /** Local/self-hosted Jira works too: http://jira.internal:8080 */
  baseUrl: z.string().max(300).default(''),
  /** Cloud uses email + API token; Server/DC uses a personal access token. */
  authMode: z.enum(['basic', 'pat']).default('pat'),
  email: z.string().max(200).default(''),
})

/** Where this project's bugs go in Jira, and what they look like when they get there. */
export const jiraMappingSchema = z.object({
  projectKey: z
    .string()
    .trim()
    .regex(/^([A-Z][A-Z0-9_]+)?$/, 'A Jira project key is capitals and digits, such as SHOP')
    .default(''),
  issueType: z.string().max(80).default('Bug'),
  /** Capsule severity onto this Jira's priority names. */
  priorityMap: z
    .record(z.string(), z.string())
    .default({ blocker: 'Highest', major: 'High', minor: 'Medium', trivial: 'Low' }),
  components: z.array(z.string().max(120)).max(20).default([]),
  /** Values for fields this Jira requires and Playbug does not know, by field id. */
  fieldDefaults: z.record(z.string(), z.unknown()).default({}),
  /** Jira status names that mean the bug is fixed. */
  doneStatuses: z.array(z.string()).default(['Done', 'Closed', 'Resolved']),
  /** Jira status names that mean somebody is on it. */
  activeStatuses: z.array(z.string()).default(['In Progress', 'In Review']),
})

export const captureSettingsSchema = z.object({
  recordDom: z.boolean().default(true),
  recordConsole: z.boolean().default(true),
  recordNetwork: z.boolean().default(true),
  /** rrweb input masking. On by default — QA types real customer data. */
  maskAllInputs: z.boolean().default(true),
  /**
   * How much DOM to keep from *before* Record is pressed, in seconds. rrweb
   * records into a rolling buffer from page load and the recording starts with
   * whatever is in it, so QA can press Record after seeing the bug instead of
   * reproducing it again.
   *
   * The cost is a full DOM snapshot at that interval, recording or not, on every
   * listed page the browser is showing — which is why it is a number and not a
   * switch: a heavy DOM buys itself a longer interval, and 0 turns the buffer off.
   * Only the tab in front pays it: the extension hands rrweb to the active tab and
   * takes it away from the rest, because two recorders in one event stream is a
   * replay that mutates the wrong document.
   */
  bufferDomSeconds: z.number().min(0).max(300).default(30),
  maxBodyBytes: z.number().min(1024).max(4_194_304).default(262_144),
  maxCapsuleBytes: z.number().min(65_536).max(67_108_864).default(16_777_216),
  /** Endpoints never recorded, as substrings or /regex/. */
  ignoreUrls: z.array(z.string()).default([]),
})

export const redactionSettingsSchema = z.object({
  extraKeys: z.array(z.string()).default([]),
  extraHeaders: z.array(z.string()).default([]),
})

/** What a Teams channel hears about. */
export const teamsEvents = ['filed', 'blocker', 'status', 'mention', 'access'] as const
export type TeamsEvent = (typeof teamsEvents)[number]
export const teamsEventLabels: Record<TeamsEvent, string> = {
  filed: 'A ticket is filed',
  blocker: 'A blocker is reported',
  status: 'A bug changes status',
  mention: 'Somebody is mentioned',
  access: 'Somebody asks for a site to be enabled',
}

/** The steps of first-run setup, in order. */
export const setupSteps = ['project', 'integrations', 'extension'] as const
export type SetupStep = (typeof setupSteps)[number]

export const settingsSchema = z.object({
  workspaceName: z.string().trim().min(1).max(80).default('Playbug'),
  /** Delete sessions older than this. 0 disables. */
  retentionDays: z.number().int().min(0).max(3650).default(30),
  // `prefault`, not `default`: zod 4's `.default()` takes the *output* type, so
  // `{}` would no longer mean "fill these in from the nested defaults".
  jira: jiraConnectionSchema.prefault({}),
  teams: z.object({ events: z.array(z.enum(teamsEvents)).default([...teamsEvents]) }).prefault({}),
  capture: captureSettingsSchema.prefault({}),
  redaction: redactionSettingsSchema.prefault({}),
})

/** Where an app keeps a value worth recording with a session: its build id, a flag. */
export const flagSourceSchema = z.object({
  name: z.string().trim().min(1).max(60),
  from: z.enum(['meta', 'global', 'cookie', 'localStorage']),
  key: z.string().trim().min(1).max(200),
})
export type FlagSource = z.infer<typeof flagSourceSchema>

export const projectConfigSchema = z.object({
  areas: z.array(z.string().trim().min(1).max(80)).max(100).default([]),
  /** Added to the workspace's own lists, never instead of them. */
  ignoreUrls: z.array(z.string().max(300)).max(200).default([]),
  redaction: redactionSettingsSchema.prefault({}),
  flags: z.array(flagSourceSchema).max(20).default([]),
  jira: jiraMappingSchema.prefault({}),
})

export const projectInputSchema = z.object({
  key: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z][A-Z0-9]{1,9}$/, 'A key is 2 to 10 letters and digits, starting with a letter'),
  name: z.string().trim().min(1).max(80),
  sites: z.array(siteSchema).max(200).default([]),
  config: projectConfigSchema.prefault({}),
})

/** One person's own preferences. */
export const prefsSchema = z.object({
  theme: z.enum(['system', 'dark', 'light']).default('system'),
  /** Where *my* dev server runs, by project id. */
  devServers: z.record(z.string(), z.string().max(300)).default({}),
})

export type JiraConnection = z.infer<typeof jiraConnectionSchema>
export type JiraMapping = z.infer<typeof jiraMappingSchema>
export type CaptureSettings = z.infer<typeof captureSettingsSchema>
export type RedactionSettings = z.infer<typeof redactionSettingsSchema>
export type Settings = z.infer<typeof settingsSchema>
export type ProjectConfig = z.infer<typeof projectConfigSchema>
export type ProjectInput = z.infer<typeof projectInputSchema>
export type Prefs = z.infer<typeof prefsSchema>

/** Everything one call to Jira needs, put together per request. Never stored and never sent to a browser. */
export type JiraSettings = JiraConnection & JiraMapping & { apiToken: string }

export const defaultSettings: Settings = settingsSchema.parse({})
