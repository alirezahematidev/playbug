import {
  deploymentSchema,
  findSite,
  normaliseSite,
  projectInputSchema,
  settingsSchema,
  setupSteps,
  siteSchema,
} from '@playbug/core'
import { Hono } from 'hono'
import { z } from 'zod'
import { type Env, allow, body, maybeMe, me, notFound, query, refuse } from '../access.js'
import { newId } from '../crypto.js'
import { actorOf, HOW_TO_SHARE, type Services } from '../services.js'
import { isBuildId } from '../sourcemaps.js'
import { eventCard } from '../teams.js'
import { hostOf } from '../vault.js'

const setupSchema = z.object({
  done: z.array(z.enum(setupSteps)).default([]),
  /** Hidden from the inbox by somebody who has seen enough of it. */
  dismissed: z.boolean().default(false),
})

const webhookSchema = z.url({ protocol: /^https$/, error: 'A Teams webhook is an https:// address' }).max(2000)

const testAccountSchema = z.object({
  name: z.string().trim().min(1).max(80),
  note: z.string().max(500).default(''),
  site: z.string().max(300),
  state: z.object({
    cookies: z
      .array(
        z.object({
          name: z.string().max(300),
          value: z.string().max(8000),
          domain: z.string().max(300).optional(),
          path: z.string().max(300).optional(),
          secure: z.boolean().optional(),
        }),
      )
      .max(200)
      .default([]),
    storage: z.record(z.string().max(500), z.string().max(500_000).nullable()).default({}),
  }),
})

