import { gunzipSync } from 'node:zlib'
import {
  answerChangeSchema,
  type Capsule,
  capsuleSchema,
  deploymentSchema,
  findCauses,
  judgeStorm,
  judgeWalk,
  normaliseError,
  normalisePath,
  severitySchema,
  type Status,
  sayRun,
  statusLabels,
  statusSchema,
  MAX_STORM_RUNS,
  stormRuns,
  toCurl,
  toHar,
  toReport,
  type WalkOrders,
  walkPlan,
  withChanges,
} from '@playbug/core'
import { type Context, Hono } from 'hono'
import { z } from 'zod'
import { type Env, allow, body, clientIp, Limiter, me, maybeMe, notFound, query, refuse, throttle } from '../access.js'
import { newId, readReplay, signReplay } from '../crypto.js'
import { type CapsuleFilters, TakenError } from '../db.js'
import { fixOf, historyOf } from '../history.js'
import { addComment, describeError } from '../jira.js'
import { pushStatus } from '../links.js'
import { Mcp } from '../mcp.js'
import { readMetrics } from '../metrics.js'
import { mentionsIn, type User } from '../people.js'
import type { Placement } from '../projects.js'
import { actorOf, type Services } from '../services.js'
import { isBuildId } from '../sourcemaps.js'
import { eventCard } from '../teams.js'

/** A session is capped at 64 MB by its own settings. Past this it is a bomb, not a recording. */
const MAX_INFLATED = 160 * 1024 * 1024

/**
 * The upload body, gzipped or not. Clients compress a capsule because it is JSON full
 * of repeated markup; plain JSON stays accepted because an agent already loaded in a
 * tab is not upgraded when the server is.
 */
export function decodeJson(bytes: Uint8Array, encoding?: string): unknown {
  const buffer = Buffer.from(bytes)
  const text = encoding === 'gzip' ? gunzipSync(buffer, { maxOutputLength: MAX_INFLATED }) : buffer
  return JSON.parse(text.toString('utf8'))
}

const csv = z
  .string()
  .optional()
  .transform(value => value?.split(',').filter(Boolean))

/**
 * A page of a sensible size, whatever the query string says. Exported for the test: it
 * is a number from outside reaching a database.
 */
export const pageSchema = z.object({
  limit: z.coerce
    .number()
    .catch(50)
    .transform(n => (n >= 1 ? Math.min(Math.floor(n), 500) : 50)),
  offset: z.coerce
    .number()
    .catch(0)
    .transform(n => (n >= 1 ? Math.min(Math.floor(n), 1_000_000) : 0)),
})

const optional = z
  .string()
  .max(300)
  .optional()
  .transform(value => value || undefined)

const yesOrNo = z
  .enum(['true', 'false'])
  .optional()
  .catch(undefined)
  .transform(value => (value === undefined ? undefined : value === 'true'))
const listSchema = pageSchema.extend({
  project: optional,
  deployment: csv.pipe(z.array(deploymentSchema).optional().catch(undefined)),
  status: csv.pipe(z.array(statusSchema).optional().catch(undefined)),
  severity: csv.pipe(z.array(severitySchema).optional().catch(undefined)),
  reporter: optional,
  assignee: optional,
  build: optional,
  route: optional,
  search: optional,
  signature: z.string().max(1000).optional(),
  not: optional,
  hasJira: yesOrNo,
  merged: yesOrNo,
})

const patchSchema = z.object({
  status: statusSchema.optional(),
  /** Why, or where the fix is. Required to say a bug cannot be reproduced. */
  reason: z.string().trim().max(5_000).optional(),
  severity: severitySchema.optional(),
  title: z.string().trim().min(1).max(300).optional(),
  note: z.string().max(20_000).optional(),
  steps: z.string().max(20_000).optional(),
  expected: z.string().max(5_000).optional(),
  actual: z.string().max(5_000).optional(),
  area: z.string().max(80).optional(),
  tags: z.array(z.string().max(40)).max(50).optional(),
  assigneeId: z.string().max(60).nullable().optional(),
})

