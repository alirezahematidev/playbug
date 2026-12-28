import type { Context, MiddlewareHandler } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { validator } from 'hono/validator'
import type { z } from 'zod'
import type { People, User } from './people.js'
import type { Project, Projects } from './projects.js'

/** Who is asking. Nobody signs in, so this is where the request came from and what it says. */
export type Principal =
  /** `user` is null for somebody on another machine who has not said their name yet. */
  | { kind: 'person'; user: User | null; owner: boolean }
  /** The recorder inside somebody's page. It can upload to one project and nothing else. */
  | { kind: 'ingest'; project: Project }
  /** Another website, or an upload key nobody issued. Only what a token of its own opens is open to it. */
  | { kind: 'stranger'; why: 'origin' | 'key' }

export interface Env {
  Variables: { principal: Principal }
}

/** An answer that is not the one asked for. Thrown, so a route's return type is only ever its success. */
export class Refusal extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    message: string,
    /** Something a client can act on without reading the sentence. */
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message)
  }
}

export const refuse = (status: ContentfulStatusCode, message: string, extra?: Record<string, unknown>): never => {
  throw new Refusal(status, message, extra)
}

export const notFound = (what = 'Not found'): never => refuse(404, what)

export interface Access {
  /**
   * `owner` is whoever is at the machine Playbug runs on. `anyone` is them and everybody they
   * shared it with. `public` is also any website, so the route has to check a token itself.
   */
  who: 'public' | 'anyone' | 'owner'
  /** An app's own upload key is accepted as well. */
  ingest: boolean
}

type Guard = MiddlewareHandler<Env> & { access: Access }

/**
 * Says who a route is for, and turns everybody else away. Every `/api` route has one:
 * `access.test.ts` walks the table and fails on a route that does not.
 */
export function allow(who: Access['who'], { ingest = false } = {}): Guard {
  const guard: MiddlewareHandler<Env> = async (c, next) => {
    const principal = c.get('principal')
    if (who === 'public') return next()
    if (principal.kind === 'stranger') return refuseStranger(principal.why)
    if (principal.kind === 'ingest') {
      if (ingest) return next()
      return refuse(403, 'This key can only send recordings.')
    }
    if (who === 'owner' && !principal.owner) {
      return refuse(403, 'Only the person whose machine Playbug runs on can do that.', { reason: 'owner' })
    }
    return next()
  }
  return Object.assign(guard, { access: { who, ingest } })
}

const refuseStranger = (why: 'origin' | 'key'): never =>
  why === 'key'
    ? refuse(401, 'This upload key does not work. Copy the tag again from the project in Settings.', { reason: 'key' })
    : refuse(403, 'That request came from another website.', { reason: 'origin' })

/** The person asking, or null when they have not said who they are. For what can be read without a name. */
export function maybeMe(c: Context<Env>): User | null {
  const principal = c.get('principal')
  return principal.kind === 'person' ? principal.user : null
}

/** The person asking, for anything that carries a name afterwards. */
export const me = (c: Context<Env>): User =>
  maybeMe(c) ?? refuse(400, 'Say who you are first, so people know who this is from.', { reason: 'name' })

/** A checked JSON body, typed for the route and for the client that calls it. */
export const body = <T extends z.ZodType>(schema: T) =>
  validator('json', (value: unknown): z.output<T> => {
    const parsed = schema.safeParse(value)
    if (parsed.success) return parsed.data
    const first = parsed.error.issues[0]
    const where = first?.path.join('.')
    return refuse(400, first ? `${where ? `${where}: ` : ''}${first.message}` : 'That is not valid.', {
      issues: parsed.error.issues,
    })
  })

/** Typed for the client by what the address may say, and for the route by what that was read as. */
export const query = <T extends z.ZodType>(schema: T) =>
  validator('query', (value: unknown): z.output<T> => {
    const parsed = schema.safeParse(value)
    return parsed.success ? parsed.data : refuse(400, parsed.error.issues[0]?.message ?? 'That is not a valid query.')
  }) as unknown as MiddlewareHandler<Env, string, { in: { query: z.input<T> }; out: { query: z.output<T> } }>

const NAMED = 'x-playbug-name'
/** Any of these means somebody else sent it, and a program on this machine only passed it on. */
const FORWARDED = ['x-forwarded-for', 'forwarded', 'x-real-ip', 'via', 'cf-connecting-ip']

const hostname = (host: string): string => host.toLowerCase().replace(/:\d+$/, '')
const isAddress = (name: string): boolean => /^\d+(\.\d+){3}$/.test(name) || name.startsWith('[')
const isLoopback = (name: string): boolean => name === 'localhost' || name.startsWith('127.') || name === '[::1]'

const hostIn = (url: string): string => URL.parse(url)?.host ?? ''

/**
 * Whether the address in the browser is one of ours. A website can point its own name at
 * 127.0.0.1 and then read this server as if it were itself. What it cannot do is own an
 * address, a name with no dot, or one that ends in `.local`.
 */
function isOurs(host: string, publicUrl: string): boolean {
  const name = hostname(host)
  return (
    name !== '' && (isAddress(name) || !name.includes('.') || name.endsWith('.local') || host === hostIn(publicUrl))
  )
}

