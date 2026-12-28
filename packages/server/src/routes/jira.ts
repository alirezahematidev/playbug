import { type JiraSettings, jiraConnectionSchema, jiraMappingSchema } from '@playbug/core'
import { Hono } from 'hono'
import { z } from 'zod'
import { type Env, allow, body, me, notFound, query, refuse } from '../access.js'
import { choicesSchema, reportedBy } from '../filing.js'
import * as jira from '../jira.js'
import { syncLink } from '../links.js'
import type { Project } from '../projects.js'
import { actorOf, HOW_TO_SHARE, type Services } from '../services.js'
import { hostOf } from '../vault.js'
import { pageSchema } from './capsules.js'

const issueInputSchema = z.object({
  summary: z.string().min(1).max(250),
  description: z.string().max(30_000).optional(),
  issueType: z.string().max(80).optional(),
  priority: z.string().max(80).optional(),
  labels: z.array(z.string().max(60)).optional(),
  assignee: z.string().max(120).optional(),
  epicKey: z.string().max(60).optional(),
  sprintId: z.number().int().positive().optional(),
  tester: z.string().max(120).optional(),
})

const inProject = z.object({ project: z.string().max(60).optional() })
const issueKey = z.string().regex(/^[A-Z][A-Z0-9_]+-\d+$/i, 'A Jira key looks like SHOP-123')

/**
 * Jira's 404 means the issue was deleted, which a page can act on. A Jira nobody has
 * set up is a 400 with the reason, which it turns into a link to the setting. Anything
 * else is a fault upstream.
 */
export function jiraRefusal(error: unknown): never {
  if (error instanceof jira.IssueGoneError) return refuse(410, error.message, { gone: true })
  if (error instanceof jira.JiraConfigError) return refuse(400, error.message, { reason: error.reason })
  return refuse(502, jira.describeError(error), { reason: 'jira' })
}

const asking = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work()
  } catch (error) {
    return jiraRefusal(error)
  }
}

