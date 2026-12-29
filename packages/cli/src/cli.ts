import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { exportAll, importJira, importSqlite, openServices, startServer } from '@playbug/server'
import {
  answers,
  claim,
  HOME,
  lockFile,
  networkAddress,
  networkName,
  openBrowser,
  placeExtension,
  secretKeyIn,
} from './local.js'

const here = path.dirname(fileURLToPath(import.meta.url))

/**
 * Where the agent and the dashboard sit. The published package puts `public/` beside `dist/`; in
 * the monorepo it may not exist yet, and the sibling package builds do. Getting this wrong does
 * not fail at startup: the server answers `/health`, and serves a 404 for the dashboard.
 */
const resolve = (...candidates: string[]): string =>
  candidates.map(candidate => path.join(here, candidate)).find(existsSync) ?? path.join(here, candidates[0] as string)

const AGENT = resolve('../public/b.js', '../../agent/dist/b.js')
const DASHBOARD = resolve('../public/dashboard', '../../dashboard/dist')
const EXTENSION = resolve('../public/extension', '../../../extension/dist')
const VERSION = (JSON.parse(readFileSync(path.join(here, '../package.json'), 'utf8')) as { version: string }).version
// The panel shows it beside its own, to tell whether the two match.
process.env.PLAYBUG_BUILD ||= VERSION

const HELP = `
  playbug — QA sends you the exact session, not a description of it

  Usage
    playbug                             start Playbug on this machine, and open it
    playbug import --sqlite <file>      bring in the sessions of a version before 2
    playbug import --jira <project>     bring in sessions attached to Jira tickets by
                                      a version before 2, once Jira is connected
    playbug export --all <folder>       write every session to a folder

  Options
    --port <n>          port to listen on                  (default: 4477)
    --dir <path>        where everything is kept           (default: ~/.playbug-cache)
    --share             let people on your network report to this Playbug
    --no-open           do not open the browser
    --host <addr>       interface to bind                  (default: 127.0.0.1)
    --public-url <url>  the address people open            (default: http://localhost:<port>)
    --version, --help

  Environment
    PLAYBUG_PORT, PLAYBUG_HOST, PLAYBUG_DIR, PLAYBUG_PUBLIC_URL
                        the same as the options
`