/**
 * Whether the page that sent this is our own. Every browser puts `Origin` on a request that
 * changes something or that another website sends to read, so one without it is a program, or
 * this dashboard reading. An installed extension is trusted: it could read the page anyway.
 */
function isOurPage(origin: string | undefined, host: string, publicUrl: string): boolean {
  if (origin === undefined || /^(chrome|moz)-extension:\/\//.test(origin)) return true
  const from = hostIn(origin)
  return from !== '' && (from === host || from === hostIn(publicUrl))
}

const socketOf = (c: Context): { remoteAddress?: string; localAddress?: string } =>
  (c.env as { incoming?: { socket?: { remoteAddress?: string; localAddress?: string } } } | undefined)?.incoming
    ?.socket ?? {}

/**
 * Whether the browser is on the machine Playbug runs on, which is all that makes somebody the
 * owner. Both ends of the connection have to be here, and the address has to say so too: behind
 * a tunnel or a proxy every connection comes from this machine, whoever is at the other end.
 */
function isHere(c: Context, host: string): boolean {
  const { remoteAddress: from = '', localAddress: to } = socketOf(c)
  const name = hostname(host)
  if (!isLoopback(name) && !isAddress(name)) return false
  if (FORWARDED.some(header => c.req.header(header) !== undefined)) return false
  return /^(::1$|127\.|::ffff:127\.)/.test(from) || (from !== '' && from === to)
}

/** Sent encoded, because a header holds no Persian. */
function nameIn(c: Context): string {
  const sent = c.req.header(NAMED) ?? ''
  try {
    return decodeURIComponent(sent)
  } catch {
    return sent
  }
}

const bearer = (c: Context): string | undefined => {
  const header = c.req.header('authorization')
  return (header?.toLowerCase().startsWith('bearer ') && header.slice(7).trim()) || undefined
}

/** Works out who is asking. Anything it cannot place is a stranger, and `allow` turns those away. */
export function identify(people: People, projects: Projects, publicUrl: string): MiddlewareHandler<Env> {
  const who = async (c: Context<Env>): Promise<Principal> => {
    const token = bearer(c)
    // A v1 extension sends its owner's Jira token here. It must be told what to do,
    // and the token must not be looked up, logged or passed on.
    if (token && !token.startsWith('playbug_')) {
      return refuse(426, 'This Playbug extension is out of date. Update it, then connect it again.', {
        reason: 'outdated',
      })
    }
    if (token?.startsWith('playbug_ingest_')) {
      const project = await projects.byIngestKey(token)
      return project ? { kind: 'ingest', project } : { kind: 'stranger', why: 'key' }
    }
    const host = c.req.header('host') ?? ''
    if (!isOurs(host, publicUrl) || !isOurPage(c.req.header('origin'), host, publicUrl)) {
      return { kind: 'stranger', why: 'origin' }
    }
    if (isHere(c, host)) return { kind: 'person', user: await people.owner(), owner: true }

    const name = nameIn(c)
    if (!name.trim()) return { kind: 'person', user: null, owner: false }
    // Made by the first thing they do, not by the first thing they read. A page still asking under
    // a name somebody has just changed would otherwise bring the old one back.
    const reading = c.req.method === 'GET' || c.req.method === 'HEAD'
    const user = await (reading ? people.find(name) : people.named(name))
    if (user?.owner) {
      return refuse(400, 'That is the name of the person who runs this Playbug. Choose another.', { reason: 'name' })
    }
    return { kind: 'person', user, owner: false }
  }
  return async (c, next) => {
    c.set('principal', await who(c))
    return next()
  }
}

/** Who is on the other end, for the limits below. */
export const clientIp = (c: Context): string => socketOf(c).remoteAddress ?? 'unknown'

/** Fixed windows in memory: this is about a runaway loop, not billing. */
export class Limiter {
  private hits = new Map<string, { count: number; resetAt: number }>()

  constructor(
    private limit: number,
    private windowMs: number,
  ) {}

  private entry(key: string, now: number) {
    const entry = this.hits.get(key)
    return entry && entry.resetAt > now ? entry : undefined
  }

  /** Seconds to wait, or 0 when there is room. */
  blocked(key: string, now = Date.now()): number {
    const entry = this.entry(key, now)
    return entry && entry.count >= this.limit ? Math.ceil((entry.resetAt - now) / 1000) : 0
  }

  add(key: string, now = Date.now()): void {
    const entry = this.entry(key, now)
    if (entry) entry.count++
    else this.hits.set(key, { count: 1, resetAt: now + this.windowMs })
    if (this.hits.size > 5_000) for (const [id, value] of this.hits) if (value.resetAt <= now) this.hits.delete(id)
  }
}

/** Refuses with a `Retry-After` when any of these has run out. */
export function throttle(c: Context, checks: [Limiter, string][], message: string): void {
  const wait = Math.max(...checks.map(([limiter, key]) => limiter.blocked(key)))
  if (!wait) return
  c.header('retry-after', String(wait))
  refuse(429, message, { retryAfter: wait })
}

export const securityHeaders: MiddlewareHandler = async (c, next) => {
  await next()
  c.header('x-content-type-options', 'nosniff')
  c.header('referrer-policy', 'no-referrer')
  c.header('x-frame-options', 'SAMEORIGIN')
}