const runNumber = z.coerce.number().int().min(0).max(1_000).catch(0)
const lines = z.array(z.string().max(2_000)).max(50)
const resultSchema = z.object({
  run: z.number().int().min(0).max(1_000).default(0),
  seen: z.object({
    thrown: lines,
    logged: lines,
    steps: z.number().int().min(0),
    missed: z.array(z.string().max(300)).max(200),
    served: z.number().int().min(0),
    pointed: z.array(z.string().max(2_000).nullable()).max(50),
    words: z.number().int().min(0),
  }),
})

export function capsuleRoutes(s: Services) {
  const { store, people, projects, activity, teams, publicUrl } = s
  const mcp = new Mcp(s)
  const uploads = new Limiter(60, 60_000)
  /** A storm reports every few seconds, and an office is one address. */
  const results = new Limiter(300, 60_000)
  const link = (id: string) => `${publicUrl}/c/${id}`

  /** The token is the credential: signed by this server, not expired, and not revoked since. */
  const openReplay = async (token: string) => {
    const grant = readReplay(s.secretKey, token)
    const opened = grant && (await store.replayLink(grant.linkId, grant.capsuleId))
    if (!grant || !opened) {
      return refuse(410, 'This replay link has expired or was revoked. Open the session and make a new one.')
    }
    return { grant, link: opened }
  }

  /** Assignees and mentions may only be people who are really here. */
  const person = async (id: string): Promise<User> =>
    (await people.get(id)) ?? refuse(400, 'There is no such person here.')

  /**
   * Where an upload belongs. Nothing is stored from a page no project lists: the
   * allowlist is enforced here as well as in the extension, because the extension runs
   * on somebody else's machine.
   */
  const placeUpload = async (c: Context<Env>, capsule: Capsule): Promise<Placement> => {
    const placed = await projects.place(capsule.environment.url)
    if (!placed) {
      let host = capsule.environment.url
      try {
        host = new URL(host).host
      } catch {
        // Not an address at all. Said back as it came.
      }
      return refuse(403, `Playbug is not enabled on ${host}. Add it to a project, then send this again.`, {
        reason: 'site-not-listed',
        host,
      })
    }
    const principal = c.get('principal')
    if (principal.kind === 'ingest') {
      const origin = c.req.header('origin')
      const from = origin ? await projects.place(origin) : null
      if (placed.project.id !== principal.project.id || from?.project.id !== principal.project.id) {
        return refuse(403, 'This key belongs to a project that does not list this site.', { reason: 'wrong-project' })
      }
    }
    return placed
  }

  /** Records a status change and tells whoever is waiting on it. */
  const announceStatus = async (user: User, capsule: Capsule & Placing, to: Status, reason?: string) => {
    await activity.record(actorOf(user), 'status', {
      capsuleId: capsule.id,
      projectId: capsule.projectId,
      data: { from: capsule.status, to, ...(reason ? { reason } : {}) },
    })
    const what = `${user.name} marked "${capsule.title}" ${statusLabels[to].toLowerCase()}`
    await activity.notify([capsule.reporterId, capsule.assigneeId], user.id, 'status', what, capsule.id)
    void teams.announce(await store.settings(), 'status', capsule.projectId, () =>
      eventCard({ title: statusLabels[to], text: reason ? `${what}: ${reason}` : what, url: link(capsule.id) }),
    )
  }

  /** Tells whoever fixed a bug that it is back, while they still remember what they changed. */
  const announceReturn = async (id: string) => {
    const session = await store.summary(id)
    const fix = session && (await fixOf(s.sql, session))
    if (!session || !fix || fix.sameBuild) return
    const earlier = await store.summary(fix.id)
    const what = `"${fix.title}" was fixed${fix.by ? ` by ${fix.by}` : ''}, and it is back${session.environment.build ? ` in ${session.environment.build}` : ''}`
    await activity.notify(
      [fix.byId, earlier?.assigneeId, earlier?.reporterId],
      session.reporterId,
      'returned',
      what,
      id,
    )
    void teams.announce(await store.settings(), 'status', session.projectId, () =>
      eventCard({ title: 'A fixed bug came back', text: what, url: link(id) }),
    )
  }

  return (
    new Hono<Env>()
      .get('/capsules', allow('anyone'), query(listSchema), async c =>
        c.json(await store.list(c.req.valid('query') as CapsuleFilters)),
      )
      .post('/capsules', allow('anyone', { ingest: true }), async c => {
        const principal = c.get('principal')
        const who = principal.kind === 'ingest' ? clientIp(c) : me(c).id
        throttle(c, [[uploads, who]], 'Too many uploads at once. Wait a minute.')
        uploads.add(who)

        // Told apart from a body that decoded to something that is not a capsule: this
        // one means a proxy cut it short, not that the recording is wrong.
        const encoding = c.req.header('content-encoding')
        const decoded = await c.req
          .arrayBuffer()
          .then(bytes => ({ value: decodeJson(new Uint8Array(bytes), encoding) }))
          .catch((error: unknown) => {
            console.warn(`[playbug] an upload did not decode (${encoding ?? 'no encoding'}):`, (error as Error).message)
            return null
          })
        if (!decoded) {
          return refuse(400, `The body did not decode as ${encoding ?? 'JSON'}. It may have been cut short on the way.`)
        }
        const parsed = capsuleSchema.safeParse(decoded.value)
        if (!parsed.success) return refuse(400, 'Invalid capsule', { issues: parsed.error.issues })

        const { project, site } = await placeUpload(c, parsed.data)
        const user = principal.kind === 'ingest' ? null : me(c)
        // Who sent it and what state it is in are this server's to say.
        const capsule: Capsule = {
          ...parsed.data,
          reporter: user?.name ?? parsed.data.reporter,
          status: 'open',
          jira: null,
        }
        let created: boolean
        try {
          ;({ created } = await store.insert(capsule, {
            projectId: project.id,
            deployment: site.environment,
            reporterId: user?.id ?? null,
          }))
        } catch (error) {
          if (error instanceof TakenError) return refuse(409, error.message, { reason: 'taken' })
          console.error(`[playbug] session ${capsule.id} could not be stored:`, error)
          return refuse(500, 'The server could not store the session. It has not been lost here: send it again.')
        }

        if (created) {
          const actor = user ? actorOf(user) : { id: null, name: capsule.reporter }
          await activity.record(actor, 'uploaded', { capsuleId: capsule.id, projectId: project.id })
          if (capsule.severity === 'blocker') {
            const what = `Blocker on ${project.name}: ${capsule.title}`
            const everyone = (await people.list()).map(entry => entry.id)
            await activity.notify(everyone, user?.id ?? null, 'blocker', what, capsule.id)
            void teams.announce(await store.settings(), 'blocker', project.id, () =>
              eventCard({ title: 'New blocker', text: what, url: link(capsule.id) }),
            )
          }
          // The session is stored by now. Failing to say more about it must not fail the upload.
          await announceReturn(capsule.id).catch((error: unknown) =>
            console.warn(`[playbug] could not tell whether session ${capsule.id} is a bug that came back:`, error),
          )
          // Tried again later by `catchUp`, because it is only marked as learned once it was.
          await s.shapes
            .learn(capsule)
            .catch((error: unknown) => console.warn(`[playbug] nothing was learned from ${capsule.id} yet:`, error))
        }
        return c.json({ id: capsule.id, url: link(capsule.id), project: project.id }, 201)
      })
      /**
       * Asked before a report is sent: who else hit this. By signature, and by page,
       * so the panel can say "2 open bugs on /cart" before anything is recorded.
       */
      .get(
        '/known',
        allow('anyone'),
        query(
          z.object({
            url: z.string().max(4000),
            signature: z.string().max(1000).optional(),
            /** What the report is about, when that is not what its signature names. */
            failedPath: z.string().max(4000).optional(),
            failedStatus: z.coerce.number().int().optional(),
            failedText: z.string().max(4000).optional(),
            route: z.string().max(2000).optional(),
          }),
        ),
        async c => {
          const { url, signature, route, failedPath, failedStatus, failedText } = c.req.valid('query')
          const placed = await projects.place(url)
          if (!placed) return c.json({ same: [], here: [] })
          const open: Status[] = ['open', 'triaged', 'in_progress', 'reopened', 'fixed']
          const find = (filter: CapsuleFilters) =>
            store.list({ project: placed.project.id, status: open, limit: 5, ...filter }).then(page => page.capsules)
          const failed: CapsuleFilters['failed'] = failedText
            ? { error: normaliseError(failedText) }
            : failedPath && failedStatus !== undefined
              ? { path: normalisePath(failedPath), status: failedStatus }
              : undefined
          const [exact, alike, here] = await Promise.all([
            signature ? find({ signature }) : [],
            failed ? find({ failed }) : [],
            route ? find({ route, status: open.filter(status => status !== 'fixed') }) : [],
          ])
          // The ones that failed the same way in full come first.
          const same = [...exact, ...alike.filter(row => !exact.some(({ id }) => id === row.id))].slice(0, 5)
          return c.json({ same, here })
        },
      )
      .get('/capsules/:id', allow('anyone'), async c =>
        c.json((await store.get(c.req.param('id'))) ?? notFound(`No session ${c.req.param('id')} here`)),
      )
      .patch('/capsules/:id', allow('anyone'), body(patchSchema), async c => {
        const id = c.req.param('id')
        const capsule = (await store.get(id)) ?? notFound()
        const user = me(c)
        const { status, reason, ...patch } = c.req.valid('json')
        if (status === 'cannot_reproduce' && status !== capsule.status && !reason) {
          return refuse(400, 'Say what you tried, so the reporter knows what to add.', { reason: 'needs-reason' })
        }
        if (patch.assigneeId) await person(patch.assigneeId)

        await store.update(id, { ...patch, ...(status ? { status } : {}) })
        let jiraNotice: string | null = null
        if (status && status !== capsule.status) {
          await announceStatus(user, capsule, status, reason)
          jiraNotice = await pushStatus(s.links, capsule, status)
        }
        if (patch.assigneeId !== undefined && patch.assigneeId !== capsule.assigneeId) {
          const next = patch.assigneeId ? await people.get(patch.assigneeId) : null
          await activity.record(actorOf(user), 'assigned', { capsuleId: id, data: { to: next?.name ?? null } })
          await activity.notify([patch.assigneeId], user.id, 'assigned', `${user.name} gave you "${capsule.title}"`, id)
        }
        const edited = (['title', 'note', 'steps', 'expected', 'actual', 'area', 'severity', 'tags'] as const).filter(
          key => patch[key] !== undefined && JSON.stringify(patch[key]) !== JSON.stringify(capsule[key]),
        )
        if (edited.length) await activity.record(actorOf(user), 'edited', { capsuleId: id, data: { fields: edited } })
        return c.json({ capsule: (await store.summary(id)) ?? notFound(), jiraNotice })
      })
      .delete('/capsules/:id', allow('anyone'), async c => {
        const id = c.req.param('id')
        const user = me(c)
        const capsule = await store.summary(id)
        // A second delete is a double click, not an error.
        if (!capsule) return c.json({ ok: true, removed: false })
        if (!user.owner && capsule.reporterId !== user.id) {
          return refuse(
            403,
            'Only the person who reported it, or whose machine Playbug runs on, can delete a session.',
            {
              reason: 'owner',
            },
          )
        }
        const removed = await store.remove(id)
        await activity.record(actorOf(user), 'deleted', {
          projectId: capsule.projectId,
          data: { id, title: capsule.title },
        })
        return c.json({ ok: true, removed })
      })
      /** "This is the same bug." The session stays; it points at the one people work on. */
      .post(
        '/capsules/:id/merge',
        allow('anyone'),
        body(z.object({ into: z.string().max(60).nullable() })),
        async c => {
          const id = c.req.param('id')
          const { into } = c.req.valid('json')
          const capsule = (await store.summary(id)) ?? notFound()
          if (into === null) {
            await store.update(id, { duplicateOf: null })
            return c.json({ ok: true, into: null })
          }
          // To the original, never to another duplicate: a chain is a list nobody can follow.
          const target = (await store.summary(into)) ?? notFound(`No session ${into} here`)
          const root = target.duplicateOf ?? target.id
          if (root === id) return refuse(400, 'A session cannot be a duplicate of itself.')
          await store.update(id, { duplicateOf: root })
          for (const child of await store.duplicatesOf(id)) await store.update(child, { duplicateOf: root })
          await activity.record(actorOf(me(c)), 'merged', {
            capsuleId: id,
            projectId: capsule.projectId,
            data: { into: root },
          })
          await activity.record(actorOf(me(c)), 'merged', { capsuleId: root, data: { from: id } })
          return c.json({ ok: true, into: root })
        },
      )

      // ── what people take away from one ──────────────────────────────────────
      .get('/capsules/:id/export', allow('anyone'), async c => {
        const capsule = (await store.get(c.req.param('id'))) ?? notFound()
        c.header('content-disposition', `attachment; filename="playbug-${capsule.id}.json"`)
        return c.json(toReport(capsule, link(capsule.id)))
      })
      /** Enough to decide about one from the list, without the recording that makes a session large. */
      .get('/capsules/:id/glance', allow('anyone'), async c => {
        const capsule = (await store.get(c.req.param('id'))) ?? notFound()
        const line = (text: string) => (text.split('\n')[0] ?? '').slice(0, 300)
        const fixed = await fixOf(s.sql, capsule)
        return c.json({
          /** Set when this is a bug somebody already fixed. */
          fixed: fixed && { by: fixed.by, at: fixed.at, sameBuild: fixed.sameBuild },
          causes: findCauses(capsule).map(cause => cause.text),
          failed: capsule.exchanges
            .filter(exchange => exchange.failed || exchange.status >= 400)
            .slice(0, 6)
            .map(({ id, method, url, status, failed }) => ({
              id,
              method,
              // Without the query: it is one line, and the end of it is what tells two calls apart.
              path: URL.parse(url)?.pathname ?? url,
              status,
              failed: Boolean(failed),
            })),
          errors: [...new Set(capsule.logs.filter(log => log.level === 'error').map(log => line(log.text)))].slice(
            0,
            4,
          ),
          marks: capsule.actions
            .filter(action => action.kind === 'note')
            .slice(0, 4)
            .map(action => line(action.target)),
          expected: capsule.expected,
          actual: capsule.actual,
          shot: capsule.shots[0]?.image ?? null,
        })
      })
      /** Which build broke it, and whether it was fixed before. */
      .get('/capsules/:id/history', allow('anyone'), async c =>
        c.json({ history: await historyOf(s.sql, (await store.summary(c.req.param('id'))) ?? notFound()) }),
      )
      /** What the answers in it did that no other session's did. */
      .get('/capsules/:id/surprises', allow('anyone'), async c =>
        c.json({ surprises: await s.shapes.surprises((await store.get(c.req.param('id'))) ?? notFound()) }),
      )
      /** What came back from the walks and the storms, judged here from what each page saw. */
      .get('/capsules/:id/runs', allow('anyone'), async c => {
        const id = c.req.param('id')
        const runs = await store.replayRuns(id)
        if (!runs.length) return c.json({ walks: [], storms: [] })
        const capsule = (await store.get(id)) ?? notFound()
        const plan = walkPlan(capsule)
        const planned = stormRuns(capsule)
        return c.json({
          walks: runs
            .filter(link => link.mode === 'walk')
            .map(({ results: [result], mode: _, ...link }) => ({
              ...link,
              result: result
                ? { at: result.at, origin: result.origin, seen: result.seen, ...judgeWalk(plan, result.seen) }
                : null,
            })),
          storms: runs
            .filter(link => link.mode === 'storm')
            .map(({ results, mode: _, ...link }) => {
              const calm = results.find(result => result.run === 0)?.seen
              return {
                ...link,
                origin: results[0]?.origin ?? '',
                /** When the page last said something, so one that was closed is not waited for. */
                heardAt: Math.max(link.createdAt, ...results.map(result => result.at)),
                runs: planned.map(({ kind, endpoint, path }, run) => {
                  const seen = results.find(result => result.run === run)?.seen
                  return {
                    kind,
                    endpoint,
                    path,
                    ...(calm && seen ? judgeStorm(calm, seen) : { verdict: null, why: null }),
                  }
                }),
              }
            }),
        })
      })
      .get('/capsules/:id/har', allow('anyone'), async c => {
        const capsule = (await store.get(c.req.param('id'))) ?? notFound()
        c.header('content-disposition', `attachment; filename="playbug-${capsule.id}.har"`)
        return c.json(toHar(capsule) as Record<string, unknown>)
      })
      .get('/capsules/:id/curl/:exchangeId', allow('anyone'), async c => {
        const capsule = await store.get(c.req.param('id'))
        const exchange = capsule?.exchanges.find(entry => entry.id === c.req.param('exchangeId'))
        return c.json({ curl: toCurl(exchange ?? notFound()) })
      })
      /** Apart from the session: maps are megabytes and most sessions are read without the console. */
      .get('/capsules/:id/stacks', allow('anyone'), async c => {
        const capsule = (await store.get(c.req.param('id'))) ?? notFound()
        const { build } = capsule.environment
        const stacks: Record<number, string> = Object.fromEntries(await s.sourceMaps.stacksOf(capsule))
        return c.json({ build: build && isBuildId(build) ? build : null, stacks })
      })
      .get('/capsules/:id/written', allow('anyone'), async c =>
        c.json((await store.written(c.req.param('id'))) ?? notFound()),
      )
      .get('/capsules/:id/activity', allow('anyone'), async c =>
        c.json({ activity: await activity.forCapsule(c.req.param('id')) }),
      )

      // ── comments ────────────────────────────────────────────────────────────
      .get('/capsules/:id/comments', allow('anyone'), async c =>
        c.json({ comments: await store.comments(c.req.param('id')) }),
      )
      .post(
        '/capsules/:id/comments',
        allow('anyone'),
        body(z.object({ body: z.string().trim().min(1).max(10_000), toJira: z.boolean().default(false) })),
        async c => {
          const id = c.req.param('id')
          const capsule = (await store.summary(id)) ?? notFound()
          const user = me(c)
          const input = c.req.valid('json')
          const comment = await store.addComment(id, actorOf(user), input.body)
          await activity.record(actorOf(user), 'commented', { capsuleId: id })

          const mentioned = await people.byUsernames(mentionsIn(input.body))
          const ids = mentioned.map(entry => entry.id)
          const excerpt = input.body.length > 160 ? `${input.body.slice(0, 160)}…` : input.body
          await activity.notify(ids, user.id, 'mention', `${user.name} mentioned you: ${excerpt}`, id)
          await activity.notify(
            [capsule.reporterId, capsule.assigneeId].filter(other => other && !ids.includes(other)),
            user.id,
            'comment',
            `${user.name} on "${capsule.title}": ${excerpt}`,
            id,
          )
          if (mentioned.length) {
            void teams.announce(await store.settings(), 'mention', capsule.projectId, () =>
              eventCard({
                title: `${user.name} mentioned ${mentioned.map(entry => entry.name).join(', ')}`,
                text: excerpt,
                url: link(id),
              }),
            )
          }
          const jiraNotice = input.toJira && capsule.jira?.key ? await copyToJira(s, capsule, user, input.body) : null
          return c.json({ comment, jiraNotice }, 201)
        },
      )

      // ── replay on another machine ───────────────────────────────────────────
      .get('/capsules/:id/links', allow('anyone'), async c =>
        c.json({ links: await store.replayLinks(c.req.param('id')) }),
      )
      .post(
        '/capsules/:id/links',
        allow('anyone'),
        body(
          z.object({
            hours: z
              .number()
              .min(1)
              .max(24 * 30)
              .default(12),
            /** Answers to serve differently, for trying a fix or an edge case. */
            changes: z.array(answerChangeSchema).max(50).default([]),
            /** `walk` does the recorded steps by itself. `storm` does them once per way to break an answer. */
            mode: z.enum(['open', 'walk', 'storm']).default('open'),
          }),
        ),
        async c => {
          const id = c.req.param('id')
          if (!(await store.summary(id))) return notFound()
          const user = me(c)
          const { hours, changes, mode } = c.req.valid('json')
          const expiresAt = Date.now() + hours * 3_600_000
          const linkId = newId()
          await store.addReplayLink({ id: linkId, capsuleId: id, createdBy: user.id, expiresAt, changes, mode })
          await activity.record(actorOf(user), 'replay_link_created', { capsuleId: id, data: { expiresAt } })
          return c.json(
            { id: linkId, token: signReplay(s.secretKey, { capsuleId: id, linkId, expiresAt }), expiresAt },
            201,
          )
        },
      )
      .delete('/capsules/:id/links/:linkId', allow('anyone'), async c => {
        const id = c.req.param('id')
        const ok = await store.revokeReplayLink(id, c.req.param('linkId'))
        if (ok) await activity.record(actorOf(me(c)), 'replay_link_revoked', { capsuleId: id })
        return c.json({ ok })
      })
      /** The token is the credential. Fetched from somebody's dev server, which is another website. */
      .get('/replay/:token', allow('public'), query(z.object({ run: runNumber })), async c => {
        const { grant, link: opened } = await openReplay(c.req.param('token'))
        const { mode } = opened
        const capsule = (await store.get(grant.capsuleId)) ?? notFound()
        const { id, title, createdAt, environment, exchanges, frames } = capsule
        const { run } = c.req.valid('query')
        const runs = mode === 'storm' ? stormRuns(capsule) : []
        const now = runs[run]
        if (mode === 'storm' && !now) return refuse(404, 'That was the last run. The results are on the session.')
        const walk: WalkOrders | undefined =
          mode === 'open'
            ? undefined
            : {
                plan: walkPlan(capsule),
                ...(now ? { storm: { run, runs: runs.length, label: sayRun(now) } } : {}),
              }
        c.header('cache-control', 'no-store')
        // Only what replay serves back. The rest is for people Playbug is shared with.
        return c.json({
          id,
          title,
          createdAt,
          environment,
          exchanges: withChanges(exchanges, now?.changes ?? opened.changes),
          frames,
          ...(walk ? { walk } : {}),
        })
      })
      /** What the page saw, from the page. It can say how a walk went and nothing else. */
      .post('/replay/:token/result', allow('public'), body(resultSchema), async c => {
        throttle(c, [[results, clientIp(c)]], 'Too many results at once. Wait a minute.')
        results.add(clientIp(c))
        const { grant, link: opened } = await openReplay(c.req.param('token'))
        const { run, seen } = c.req.valid('json')
        const wanted = opened.mode === 'walk' ? run === 0 : opened.mode === 'storm' && run < MAX_STORM_RUNS
        if (!wanted) return refuse(400, 'This link does not take a result.')
        await store.saveReplayResult(grant.linkId, run, (c.req.header('origin') ?? '').slice(0, 300), seen)
        return c.json({ ok: true })
      })

      // ── what the API answers with ───────────────────────────────────────────
      .get('/shapes', allow('anyone'), query(z.object({ project: optional })), async c =>
        c.json(await s.shapes.endpoints(c.req.valid('query').project)),
      )
      .get(
        '/shapes/endpoint',
        allow('anyone'),
        query(z.object({ project: z.string().max(60), endpoint: z.string().max(500) })),
        async c => {
          const { project, endpoint } = c.req.valid('query')
          return c.json((await s.shapes.endpoint(project, endpoint)) ?? notFound('No session has called that yet.'))
        },
      )

      // ── for a coding agent ──────────────────────────────────────────────────
      .post('/mcp', allow('anyone'), async c => {
        const message: unknown = await c.req.json()
        const answer = await mcp.handle(message, maybeMe(c))
        return answer ? c.json(answer) : c.body(null, 202)
      })
      // Nothing is pushed, so there is no stream to open. The protocol asks for exactly this answer.
      .get('/mcp', allow('anyone'), c => c.body(null, 405))

      // ── numbers ─────────────────────────────────────────────────────────────
      .get('/stats', allow('anyone'), query(z.object({ project: optional })), async c =>
        c.json(await store.stats(c.req.valid('query').project)),
      )
      .get(
        '/metrics',
        allow('anyone'),
        query(z.object({ project: optional, days: z.coerce.number().int().min(7).max(365).catch(30) })),
        async c => c.json(await readMetrics(s.sql, c.req.valid('query'))),
      )
  )
}

interface Placing {
  projectId: string | null
  reporterId: string | null
  assigneeId: string | null
}

/** Null when Jira took it, and why when it did not. The comment is stored either way. */
async function copyToJira(
  s: Services,
  capsule: { id: string; projectId: string | null; jira?: Capsule['jira'] },
  user: User,
  text: string,
): Promise<string | null> {
  const key = capsule.jira?.key ?? ''
  try {
    const project = capsule.projectId ? await s.projects.get(capsule.projectId) : null
    const settings = await s.access.for(project)
    // The token is the owner's, so only for them does Jira already show the right name.
    await addComment(settings, key, user.owner ? text : `${user.name}: ${text}`)
    return null
  } catch (error) {
    const why = `The comment is saved here, and was not copied to ${key}: ${describeError(error)}`
    console.warn(`[playbug] ${why}`)
    return why
  }
}