const { values, positionals } = (() => {
  try {
    return parseArgs({
      allowPositionals: true,
      options: {
        port: { type: 'string' },
        host: { type: 'string' },
        dir: { type: 'string' },
        'public-url': { type: 'string' },
        sqlite: { type: 'string' },
        jira: { type: 'string' },
        all: { type: 'boolean', default: false },
        share: { type: 'boolean', default: false },
        'no-open': { type: 'boolean', default: false },
        version: { type: 'boolean', short: 'v', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    })
  } catch (failure) {
    console.error(`\n  ${(failure as Error).message}\n${HELP}`)
    process.exit(1)
  }
})()

const command = positionals[0] ?? 'start'
if (values.version) {
  console.log(VERSION)
  process.exit(0)
}
if (values.help || !['start', 'import', 'export'].includes(command)) {
  console.log(HELP)
  process.exit(values.help ? 0 : 1)
}

/** Says what is wrong and stops. A stack trace here names this file, never the cause. */
function refuse(title: string, detail: string): never {
  console.error(`\n  ${title}\n\n${detail.replace(/^/gm, '  ')}\n`)
  process.exit(1)
}

/**
 * Nothing is read from the folder somebody happens to be in. That is usually a project with a
 * .env of its own, and what is in there belongs to their app.
 */
const dir = path.resolve(values.dir ?? process.env.PLAYBUG_DIR ?? HOME)

const secretKey = (() => {
  // Said here, while the path is still in hand: otherwise a read-only or wrong-owner folder
  // surfaces from whichever write happens to run first, naming neither.
  try {
    // Recordings hold what an app really answered, so other people on this machine stay out.
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const probe = path.join(dir, '.write-probe')
    writeFileSync(probe, '')
    rmSync(probe, { force: true })
  } catch (failure) {
    refuse(
      `Cannot write to ${dir}`,
      `${(failure as NodeJS.ErrnoException).code ?? 'Error'}: sessions are kept there. Choose another folder with --dir.`,
    )
  }
  try {
    return secretKeyIn(dir)
  } catch (failure) {
    return refuse('The key does not work', (failure as Error).message)
  }
})()

const port = Number(values.port ?? process.env.PLAYBUG_PORT ?? 4477)
if (!Number.isInteger(port) || port < 1 || port > 65_535) refuse('That is not a port', `--port ${values.port ?? port}`)
const host = values.host ?? process.env.PLAYBUG_HOST ?? (values.share ? '0.0.0.0' : '127.0.0.1')

/** What other people type. Tickets and replay links are built from it. */
const publicUrl = ((): string | undefined => {
  const named = values['public-url'] ?? process.env.PLAYBUG_PUBLIC_URL
  if (named && !/^https?:$/.test(URL.parse(named)?.protocol ?? '')) {
    refuse('That is not an address', `${named} is not an http:// or https:// address.`)
  }
  if (command !== 'start' || !values.share || named) return named
  const address = networkAddress()
  if (address) return `http://${address}:${port}`
  return refuse(
    'There is no network to share on',
    'This machine has no address other people could open. Join a network, or name an address with --public-url.',
  )
})()

/**
 * The same by name. Only shown, and never what links are built from: a ticket has to open where
 * the name does not, and by name the owner's own browser is not known to be here.
 */
const namedUrl = ((): string | null => {
  if (command !== 'start' || !values.share || values['public-url'] || process.env.PLAYBUG_PUBLIC_URL) return null
  const name = networkName()
  return name && `http://${name}:${port}`
})()

/** Where a browser on this machine reaches it. By this address, and only from here, it is the owner's. */
const nearby = `http://${['127.0.0.1', '0.0.0.0', '::', '::1'].includes(host) ? 'localhost' : host.includes(':') ? `[${host}]` : host}:${port}`

/** Opens the dashboard, where there is a browser to open it in. */
async function show(url: string): Promise<void> {
  const wanted = !values['no-open'] && process.stdout.isTTY && !process.env.CI
  if (wanted && (await openBrowser(url))) console.log('  It is opening in your browser.\n')
}

const running = claim(dir, { url: nearby, shared: publicUrl ?? null })
if (running) {
  if (command !== 'start') {
    refuse('Playbug is running on that folder', `Stop it first (process ${running.pid}), then run this again.`)
  }
  if (!(await answers(running.url, 15_000))) {
    refuse(
      'Playbug does not answer',
      `Process ${running.pid} has ${dir}, and nothing answers at ${running.url}.
Stop that process, or delete ${lockFile(dir)} if it is not Playbug.`,
    )
  }
  if (values.share && !running.shared) {
    refuse('Playbug is running, and is not shared', `Stop it first (process ${running.pid}), then run playbug --share.`)
  }
  console.log(`\n  Playbug is already running at ${running.url}\n`)
  await show(running.url)
  process.exit(0)
}

const unreachable = (failure: unknown): never => {
  if ((failure as NodeJS.ErrnoException).code === 'EADDRINUSE') {
    refuse(
      `Port ${port} is taken`,
      `Something else is listening there. Stop it, or use another one: playbug --port ${port + 1}
The extension then needs the new address: in its panel, open Settings and type it under Which Playbug.`,
    )
  }
  return refuse(
    'Playbug could not start',
    `Everything is kept in ${dir}\n\n${(failure as Error).message || String(failure)}`,
  )
}

if (command === 'import' || command === 'export') await tool()
else await run()

/** Import and export: open the storage, do one thing, say what happened, stop. */
async function tool(): Promise<void> {
  const services = await openServices({ dir, secretKey, publicUrl, port }).catch(unreachable)
  let failures = 0
  const list = (failed: string[]) => {
    failures += failed.length
    for (const line of failed) console.error(`  failed  ${line}`)
  }
  try {
    if (command === 'export') {
      const target = positionals[1]
      if (!values.all || !target) refuse('Where to?', 'playbug export --all <folder>')
      const { sessions, failed } = await exportAll(services, path.resolve(target))
      list(failed)
      console.log(`\n  ${sessions} sessions written to ${path.resolve(target)}\n`)
    } else if (values.sqlite) {
      const result = await importSqlite(services, path.resolve(values.sqlite))
      list(result.failed.map(({ id, reason }) => `${id}: ${reason}`))
      const { total, unplaced } = await services.store.stats()
      console.log(`
  ${result.found} sessions in the file
  ${result.imported} imported, with ${result.comments} comments
  ${result.skipped} were already here
  ${result.failed.length} failed

  ${total} sessions are here now.${
    unplaced ? ` ${unplaced} belong to no project yet: add their sites to a project and they join it.` : ''
  }
  ${path.resolve(values.sqlite)} was not changed.
`)
    } else if (values.jira) {
      const result = await importJira(services, values.jira.toUpperCase(), line => console.log(`  ${line}`))
      list(result.failed.map(({ key, reason }) => `${key}: ${reason}`))
      console.log(`
  ${result.tickets} tickets carry a session, and ${result.without} have the label and no recording
  ${result.imported} imported, ${result.skipped} were already here, ${result.failed.length} failed
`)
    } else {
      refuse('Import what?', 'playbug import --sqlite <file>, or playbug import --jira <project>')
    }
  } catch (failure) {
    refuse(`The ${command} stopped`, (failure as Error).message)
  } finally {
    await services.sql.close()
  }
  process.exit(failures ? 1 : 0)
}

async function run(): Promise<void> {
  const extensionDir = path.join(dir, 'extension')
  const extension = (() => {
    try {
      return placeExtension(EXTENSION, extensionDir)
    } catch (failure) {
      // Playbug works without it, and Settings → Install offers the download instead.
      console.warn(`  the extension could not be copied to ${extensionDir}: ${(failure as Error).message}`)
      return null
    }
  })()
  const server = await startServer({
    port,
    host,
    dir,
    secretKey,
    publicUrl,
    namedUrl,
    agentPath: AGENT,
    dashboardDir: DASHBOARD,
    extensionDir: extension && extensionDir,
  }).catch(unreachable)

  const { total, open } = await server.services.store.stats()
  console.log(`
  ◉ playbug ${VERSION}

  dashboard   ${nearby}
  sessions    ${total} stored, ${open} need triage
  kept in     ${dir}${extension ? `\n  extension   ${extensionDir}` : ''}
`)
  if (extension?.updated) {
    console.log(`  The extension is now ${extension.updated}. Press reload on its card in chrome://extensions.\n`)
  }
  await show(nearby)
  if (publicUrl) {
    console.log(`  Other people reach it at ${
      namedUrl
        ? `${namedUrl}
  or, if that does not open, ${publicUrl}`
        : publicUrl
    }
  They put that address in their Playbug extension, and say their name.

  Nobody signs in, so everybody who can open that address can read every session here${publicUrl.startsWith('http:') ? ',\n  and nothing on the way is encrypted' : ''}. Share only on a network you trust.
`)
  } else if (!['localhost', '127.0.0.1', '::1'].includes(host)) {
    console.log(`  Listening on ${host}. Nobody signs in, so everybody who can reach it can read every session here.
`)
  }
  console.log('  Playbug runs until you press Ctrl+C.\n')
  // The database version 1 kept, when this was called Koala. An empty inbox beside it reads as
  // everything having been lost.
  const old = path.join(dir, 'koala.db')
  if (!total && existsSync(old)) {
    console.warn(`  ${old} holds sessions from an earlier version. Stop this server, then:

    playbug import${dir === HOME ? '' : ` --dir ${dir}`} --sqlite ${old}
`)
  }

  let closing = false
  // SIGHUP is the terminal window being closed.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => {
      if (closing) return
      closing = true
      // Nobody is left to read it once the window is gone, and writing to it throws.
      if (signal !== 'SIGHUP') console.log('\n  draining…')
      // In-flight requests finish and the database closes, so a restart cannot cut a
      // session short mid-write.
      void server.close().then(() => process.exit(0))
      setTimeout(() => process.exit(0), 10_000).unref()
    })
  }
}
