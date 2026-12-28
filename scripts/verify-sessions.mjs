/**
 * Turns bug reports into regression tests without anyone writing one.
 *
 * Every session tagged `verify` in the dashboard is replayed against your dev
 * server, headlessly, with its recorded API responses served back to the app.
 * If the errors it recorded no longer happen, the bug is fixed. If they do, it
 * is not — and you found out in seconds rather than by reproducing it by hand.
 *
 *     pnpm verify:sessions
 *     pnpm verify:sessions -- --dev-server http://localhost:3000
 *     pnpm verify:sessions -- --id abc123           # one session, tagged or not
 *
 * On the computer Playbug runs on it needs nothing. For somebody else's Playbug, say which and who
 * you are: --server http://192.168.1.20:4477 --name "Sara"
 *
 * A session only says "fixed" when the replay actually served responses and none
 * of the recorded errors came back. Anything else is reported as inconclusive
 * rather than green: replay that matched nothing is not evidence of anything.
 */
// The built output, like every other script here: this is a dev tool that runs
// after `pnpm build`, and a workspace edge from the repo root buys nothing.
import { normaliseError, VERIFY_TAG } from '../packages/core/dist/index.js'
import { findChrome, launch, wait } from './lib/cdp.mjs'

const flag = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`)
  return at === -1 ? fallback : process.argv[at + 1]
}

const SERVER = flag('server', process.env.PLAYBUG_URL ?? 'http://localhost:4477').replace(/\/$/, '')
const ONLY = flag('id', null)

const NAME = flag('name', '')

const api = async (url, body) => {
  const response = await fetch(`${SERVER}${url}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(NAME ? { 'x-playbug-name': encodeURIComponent(NAME) } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body && JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`${url} → ${response.status}`)
  return response.json()
}

const { user } = await api('/api/me')
if (!user) {
  console.error(
    'That Playbug does not know you. Open it once in a browser and say your name, then pass the same one with --name.',
  )
  process.exit(1)
}
const only = flag('dev-server', null)
/** Each project's app runs somewhere else, and this person has said where on their profile. */
const devServerOf = capsule =>
  (only ?? user.prefs.devServers[capsule.projectId] ?? 'http://localhost:5173').replace(/\/$/, '')

const listed = ONLY
  ? [await api(`/api/capsules/${ONLY}`)]
  : (await api('/api/capsules?limit=200&status=open,reopened,triaged,in_progress,fixed,verified')).capsules.filter(
      capsule => capsule.tags.includes(VERIFY_TAG),
    )

if (!listed.length) {
  console.log(
    `\n  Nothing to verify. Open a session in the dashboard and choose "Include in\n  regression runs" to tag it \`${VERIFY_TAG}\`.\n`,
  )
  process.exit(0)
}

const binary = findChrome()
if (!binary) {
  console.error(
    'No Chrome found. Install one with `npx @puppeteer/browsers install chrome@stable`, or set CHROME_PATH.',
  )
  process.exit(1)
}

console.log(`\n  Replaying ${listed.length} session${listed.length === 1 ? '' : 's'}\n`)

const browser = await launch(binary)
const results = []

for (const summary of listed) {
  // The summary has no logs; the errors to look for live on the full capsule.
  const capsule = summary.logs ? summary : await api(`/api/capsules/${summary.id}`)
  const recorded = new Set(capsule.logs.filter(log => log.level === 'error').map(log => normaliseError(log.text)))
  const { token } = await api(`/api/capsules/${capsule.id}/links`, { hours: 1 })
  const url = new URL(`${devServerOf(capsule)}/${capsule.environment.route.replace(/^\//, '')}`)
  url.searchParams.set('playbug', token)

  const page = await browser.newTab(url.href)
  await page.send('Runtime.enable')
  const seen = new Set()
  const collect = message => {
    if (message.sessionId !== page.sessionId) return
    if (message.method === 'Runtime.exceptionThrown') {
      seen.add(
        normaliseError(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text),
      )
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      seen.add(normaliseError(message.params.args.map(arg => arg.value ?? arg.description ?? '').join(' ')))
    }
  }
  const stop = browser.on(collect)
  // Long enough for the app to boot and make its first requests; the replayed
  // responses are instant, so this is the app's own startup, not the network.
  await wait(4000)
  stop()

  const state = await page.evaluate('return window.__playbug?.state?.() ?? null').catch(() => null)
  const returned = [...recorded].filter(error => seen.has(error))

  let verdict
  let detail
  if (!state) {
    verdict = 'inconclusive'
    detail = 'the agent is not installed on that dev server'
  } else if (!state.replaying) {
    verdict = 'inconclusive'
    detail = 'the capsule did not arm — check the dev server can reach Playbug'
  } else if (!state.replay.served) {
    verdict = 'inconclusive'
    detail = 'replay served nothing, so nothing was actually exercised'
  } else if (returned.length) {
    verdict = 'still failing'
    detail = returned[0]
  } else if (!recorded.size) {
    verdict = 'inconclusive'
    detail = 'the session recorded no console errors, so there is nothing to check'
  } else {
    verdict = 'fixed'
    detail = `${recorded.size} recorded error${recorded.size === 1 ? '' : 's'} did not come back${
      state.replay.unmatched ? `, ${state.replay.unmatched} request(s) unmatched` : ''
    }`
  }
  results.push({ id: capsule.id, title: capsule.title, verdict, detail })
  await page.send('Runtime.disable').catch(() => {})
}

browser.close()

const mark = { fixed: 'fixed       ', 'still failing': 'STILL BROKEN', inconclusive: '?           ' }
for (const result of results) {
  console.log(`  ${mark[result.verdict]}  ${result.title}`)
  console.log(`                ${result.detail}`)
  console.log(`                ${SERVER}/c/${result.id}\n`)
}

const broken = results.filter(result => result.verdict === 'still failing').length
console.log(
  `  ${results.filter(r => r.verdict === 'fixed').length} fixed · ${broken} still failing · ${
    results.filter(r => r.verdict === 'inconclusive').length
  } inconclusive\n`,
)
process.exit(broken ? 1 : 0)
