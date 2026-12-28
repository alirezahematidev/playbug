/**
 * Fills a Playbug instance with realistic sessions, so the dashboard can be
 * evaluated without waiting for QA to file twenty bugs.
 *
 *     node scripts/seed-sessions.mjs [--url http://localhost:4477] [--count 12]
 *
 * Run it on the computer Playbug runs on. The sessions belong to a project of their own, so they can be deleted without touching anything real.
 */
import { parseArgs } from 'node:util'
import { makeCapsule, SEED_HOST } from './lib/capsules.mjs'

const { values } = parseArgs({ options: { url: { type: 'string' }, count: { type: 'string' } } })
const base = (values.url ?? 'http://localhost:4477').replace(/\/$/, '')

const ask = async (method, route, body) => {
  const response = await fetch(`${base}/api${route}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  })
  const answer = await response.json()
  if (!response.ok) throw new Error(`${method} ${route}: ${response.status} ${answer.error}`)
  return answer
}

const { project } = await ask('GET', `/place?url=${encodeURIComponent(`https://${SEED_HOST}/`)}`)
if (!project) {
  await ask('POST', '/projects', {
    key: 'SEED',
    name: 'Seeded shop',
    sites: [{ pattern: SEED_HOST, environment: 'staging' }],
  })
}

const count = Number(values.count ?? 12)
for (let i = 0; i < count; i++) {
  const capsule = makeCapsule(i)
  await ask('POST', '/capsules', capsule)
  // The server decides what a new session's status is, so it is moved on afterwards.
  if (capsule.status !== 'open') await ask('PATCH', `/capsules/${capsule.id}`, { status: capsule.status })
  console.log(`  + ${capsule.severity.padEnd(7)} ${capsule.title.slice(0, 62)}`)
}
console.log(`\n  ${count} sessions seeded into ${base}\n`)