export function jiraRoutes(s: Services) {
  const { store, projects, access, vault, activity, filing, teams, publicUrl } = s

  /** Jira, for one project. The first project stands in when nobody names one. */
  const forProject = async (id: string | undefined): Promise<{ settings: JiraSettings; project: Project | null }> => {
    const project = id
      ? ((await projects.get(id)) ?? notFound('No such project'))
      : ((await projects.list())[0] ?? null)
    const settings = await access.for(project)
    if (!settings.enabled) return refuse(400, 'Jira is turned off in Settings → Integrations.', { reason: 'disabled' })
    return { settings, project }
  }

  const withKey = async (id: string | undefined): Promise<JiraSettings> => {
    const { settings } = await forProject(id)
    if (!settings.projectKey) {
      return refuse(400, 'This project has no Jira project yet. Choose one in its settings.', { reason: 'not-set-up' })
    }
    return settings
  }

  /**
   * The connection somebody is trying out. The saved token stands in only for the host
   * it was saved for: a new address means typing it again.
   */
  const draftConnection = async (draft: z.infer<typeof jiraConnectionSchema>, token: string | undefined) => {
    const saved = token || (await vault.read('workspace', 'jira', hostOf(draft.baseUrl)))
    if (!saved) {
      return refuse(400, 'Enter the token. A saved one is only ever sent to the host it was saved for.', {
        reason: 'no-token',
      })
    }
    return { ...draft, ...jiraMappingSchema.parse({}), apiToken: saved }
  }

  return (
    new Hono<Env>()
      // ── the connection ──────────────────────────────────────────────────────
      .get('/jira', allow('anyone'), async c => {
        const { jira: connection } = await store.settings()
        const token = await vault.info('workspace', 'jira')
        return c.json({
          connection,
          token: { ...token, configured: token.configured && token.host === hostOf(connection.baseUrl) },
        })
      })
      .put(
        '/jira',
        allow('owner'),
        body(z.object({ connection: jiraConnectionSchema, token: z.string().max(2000).optional() })),
        async c => {
          const { connection, token } = c.req.valid('json')
          const host = hostOf(connection.baseUrl)
          if (connection.enabled && !host) return refuse(400, 'Jira needs an address, such as https://jira.example.com')
          if (token) await vault.put('workspace', 'jira', token, host)
          else if (connection.enabled && (await vault.info('workspace', 'jira')).host !== host) {
            return refuse(400, 'The Jira host changed, so the saved token is not sent to it. Enter the token again.', {
              reason: 'no-token',
            })
          }
          await store.saveSettings({ ...(await store.settings()), jira: connection })
          await activity.record(actorOf(me(c)), 'secret_changed', { data: { name: 'Jira connection' } })
          return c.json({ ok: true })
        },
      )
      .post(
        '/jira/test',
        allow('owner'),
        body(z.object({ connection: jiraConnectionSchema, token: z.string().max(2000).optional() })),
        async c => {
          const { connection, token } = c.req.valid('json')
          return c.json(await jira.testConnection(await draftConnection(connection, token)))
        },
      )

      // ── what the pickers offer ──────────────────────────────────────────────
      .get('/jira/projects', allow('owner'), async c =>
        c.json({ projects: await asking(async () => jira.listProjects((await forProject(undefined)).settings)) }),
      )
      /** Whether a mapping would file, asked before it is saved. */
      .post('/jira/check', allow('owner'), body(z.object({ mapping: jiraMappingSchema })), async c =>
        c.json(
          await asking(async () => {
            const settings = await access.for(null)
            return jira.validateProject({ ...settings, ...c.req.valid('json').mapping })
          }),
        ),
      )
      /** The backlog's filters are filled from these two. */
      .get('/jira/meta', allow('anyone'), query(inProject), async c => {
        const { project: id } = c.req.valid('query')
        const settings = await withKey(id)
        return c.json(
          await asking(async () => {
            const [meta, check, announces] = await Promise.all([
              jira.issueMeta(settings),
              jira.validateProject(settings).catch((error: unknown) => {
                console.warn('[playbug] jira required fields unavailable:', jira.describeError(error))
                return null
              }),
              teams.configured(id ?? null),
            ])
            const required = (check?.required ?? []).filter(field => settings.fieldDefaults[field.id] === undefined)
            return { ...meta, required, teams: announces }
          }),
        )
      })
      .get('/jira/labels', allow('anyone'), query(z.object({ query: z.string().max(200).default('') })), async c => {
        const { settings } = await forProject(undefined)
        return c.json({ labels: await asking(() => jira.suggestLabels(settings, c.req.valid('query').query)) })
      })
      .get(
        '/jira/users',
        allow('anyone'),
        query(inProject.extend({ query: z.string().max(200).default('') })),
        async c => {
          const { project, query: term } = c.req.valid('query')
          const settings = await withKey(project)
          return c.json({ users: await asking(() => jira.searchPeople(settings, term)) })
        },
      )

      // ── the backlog ─────────────────────────────────────────────────────────
      .get(
        '/jira/issues',
        allow('anyone'),
        query(
          inProject.merge(pageSchema).extend({
            search: z.string().max(300).optional(),
            jql: z.string().max(4000).optional(),
            status: z.string().max(1000).optional(),
            priority: z.string().max(1000).optional(),
            assignee: z.string().max(120).optional(),
            label: z.string().max(120).optional(),
            issueType: z.string().max(80).optional(),
            sort: z.string().max(40).optional(),
            direction: z.enum(['ASC', 'DESC']).optional().catch(undefined),
            reproduction: z.enum(['present', 'missing']).optional().catch(undefined),
          }),
        ),
        async c => {
          const q = c.req.valid('query')
          const settings = await withKey(q.project)
          const csv = (value?: string) => value?.split(',').filter(Boolean)
          return c.json(
            await asking(async () => {
              const linked = await store.sessionsByJiraKey()
              const search = {
                search: q.search || undefined,
                jql: q.jql || undefined,
                status: csv(q.status),
                priority: csv(q.priority),
                assignee: q.assignee || undefined,
                label: q.label || undefined,
                issueType: q.issueType || undefined,
                sort: q.sort || undefined,
                direction: q.direction ?? ('DESC' as const),
              }
              // The whole matching backlog first, keys only: "417 of 496 have nobody's
              // reproduction attached" cannot be read off a page of fifty.
              const all = await jira.searchKeys(settings, search)
              const reproduced = all.keys.filter(key => linked.has(key))
              const backlog = {
                total: all.keys.length,
                withSession: reproduced.length,
                withoutSession: all.keys.length - reproduced.length,
                capped: all.capped,
              }
              // `key in ()` is a syntax error to Jira, and nothing linked is nothing to ask.
              if (q.reproduction === 'present' && !reproduced.length) {
                return { issues: [], total: 0, jql: jira.buildJql(settings, search), backlog }
              }
              const page = await jira.searchIssues(settings, {
                ...search,
                reproduction: q.reproduction ? { mode: q.reproduction, keys: reproduced } : undefined,
                limit: Math.min(q.limit, 100),
                startAt: q.offset,
              })
              return {
                ...page,
                issues: page.issues.map(issue => ({
                  ...issue,
                  sessions: (linked.get(issue.key) ?? []).map(({ id, title, status }) => ({ id, title, status })),
                })),
                backlog,
              }
            }),
          )
        },
      )
      .post('/jira/issues', allow('anyone'), query(inProject), body(issueInputSchema), async c => {
        const { settings, project } = await forProject(c.req.valid('query').project)
        const input = c.req.valid('json')
        const ref = await asking(() => jira.createStandaloneIssue(settings, input))
        void teams.announceTicket(await store.settings(), settings, project?.id ?? null, {
          ...ref,
          summary: input.summary,
          severity: input.priority,
          assignee: input.assignee,
        })
        return c.json(ref, 201)
      })
      .patch('/jira/issues/:key', allow('anyone'), query(inProject), body(issueInputSchema.partial()), async c => {
        const { settings } = await forProject(c.req.valid('query').project)
        await asking(() => jira.updateIssue(settings, c.req.param('key'), c.req.valid('json')))
        return c.json({ ok: true })
      })
      .delete('/jira/issues/:key', allow('owner'), query(inProject), async c => {
        const key = c.req.param('key')
        const { settings } = await forProject(c.req.valid('query').project)
        await asking(() => jira.deleteIssue(settings, key))
        // Any session pointing at it now points at nothing.
        for (const session of (await store.sessionsByJiraKey()).get(key) ?? []) {
          await store.update(session.id, { jira: null })
        }
        return c.json({ ok: true })
      })
      .get('/jira/issues/:key/transitions', allow('anyone'), query(inProject), async c => {
        const { settings } = await forProject(c.req.valid('query').project)
        return c.json({ transitions: await asking(() => jira.listTransitions(settings, c.req.param('key'))) })
      })
      .post(
        '/jira/issues/:key/transitions',
        allow('anyone'),
        query(inProject),
        body(z.object({ id: z.string().min(1).max(60) })),
        async c => {
          const { settings } = await forProject(c.req.valid('query').project)
          await asking(() => jira.transitionIssue(settings, c.req.param('key'), c.req.valid('json').id))
          return c.json({ ok: true })
        },
      )
      .post(
        '/jira/issues/:key/comment',
        allow('anyone'),
        query(inProject),
        body(z.object({ body: z.string().trim().min(1).max(20_000) })),
        async c => {
          const { settings } = await forProject(c.req.valid('query').project)
          await asking(() => jira.addComment(settings, c.req.param('key'), c.req.valid('json').body))
          return c.json({ ok: true }, 201)
        },
      )

      // ── a session's ticket ──────────────────────────────────────────────────
      /** The ticket as Jira will be sent it, and anything open that reads the same. */
      .post('/capsules/:id/jira/preview', allow('anyone'), body(choicesSchema), async c => {
        const capsule = (await store.get(c.req.param('id'))) ?? notFound()
        const user = me(c)
        const project = capsule.projectId ? await projects.get(capsule.projectId) : null
        const settings = await withKey(project?.id)
        return c.json(
          await asking(async () => {
            const [fields, similar] = await Promise.all([
              jira.draftIssue(settings, capsule, publicUrl, c.req.valid('json'), {
                deployment: capsule.deployment,
                reportedBy: reportedBy(user),
              }),
              jira.similarIssues(settings, capsule.title).catch((error: unknown) => {
                console.warn('[playbug] jira duplicate search unavailable:', jira.describeError(error))
                return []
              }),
            ])
            return {
              project: settings.projectKey,
              issueType: settings.issueType,
              summary: String(fields.summary),
              description: String(fields.description),
              priority: settings.priorityMap[capsule.severity] ?? null,
              labels: (fields.labels ?? []) as string[],
              /** Filed with the owner's token, so for anybody else the ticket names them instead. */
              asPerson: user.owner,
              similar,
            }
          }),
        )
      })
      /**
       * Files it, or says it is waiting. Asking twice answers with the ticket there
       * already is: a retry and a double click must not make a second one.
       */
      .post('/capsules/:id/jira', allow('anyone'), body(choicesSchema), async c => {
        const id = c.req.param('id')
        if (!(await store.summary(id))) return notFound(`No session ${id} on ${publicUrl}`)
        // Somebody else reads the ticket, on another machine. A link to localhost there
        // opens nothing, and nobody finds out until triage.
        if (s.publicUrlDefaulted) {
          return refuse(
            400,
            `This Playbug does not know its own address, so every link in the ticket would point at ${publicUrl}. ${HOW_TO_SHARE}, and file it again.`,
            { reason: 'public-url' },
          )
        }
        const filed = await asking(() => filing.file(id, me(c), c.req.valid('json')))
        return c.json(filed, filed.state === 'filed' ? 201 : 202)
      })
      .delete('/capsules/:id/jira/pending', allow('anyone'), async c => {
        await filing.cancel(c.req.param('id'))
        return c.json({ ok: true })
      })
      /** Another session of a bug that already has a ticket. Jira hears about it too. */
      .post('/capsules/:id/jira/link', allow('anyone'), body(z.object({ key: issueKey })), async c => {
        const id = c.req.param('id')
        const capsule = (await store.summary(id)) ?? notFound()
        const key = c.req.valid('json').key.toUpperCase()
        const user = me(c)
        const before = (await store.sessionsByJiraKey()).get(key) ?? []
        const ref = await asking(() => syncLink(s.links, key, [id]))
        if ((await store.summary(id))?.status === 'open') await store.update(id, { status: 'triaged' })
        await activity.record(actorOf(user), 'ticket_linked', { capsuleId: id, data: { key } })

        const project = capsule.projectId ? await projects.get(capsule.projectId) : null
        const settings = await access.for(project)
        await jira.linkSession(settings, key, capsule, publicUrl)
        let jiraNotice: string | null = null
        if (before.length && !before.some(session => session.id === id)) {
          const text = `Another occurrence, reported by ${user.name}: ${publicUrl}/c/${id}`
          jiraNotice = await jira.addComment(settings, key, text).then(
            () => null,
            (error: unknown) => `Linked, but ${key} has no comment about it: ${jira.describeError(error)}`,
          )
        }
        return c.json({ ref, jiraNotice })
      })
      /** Unlinks here only. The Jira issue is left alone on purpose. */
      .delete('/capsules/:id/jira', allow('anyone'), async c => {
        const id = c.req.param('id')
        const capsule = (await store.summary(id)) ?? notFound()
        await store.update(id, { jira: null })
        await activity.record(actorOf(me(c)), 'ticket_unlinked', { capsuleId: id, data: { key: capsule.jira?.key } })
        return c.json({ ok: true })
      })
      .post('/capsules/:id/jira/sync', allow('anyone'), async c => {
        const id = c.req.param('id')
        const key = (await store.summary(id))?.jira?.key ?? refuse(400, 'This session has no ticket.')
        return c.json({ ref: await asking(() => syncLink(s.links, key, [id])) })
      })
  )
}
