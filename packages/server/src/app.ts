import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { HTTPException } from 'hono/http-exception'
import { type Env, allow, identify, Refusal, securityHeaders } from './access.js'
import { PersonError } from './people.js'
import { ProjectError } from './projects.js'
import { capsuleRoutes } from './routes/capsules.js'
import { jiraRoutes } from './routes/jira.js'
import { peopleRoutes } from './routes/people.js'
import { workspaceRoutes } from './routes/workspace.js'
import type { Services } from './services.js'

export interface AppOptions {
  services: Services
  /** Absolute path to the built agent IIFE, served at /b.js. */
  agentPath: string
  /** Absolute path to the built dashboard, or null in API-only mode. */
  dashboardDir: string | null
  /** The unpacked extension, for the browser of whoever runs Playbug. */
  extensionDir?: string | null
}

/** Which version this is. Asked late, because the CLI sets it. */
const build = (): string => process.env.PLAYBUG_BUILD || 'dev'

const MIME: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  // Chrome refuses an enterprise install of a .crx served as anything else, and
  // update.xml has to arrive as XML rather than as a download.
  '.zip': 'application/zip',
  '.crx': 'application/x-chrome-extension',
  '.xml': 'text/xml; charset=utf-8',
}

/** The typed surface the dashboard and the extension call. */
const apiRoutes = (options: AppOptions) =>
  new Hono<Env>()
    .get('/extension', allow('anyone'), async c => {
      // Absent is normal: a dev server has nothing packaged.
      const dir = options.dashboardDir
      const files = dir && existsSync(dir) ? readdirSync(dir).filter(name => name.startsWith('playbug-extension-')) : []
      const find = (extension: string): string | null => files.find(name => name.endsWith(extension)) ?? null
      const zip = find('.zip')
      const crx = find('.crx')
      const principal = c.get('principal')
      const owner = principal.kind === 'person' && principal.owner
      return c.json({
        zip,
        crx,
        updateXml: dir && crx && existsSync(path.join(dir, 'update.xml')) ? 'update.xml' : null,
        version: zip?.match(/playbug-extension-(.+)\.zip$/)?.[1] ?? null,
        // A path on this machine, so it means nothing to anybody on another one.
        folder: owner ? (options.extensionDir ?? null) : null,
      })
    })
    .route('/', peopleRoutes(options.services))
    .route('/', workspaceRoutes(options.services))
    .route('/', capsuleRoutes(options.services))
    .route('/', jiraRoutes(options.services))

export type Api = ReturnType<typeof apiRoutes>

export function createApp(options: AppOptions): Hono<Env> {
  const { services } = options
  const { publicUrl } = services
  const app = new Hono<Env>()

  app.onError((error, c) => {
    if (error instanceof Refusal) return c.json({ error: error.message, ...error.extra }, error.status)
    if (error instanceof PersonError || error instanceof ProjectError) return c.json({ error: error.message }, 400)
    // Hono's own, such as a body that is not JSON.
    if (error instanceof HTTPException) return c.json({ error: error.message }, error.status)
    console.error(`[playbug] ${c.req.method} ${c.req.path} failed:`, error)
    return c.json({ error: 'Something went wrong on the server. It is in the log.' }, 500)
  })

  app.use('*', securityHeaders)
  // What the agent asks for from inside an app on another origin, each with a key or a token of
  // its own. Nothing else may be read from there: with no sign-in, every website this browser
  // has open could otherwise read every session.
  for (const path of ['/api/capsules', '/api/agent-config', '/api/replay/*']) {
    app.use(
      path,
      cors({
        origin: '*',
        allowMethods: ['GET', 'POST', 'OPTIONS'],
        // A gzipped upload is preflighted, and one this list leaves out fails in the
        // browser as "Failed to fetch" with nothing in the server's log.
        allowHeaders: ['content-type', 'content-encoding', 'authorization'],
      }),
    )
  }
  app.use('/b.js', cors({ origin: '*' }))

  /** Liveness. Says nothing about the data except which build is answering. */
  app.get('/health', c => c.json({ ok: true, uptime: Math.round(process.uptime()), build: build() }))
  /** Whether it can take a session right now: the database and the recordings both answer. */
  app.get('/health/ready', async c => {
    try {
      await services.store.ready()
      return c.json({ ok: true })
    } catch (error) {
      console.error('[playbug] not ready:', error)
      return c.json({ ok: false }, 503)
    }
  })

  app.get('/b.js', c => {
    c.header('content-type', 'text/javascript; charset=utf-8')
    c.header('cache-control', 'no-store')
    return c.body(readFileSync(options.agentPath, 'utf8'))
  })

  app.use('/api/*', identify(services.people, services.projects, publicUrl))
  app.route('/api', apiRoutes(options))
  // A machine asked, so it gets an answer it can read rather than the dashboard's HTML.
  app.all('/api/*', c => c.json({ error: `No API route for ${c.req.method} ${c.req.path}` }, 404))

  if (options.dashboardDir) serveDashboard(app, options.dashboardDir, publicUrl)
  return app
}

function serveDashboard(app: Hono<Env>, dir: string, publicUrl: string): void {
  const root = path.resolve(dir)
  const shared = new URL(publicUrl)
  // The path a proxy puts in front of the public address. The dashboard's assets are relative,
  // so this tag is what makes them resolve from `/playbug/c/abc` as well as from `/playbug/`, and
  // the dashboard reads it back for its API calls and its router. On this machine there is no
  // proxy, and no path.
  const mountOf = (host?: string): string => (host === shared.host ? shared.pathname.replace(/\/*$/, '/') : '/')
  /** Read fresh: the file is small and rebuilt often. */
  const indexHtml = (host?: string): string => {
    const html = readFileSync(path.join(root, 'index.html'), 'utf8')
    return html.includes('<base ') ? html : html.replace('<head>', `<head><base href="${mountOf(host)}">`)
  }

  app.get('*', c => {
    let requested: string
    try {
      requested = decodeURIComponent(new URL(c.req.url).pathname).replace(/^\/+/, '')
    } catch {
      return c.notFound()
    }
    const resolved = path.resolve(root, requested)
    // Resolved first, then checked: `%2e%2e%2f` only shows itself after decoding.
    if (requested && resolved.startsWith(root + path.sep)) {
      try {
        const file = readFileSync(resolved)
        c.header('content-type', MIME[path.extname(resolved)] ?? 'application/octet-stream')
        // Only /assets/* has a content hash in its name, so only it may be kept for ever.
        c.header('cache-control', requested.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache')
        return c.body(file)
      } catch {
        // A missing chunk stays a 404. HTML where the browser expects a script is a
        // parse error that names nothing. Anything else is a page of the dashboard.
        if (requested.startsWith('assets/')) return c.notFound()
      }
    }
    return c.html(indexHtml(c.req.header('host')))
  })
}
