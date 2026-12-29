import { prefsSchema } from '@playbug/core'
import { Hono } from 'hono'
import { z } from 'zod'
import { type Env, allow, body, maybeMe, me, notFound } from '../access.js'
import type { User } from '../people.js'
import type { Services } from '../services.js'

const publicUser = (user: User) => ({
  id: user.id,
  username: user.username,
  name: user.name,
  owner: user.owner,
  jiraUsername: user.jiraUsername,
  prefs: user.prefs,
})

export function peopleRoutes(s: Services) {
  const { people, store } = s
  return (
    new Hono<Env>()
      /** The first thing every page asks. `user` is null for somebody who has not said their name. */
      .get('/me', allow('anyone'), async c => {
        const user = maybeMe(c)
        return c.json({
          user: user && publicUser(user),
          workspaceName: (await store.settings()).workspaceName,
          /** Where other people open it. The owner's own browser is on another address. */
          publicUrl: s.publicUrl,
          /** Easier to say, and does not open on every network, so it is shown beside the other. */
          namedUrl: s.namedUrl,
          // Nobody else can reach it, so there is nobody to tell about it.
          alone: s.publicUrlDefaulted,
        })
      })
      .patch(
        '/me',
        allow('anyone'),
        body(
          z.object({
            name: z.string().trim().min(1).max(120).optional(),
            jiraUsername: z.string().trim().max(120).nullable().optional(),
            prefs: prefsSchema.optional(),
          }),
        ),
        async c => {
          const user = await people.updateProfile(me(c).id, c.req.valid('json'))
          return c.json({ user: publicUser(user ?? notFound()) })
        },
      )
      .get('/users', allow('anyone'), async c =>
        c.json({
          users: (await people.list()).map(({ id, username, name, owner }) => ({ id, username, name, owner })),
        }),
      )
  )
}