export function workspaceRoutes(s: Services) {
  const { store, projects, activity, vault, teams, people } = s

  let panelSeen = false

  const setup = async () =>
    setupSchema.catch({ done: [], dismissed: false }).parse((await store.setting('setup')) ?? {})

  return (
    new Hono<Env>()
      // ── workspace settings ──────────────────────────────────────────────────
      .get('/settings', allow('anyone'), async c =>
        c.json({ settings: await store.settings(), publicUrl: s.publicUrl }),
      )
      .put('/settings', allow('owner'), body(settingsSchema), async c => {
        const next = c.req.valid('json')
        await store.saveSettings(next)
        await activity.record(actorOf(me(c)), 'settings_changed')
        // Shortening retention deletes sessions. The dashboard asks first; this says so.
        const removed = await store.purge(next.retentionDays)
        if (removed) console.log(`[playbug] retention is now ${next.retentionDays}d: removed ${removed} sessions`)
        return c.json({ settings: next, removed })
      })
      .get('/setup', allow('anyone'), async c => {
        const [state, all, settings, jira, hook, stats] = await Promise.all([
          setup(),
          projects.list(),
          store.settings(),
          vault.info('workspace', 'jira'),
          vault.info('workspace', 'teams'),
          store.stats(),
        ])
        return c.json({
          ...state,
          // Read off what is there, so a step done elsewhere is not still asked for.
          facts: {
            projects: all.length,
            sites: all.reduce((sum, project) => sum + project.sites.length, 0),
            jira: settings.jira.enabled && jira.configured,
            teams: hook.configured,
            /** Whether the owner's own extension has been opened since Playbug started. */
            extension: panelSeen,
            sessions: stats.total,
          },
        })
      })
      .put('/setup', allow('owner'), body(setupSchema), async c => {
        await store.saveSetting('setup', c.req.valid('json'))
        return c.json(c.req.valid('json'))
      })
      /** Whether the address in every ticket and replay link leads back here. */
      .post('/setup/check-url', allow('owner'), async c => {
        if (s.publicUrlDefaulted) {
          return c.json({
            ok: false,
            url: s.publicUrl,
            error: `Links point at localhost, which is a different computer for everybody else. ${HOW_TO_SHARE}.`,
          })
        }
        try {
          const response = await fetch(`${s.publicUrl}/health`, {
            signal: AbortSignal.timeout(8000),
            redirect: 'follow',
          })
          const answer = (await response.json().catch(() => null)) as { ok?: boolean } | null
          return c.json(
            answer?.ok
              ? { ok: true, url: s.publicUrl, error: null }
              : { ok: false, url: s.publicUrl, error: `Something else answered there (${response.status}).` },
          )
        } catch (error) {
          const { message, cause } = error as Error & { cause?: { code?: string } }
          return c.json({ ok: false, url: s.publicUrl, error: `Nothing answered: ${cause?.code ?? message}` })
        }
      })
      .get('/activity', allow('owner'), async c => c.json({ activity: await activity.recent() }))

      // ── projects ────────────────────────────────────────────────────────────
      .get('/projects', allow('anyone'), async c => c.json({ projects: await projects.list() }))
      .post('/projects', allow('owner'), body(projectInputSchema), async c => {
        const project = await projects.create(c.req.valid('json'))
        await adopt(s, project.id)
        await activity.record(actorOf(me(c)), 'project_changed', { projectId: project.id, data: { created: true } })
        return c.json({ project }, 201)
      })
      .put('/projects/:id', allow('owner'), body(projectInputSchema), async c => {
        const project = (await projects.update(c.req.param('id'), c.req.valid('json'))) ?? notFound('No such project')
        await adopt(s, project.id)
        await activity.record(actorOf(me(c)), 'project_changed', { projectId: project.id })
        return c.json({ project })
      })
      .delete('/projects/:id', allow('owner'), async c => {
        const project = (await projects.get(c.req.param('id'))) ?? notFound('No such project')
        await projects.remove(project.id)
        await vault.remove(`project:${project.id}`, 'teams')
        await activity.record(actorOf(me(c)), 'project_changed', { data: { deleted: project.name } })
        return c.json({ ok: true })
      })
      .get('/projects/:id/ingest-key', allow('owner'), async c =>
        c.json({ key: await projects.ingestKey(c.req.param('id')) }),
      )
      .post('/projects/:id/ingest-key', allow('owner'), async c => {
        const project = (await projects.get(c.req.param('id'))) ?? notFound('No such project')
        await activity.record(actorOf(me(c)), 'secret_changed', { projectId: project.id, data: { name: 'ingest key' } })
        return c.json({ key: await projects.rotateIngestKey(project.id) }, 201)
      })
      /** "Enable here", from the panel: one site onto a project that exists. */
      .post('/projects/:id/sites', allow('owner'), body(siteSchema), async c => {
        const site = c.req.valid('json')
        const project = (await projects.addSite(c.req.param('id'), site)) ?? notFound('No such project')
        await activity.record(actorOf(me(c)), 'site_enabled', { projectId: project.id, data: { ...site } })
        for (const request of await projects.accessRequests()) {
          if (!findSite([site], `https://${request.host}/`)) continue
          await projects.resolveAccess(request.id)
          await activity.notify([request.userId], me(c).id, 'access', `Playbug is now enabled on ${request.host}`)
        }
        return c.json({ project }, 201)
      })
      /** The live tester in settings, and the panel asking about the tab in front. */
      .get('/place', allow('anyone'), query(z.object({ url: z.string().max(4000) })), async c => {
        const placed = await projects.place(c.req.valid('query').url)
        return c.json(
          placed
            ? {
                project: { id: placed.project.id, key: placed.project.key, name: placed.project.name },
                site: placed.site,
              }
            : { project: null, site: null },
        )
      })
      .get('/access-requests', allow('owner'), async c => c.json({ requests: await projects.accessRequests() }))
      .post(
        '/access-requests',
        allow('anyone'),
        body(z.object({ url: z.string().max(4000), note: z.string().max(500).default('') })),
        async c => {
          const { url, note } = c.req.valid('json')
          const host = normaliseSite(url)
          if (!host) return refuse(400, 'That is not a page Playbug can record.')
          const user = me(c)
          if (await projects.requestAccess(user.id, host, note)) {
            const what = `${user.name} asks to enable Playbug on ${host}`
            await activity.notify([(await people.owner()).id], user.id, 'access', note ? `${what}: ${note}` : what)
            void teams.announce(await store.settings(), 'access', null, () =>
              eventCard({
                title: 'A site is waiting',
                text: note ? `${what}: ${note}` : what,
                url: `${s.publicUrl}/settings/projects`,
                link: 'Open settings',
              }),
            )
          }
          return c.json({ ok: true, host }, 201)
        },
      )
      .delete('/access-requests/:id', allow('owner'), async c => {
        await projects.resolveAccess(c.req.param('id'))
        return c.json({ ok: true })
      })

      // ── what a recorder needs ───────────────────────────────────────────────
      /** The panel's whole configuration. */
      .get('/extension/config', allow('anyone'), async c => {
        const [settings, all] = await Promise.all([store.settings(), projects.list()])
        const user = maybeMe(c)
        if (user?.owner) panelSeen = true
        return c.json({
          // Null until somebody on another machine says their name. The panel asks for it.
          user: user && { id: user.id, name: user.name, username: user.username, owner: user.owner },
          workspaceName: settings.workspaceName,
          capture: settings.capture,
          redaction: settings.redaction,
          jira: settings.jira.enabled,
          projects: await Promise.all(
            all.map(async ({ id, key, name, sites, config }) => ({
              id,
              key,
              name,
              sites,
              areas: config.areas,
              ignoreUrls: config.ignoreUrls,
              redaction: config.redaction,
              flags: config.flags,
              jira: Boolean(config.jira.projectKey),
              /** What a ticket's key will start with. Not always this project's own key. */
              jiraKey: config.jira.projectKey,
              teams: await teams.configured(id),
            })),
          ),
        })
      })
      /** What the recorder inside a page may know: how to record, and nothing about the workspace. */
      .get('/agent-config', allow('anyone', { ingest: true }), async c => {
        const principal = c.get('principal')
        const settings = await store.settings()
        const config = principal.kind === 'ingest' ? principal.project.config : null
        return c.json({
          capture: {
            ...settings.capture,
            ignoreUrls: [...settings.capture.ignoreUrls, ...(config?.ignoreUrls ?? [])],
          },
          redaction: {
            extraKeys: [...settings.redaction.extraKeys, ...(config?.redaction.extraKeys ?? [])],
            extraHeaders: [...settings.redaction.extraHeaders, ...(config?.redaction.extraHeaders ?? [])],
          },
          flags: config?.flags ?? [],
        })
      })

      // ── Teams ───────────────────────────────────────────────────────────────
      .get('/teams', allow('anyone'), query(z.object({ project: z.string().optional() })), async c => {
        const { project } = c.req.valid('query')
        return c.json(await vault.info(project ? `project:${project}` : 'workspace', 'teams'))
      })
      .put(
        '/teams',
        allow('owner'),
        body(z.object({ project: z.string().max(60).optional(), webhook: webhookSchema.nullable() })),
        async c => {
          const { project, webhook } = c.req.valid('json')
          const scope = project ? (`project:${((await projects.get(project)) ?? notFound()).id}` as const) : 'workspace'
          if (webhook === null) await vault.remove(scope, 'teams')
          else await vault.put(scope, 'teams', webhook, hostOf(webhook))
          await activity.record(actorOf(me(c)), 'secret_changed', {
            projectId: project,
            data: { name: 'Teams webhook' },
          })
          return c.json(await vault.info(scope, 'teams'))
        },
      )
      .post(
        '/teams/test',
        allow('owner'),
        body(z.object({ project: z.string().max(60).optional(), webhook: webhookSchema.optional() })),
        async c => {
          const { project, webhook } = c.req.valid('json')
          try {
            await teams.test(project ?? null, webhook)
            return c.json({ ok: true, error: null })
          } catch (error) {
            return c.json({ ok: false, error: (error as Error).message })
          }
        },
      )

      // ── a person's own things ───────────────────────────────────────────────
      .get('/notifications', allow('anyone'), async c => {
        const user = maybeMe(c)
        return c.json(user ? await activity.notifications(user.id) : { unread: 0, items: [] })
      })
      .post('/notifications/read', allow('anyone'), body(z.object({ id: z.number().optional() })), async c => {
        await activity.markRead(me(c).id, c.req.valid('json').id)
        return c.json({ ok: true })
      })
      .get('/views', allow('anyone'), async c => {
        const user = maybeMe(c)
        const rows = await s.sql.query(
          `select saved_views.*, users.name as owner from saved_views join users on users.id = saved_views.user_id
           where user_id = $1 or shared order by lower(saved_views.name)`,
          [user?.id ?? null],
        )
        return c.json({
          views: rows.map(row => ({
            id: String(row.id),
            name: String(row.name),
            query: String(row.query),
            shared: Boolean(row.shared),
            mine: row.user_id === user?.id,
            owner: String(row.owner),
          })),
        })
      })
      .post(
        '/views',
        allow('anyone'),
        body(
          z.object({
            name: z.string().trim().min(1).max(80),
            query: z.string().max(2000),
            shared: z.boolean().default(false),
          }),
        ),
        async c => {
          const { name, query: saved, shared } = c.req.valid('json')
          const id = newId()
          await s.sql.query(
            'insert into saved_views (id, user_id, name, query, shared, created_at) values ($1, $2, $3, $4, $5, $6)',
            [id, me(c).id, name, saved, shared, Date.now()],
          )
          return c.json({ id }, 201)
        },
      )
      .delete('/views/:id', allow('anyone'), async c => {
        await s.sql.query('delete from saved_views where id = $1 and user_id = $2', [c.req.param('id'), me(c).id])
        return c.json({ ok: true })
      })

      // ── test accounts ───────────────────────────────────────────────────────
      // The owner's, all of it. Handing over a sign-in to whoever is on the network, with
      // nothing to say who that is, would be handing it to everybody.
      .get('/projects/:id/test-accounts', allow('owner'), async c => {
        const rows = await s.sql.query('select * from test_accounts where project_id = $1 order by lower(name)', [
          c.req.param('id'),
        ])
        return c.json({
          accounts: rows.map(row => ({
            id: String(row.id),
            name: String(row.name),
            note: String(row.note),
            pattern: String(row.pattern),
            environment: deploymentSchema.parse(row.environment),
          })),
        })
      })
      .post('/projects/:id/test-accounts', allow('owner'), body(testAccountSchema), async c => {
        const input = c.req.valid('json')
        const placed = await projects.place(input.site)
        if (!placed || placed.project.id !== c.req.param('id')) {
          return refuse(400, 'That page is not one of this project’s sites.')
        }
        if (placed.site.environment === 'production') {
          return refuse(403, 'A production sign-in is never stored.', { reason: 'production' })
        }
        const id = newId()
        // The sign-in first: a row without one is an account that cannot be used.
        await vault.put(`account:${id}`, 'state', JSON.stringify(input.state), placed.site.pattern)
        await s.sql.query(
          `insert into test_accounts (id, project_id, name, note, pattern, environment, created_by, created_at)
           values ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            id,
            placed.project.id,
            input.name,
            input.note,
            placed.site.pattern,
            placed.site.environment,
            me(c).id,
            Date.now(),
          ],
        )
        await activity.record(actorOf(me(c)), 'test_account_changed', {
          projectId: placed.project.id,
          data: { name: input.name },
        })
        return c.json({ id }, 201)
      })
      /**
       * Hands the sign-in to the panel, for the page it is about to use it on. Asked
       * again against today's sites: one that has since become production is refused.
       */
      .post('/test-accounts/:id/apply', allow('owner'), body(z.object({ url: z.string().max(4000) })), async c => {
        const [row] = await s.sql.query('select * from test_accounts where id = $1', [c.req.param('id')])
        if (!row) return notFound('No such test account')
        const placed = await projects.place(c.req.valid('json').url)
        if (placed?.site.environment === 'production') {
          return refuse(403, 'Test accounts are never used on production.', { reason: 'production' })
        }
        if (!placed || placed.project.id !== row.project_id || placed.site.pattern !== row.pattern) {
          return refuse(403, `This account is for ${String(row.pattern)}.`, { reason: 'wrong-site' })
        }
        const state = await vault.read(`account:${String(row.id)}`, 'state')
        if (!state) return notFound('The saved sign-in is gone. Save it again.')
        await activity.record(actorOf(me(c)), 'test_account_applied', {
          projectId: String(row.project_id),
          data: { name: String(row.name), host: placed.site.pattern },
        })
        return c.json(testAccountSchema.shape.state.parse(JSON.parse(state)))
      })
      .delete('/test-accounts/:id', allow('owner'), async c => {
        await s.sql.query('delete from test_accounts where id = $1', [c.req.param('id')])
        await vault.remove(`account:${c.req.param('id')}`, 'state')
        return c.json({ ok: true })
      })

      // ── source maps, a build step ──────────────────────────────────────────
      .get('/sourcemaps', allow('anyone'), async c => c.json({ builds: await s.sourceMaps.builds() }))
      .put('/sourcemaps/:build/:name', allow('anyone'), async c => {
        const build = c.req.param('build')
        if (!isBuildId(build)) return refuse(400, 'That is not a usable build id')
        const text = await c.req.text()
        try {
          JSON.parse(text)
        } catch {
          return refuse(400, 'That is not a source map — the body did not parse as JSON')
        }
        await s.sourceMaps.put(build, c.req.param('name'), text)
        return c.json({ ok: true, builds: await s.sourceMaps.builds() })
      })
      .delete('/sourcemaps/:build', allow('owner'), async c => {
        const build = c.req.param('build')
        if (!isBuildId(build)) return refuse(400, 'That is not a usable build id')
        await s.sourceMaps.remove(build)
        return c.json({ ok: true, builds: await s.sourceMaps.builds() })
      })
  )
}

/** Imported sessions had no project to go to. A project that lists their site is where they belong. */
async function adopt(s: Services, projectId: string): Promise<void> {
  const adopted = await s.store.adopt(projectId, async url => {
    const placed = await s.projects.place(url)
    return placed?.project.id === projectId ? placed.site.environment : null
  })
  if (adopted) console.log(`[playbug] ${adopted} imported sessions now belong to project ${projectId}`)
}
