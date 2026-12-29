/**
 * What somebody gets from npm: packs it, installs the tarball in an empty folder, and uses it
 * with nothing of this repository in reach. Then a second person reports a bug to it.
 *
 *     pnpm build && pnpm test:package
 *
 * The tarball is left in PLAYBUG_PACK_DIR when that is set, so what is published is what was tested.
 */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { networkInterfaces, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeCapsule, SEED_HOST } from './lib/capsules.mjs'
import { freePort, stop, untilUp, wait } from './lib/cdp.mjs'

const CLI = fileURLToPath(new URL('../packages/cli/', import.meta.url))
// Resolved, because macOS keeps its temporary folder behind a link.
const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'playbug-package-')))
const home = path.join(root, 'home')
const project = path.join(root, 'their-app')
const packed = process.env.PLAYBUG_PACK_DIR ? path.resolve(process.env.PLAYBUG_PACK_DIR) : path.join(root, 'packed')
for (const dir of [home, project, packed]) mkdirSync(dir, { recursive: true })

const started = new Set()
process.once('exit', () => {
  for (const child of started) child.kill('SIGKILL')
  rmSync(root, { recursive: true, force: true })
})

const step = async (about, work) => {
  await work()
  console.log(`  ok    ${about}`)
}

let bin
/** Runs `playbug` from inside somebody's project, as a person with an empty home folder. */
function playbug(args, env = {}) {
  const outside = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('PLAYBUG_')))
  const child = spawn(process.execPath, [bin, ...args], {
    cwd: project,
    env: { ...outside, HOME: home, USERPROFILE: home, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  started.add(child)
  const run = { child, output: '' }
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => (run.output += chunk))
  run.ended = new Promise(resolve => child.once('exit', resolve))
  return run
}

/** Waits until it has said everything it says at the start. */
async function ready(run) {
  for (const end = Date.now() + 30_000; Date.now() < end; await wait(100)) {
    if (run.output.includes('Ctrl+C')) return
    if (run.child.exitCode !== null) break
  }
  throw new Error(`playbug did not start:\n${run.output}`)
}

/** `name` is somebody on another computer. Without it this is the owner, on their own. */
const call = async (base, method, route, { body, name } = {}) => {
  const response = await fetch(`${base}/api${route}`, {
    method,
    headers: {
      origin: base,
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(name === undefined ? {} : { 'x-forwarded-for': '192.0.2.7', 'x-playbug-name': encodeURIComponent(name) }),
    },
    body: body && JSON.stringify(body),
  })
  return { status: response.status, json: await response.json() }
}

await step('the package holds everything, and nothing it should not', () => {
  execFileSync('pnpm', ['pack', '--pack-destination', packed], { cwd: CLI, stdio: ['ignore', 'ignore', 'inherit'] })
  const tarball = readdirSync(packed).find(name => name.endsWith('.tgz'))
  assert.ok(tarball, 'pnpm pack made no tarball')
  const files = execFileSync('tar', ['-tzf', path.join(packed, tarball)])
    .toString()
    .split('\n')
  for (const wanted of [
    'dist/cli.js',
    'dist/vite.js',
    'dist/vite.d.ts',
    'public/b.js',
    'public/dashboard/index.html',
    'public/extension/manifest.json',
    'migrations/0001_init.sql',
    'LICENSE',
    'README.md',
  ]) {
    assert.ok(files.includes(`package/${wanted}`), `${wanted} is not in the package`)
  }
  assert.ok(
    files.some(name => /playbug-extension-.*\.zip$/.test(name)),
    'no zip for people on other computers',
  )
  const secret = files.filter(name => /\.env|\.pem$|\.key$|\.playbug|\.map$/.test(name))
  assert.deepEqual(secret, [], 'these must not be published')

  writeFileSync(path.join(root, 'package.json'), '{"private":true}')
  execFileSync('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error', path.join(packed, tarball)], {
    cwd: root,
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  bin = path.join(root, 'node_modules/playbug/dist/cli.js')
})

// Their app's own settings, in the folder they happen to be in. Port 1 answers nobody, so a
// Playbug that read any of it would not start.
writeFileSync(
  path.join(project, '.env'),
  'DATABASE_URL=postgres://app:app@127.0.0.1:1/app\nPLAYBUG_DIR=./wrong\nPLAYBUG_PORT=1\n',
)

const port = await freePort()
const url = `http://localhost:${port}`
const data = path.join(home, '.playbug-cache')

await step('playbug starts with nothing set up, and leaves the project it was run in alone', async () => {
  const run = playbug(['--port', String(port)])
  await ready(run)
  await untilUp(url)
  assert.deepEqual(readdirSync(project), ['.env'])
  assert.ok(existsSync(path.join(data, 'extension/manifest.json')), 'the extension is not where Chrome can load it')
  if (process.platform !== 'win32') assert.equal(statSync(data).mode & 0o077, 0, 'other people can read the recordings')

  const { json } = await call(url, 'GET', '/me')
  assert.equal(json.user.owner, true, 'it does not know whose it is')
  assert.equal(json.alone, true)
})

await step('it serves the dashboard, the recorder and the extension', async () => {
  assert.match(await (await fetch(`${url}/`)).text(), /<base href="\/">/)
  assert.equal((await fetch(`${url}/b.js`)).status, 200)
  const extension = await call(url, 'GET', '/extension')
  assert.equal(extension.json.folder, path.join(data, 'extension'))
  assert.equal((await fetch(`${url}/${extension.json.zip}`)).headers.get('content-type'), 'application/zip')
})

const capsule = makeCapsule(0)
await step('a second playbug opens the first one, and does not touch its files', async () => {
  const body = { key: 'SHOP', name: 'Shop', sites: [{ pattern: SEED_HOST, environment: 'local' }] }
  assert.equal((await call(url, 'POST', '/projects', { body })).status, 201)
  assert.equal((await call(url, 'POST', '/capsules', { body: capsule })).status, 201)

  const again = playbug([])
  assert.equal(await again.ended, 0)
  assert.match(again.output, /already running/)

  const exporting = playbug(['export', '--all', path.join(root, 'out')])
  assert.equal(await exporting.ended, 1)
  assert.match(exporting.output, /Stop it first/)
})

const first = [...started][0]
await stop(first)

await step('what was recorded is there after a restart, and after one that was killed', async () => {
  assert.ok(!existsSync(path.join(data, 'running.json')), 'it left its lock behind')
  const run = playbug(['--port', String(port)])
  await ready(run)
  assert.equal((await call(url, 'GET', `/capsules/${capsule.id}`)).json.title, capsule.title)
  run.child.kill('SIGKILL')
  await run.ended
  const next = playbug(['--port', String(port)])
  await ready(next)
  assert.equal((await call(url, 'GET', `/capsules/${capsule.id}`)).json.title, capsule.title)
  await stop(next.child)
})

/** Asks at `base` with another name in the address bar, as a browser that found this machine by name would. */
const callAs = (base, named, method, route, name) =>
  new Promise((resolve, reject) => {
    const { host, origin } = new URL(named)
    const headers = { host, origin, 'content-type': 'application/json', 'x-playbug-name': name }
    const asked = request(`${base}/api${route}`, { method, headers }, response => {
      let text = ''
      response.on('data', chunk => (text += chunk))
      response.on('end', () => resolve({ status: response.statusCode, json: JSON.parse(text) }))
    })
    asked.once('error', reject)
    asked.end(method === 'GET' ? undefined : '{}')
  })

const online = Object.values(networkInterfaces())
  .flat()
  .some(({ family, internal, address }) => family === 'IPv4' && !internal && !address.startsWith('169.254.'))
if (online) {
  await step('playbug --share: a bug reported on one computer is in the dashboard of another', async () => {
    const run = playbug(['--share', '--port', String(port)])
    await ready(run)
    const [, first, second] = run.output.match(/reach it at (\S+)(?:\s+or, if that does not open, (\S+))?/) ?? []
    // By name first, where this machine has one. Links go by the address, which opens everywhere.
    const address = second ?? first
    const named = second ? first : null
    const { publicUrl, namedUrl } = (await call(url, 'GET', '/me')).json
    assert.deepEqual({ publicUrl, namedUrl }, { publicUrl: address, namedUrl: named })
    assert.ok(address && !/localhost|127\./.test(address), `no address to give anybody:\n${run.output}`)

    // A has the address and nothing else: a name is asked for before anything is taken.
    const report = makeCapsule(1)
    const nameless = await call(address, 'POST', '/capsules', { name: '', body: report })
    assert.equal(nameless.json.reason, 'name', JSON.stringify(nameless))
    assert.equal((await call(address, 'POST', '/capsules', { name: 'Ana', body: report })).status, 201)
    // By name it takes the same things from the same people, and nobody is the owner.
    if (named) {
      assert.match(named, /^http:\/\/[a-z0-9-]+\.local:\d+$/)
      assert.equal((await callAs(address, named, 'PATCH', '/me', 'Omid')).json.user?.owner, false)
      assert.equal((await callAs(address, named, 'PUT', '/settings', 'Omid')).status, 403)
    }
    // B, whose Playbug it is, reads it, and it says who sent it.
    const { json: seen } = await call(url, 'GET', `/capsules/${report.id}`)
    assert.equal(seen.title, report.title)
    assert.equal(seen.reporter, 'Ana')
    // What belongs to B stays theirs.
    for (const [method, route, body] of [
      ['PUT', '/settings', {}],
      ['PUT', '/jira', {}],
      ['POST', '/projects', { key: 'X', name: 'X', sites: [] }],
      ['DELETE', `/capsules/${capsule.id}`],
    ]) {
      assert.equal((await call(address, method, route, { name: 'Ana', body })).status, 403, `${method} ${route}`)
    }
    await stop(run.child)
  })
} else console.log('  skip  playbug --share: this machine is on no network')

process.exit(0)
