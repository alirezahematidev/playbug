/**
 * A real Playbug for a script to use: the built CLI on a scratch folder, as `playbug` starts it for
 * somebody. A script on this machine is its owner, and `guest()` is anybody else.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { freePort, stop, untilUp } from './cdp.mjs'

const CLI = fileURLToPath(new URL('../../packages/cli/dist/cli.js', import.meta.url))

/** What Playbug sees of a request that came from another computer, for a script that has only this one. */
export const FROM_ELSEWHERE = { 'x-forwarded-for': '192.0.2.7' }

export async function startPlaybug({ env = {}, args = [] } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'playbug-smoke-'))
  const port = await freePort()
  const url = `http://localhost:${port}`
  const outside = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('PLAYBUG_')))
  const child = spawn(process.execPath, [CLI, '--port', String(port), '--dir', dir, ...args], {
    cwd: dir,
    env: { ...outside, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => (output += chunk))
  const close = async () => {
    await stop(child)
    rmSync(dir, { recursive: true, force: true })
  }
  process.once('exit', () => child.kill('SIGKILL'))
  try {
    await untilUp(url)
  } catch (error) {
    await close()
    throw new Error(`${error.message}\n${output}`, { cause: error })
  }

  const asker =
    (headers = {}) =>
    async (method, route, body) => {
      const response = await fetch(`${url}/api${route}`, {
        method,
        headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body && JSON.stringify(body),
      })
      const json = await response.json()
      if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${JSON.stringify(json)}`)
      return json
    }
  const ask = asker()
  return {
    url,
    dir,
    ask,
    close,
    output: () => output,
    /** Asks as somebody on another computer, who has said their name. */
    guest: async name => {
      const theirs = asker({ ...FROM_ELSEWHERE, 'x-playbug-name': encodeURIComponent(name) })
      await theirs('PATCH', '/me', {})
      return theirs
    },
    /** A project that lists these hosts, and the key its pages upload with. */
    async project(hosts, key = 'SHOP') {
      const sites = hosts.map(pattern => ({ pattern, environment: 'local' }))
      const { project } = await ask('POST', '/projects', { key, name: 'Demo shop', sites })
      return { ...project, key: (await ask('GET', `/projects/${project.id}/ingest-key`)).key }
    },
  }
}
