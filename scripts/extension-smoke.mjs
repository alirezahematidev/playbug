/**
 * Loads extension/dist into a real Chrome and asserts the things only a real
 * Chrome can prove: that content scripts register in the MAIN world, that the
 * agent installs before the page's first request, that the panel↔page↔worker
 * message path carries a recording, and that a dragged box comes back as a crop
 * of the page rather than a picture of our own overlay.
 *
 * Run it after `pnpm build`, whenever the manifest, the background worker, the
 * content bridge or the injected agent changes:
 *
 *     node scripts/extension-smoke.mjs
 *
 * It starts its own server on a scratch directory, so sign-in, the list of sites and the
 * upload are the real ones.
 *
 * Needs Chrome for Testing — branded Google Chrome refuses `--load-extension`.
 * See scripts/lib/cdp.mjs for why it is driven over a pipe rather than a port.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer, request as ask } from 'node:http'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { findChrome, launch, wait } from './lib/cdp.mjs'
import { FROM_ELSEWHERE, startPlaybug } from './lib/playbug.mjs'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const EXTENSION = path.join(ROOT, 'extension/dist')
/** A page with no agent of its own, so anything recorded came from the extension. */
function fixture() {
  const page = `<!doctype html><meta charset="utf-8"><title>Fixture</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{font:16px system-ui;margin:0;padding:24px;background:#fff}
#box{width:300px;height:180px;background:rgb(224,74,69)}</style>
<div id="box"></div><button id="go">Load</button><button id="stream">Stream</button><button id="chunk">Chunk</button>
<!-- Tall enough that a full-page capture has to scroll and stitch. -->
<div id="tall" style="height:1800px;background:linear-gradient(#fff,#eee)"></div>
<script>
document.getElementById('go').onclick = () =>
  fetch('/api/items', { headers: { authorization: 'Bearer secret' } }).then(r => r.json())
// Replay covers fetch and XHR only; the panel has to say so while QA is still here.
document.getElementById('stream').onclick = () => new WebSocket('ws://localhost:1/live')
// An app pulling its own code through fetch. Recorded like everything else — replay
// has to serve it back — but it has no business in the panel's "Force a state" list.
document.getElementById('chunk').onclick = () => fetch('/static/chunk-abc123.js').then(r => r.text())
</script>`
  const server = createServer((request, response) => {
    if (request.url.startsWith('/api/')) {
      if (request.url === '/api/broken') {
        response.writeHead(500, { 'content-type': 'application/json' })
        return response.end('{"error":"no stock"}')
      }
      response.writeHead(200, { 'content-type': 'application/json' })
      // Answers at once and takes its time over the body, so Stop lands in the middle of it.
      if (request.url === '/api/slow') {
        response.write('{"items":')
        return setTimeout(() => response.end('[]}'), 500)
      }
      return response.end(JSON.stringify({ items: [1, 2, 3], password: 'hunter2' }))
    }
    if (request.url.startsWith('/static/')) {
      response.writeHead(200, { 'content-type': 'application/javascript' })
      return response.end('export const chunk = 1')
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(page)
  })
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, close: () => server.close() }))
  })
}

/** What this browser has under "Your name". The owner needs none, so nothing may ever show it to a page. */
const NAME = 'nobody-should-read-this'

/** Points a browser at a Playbug, and waits for the worker to have registered what that one listed. */
async function connect(worker, { serverUrl, name } = { serverUrl: playbug.url, name: NAME }) {
  // A worker can be reached before Chrome has given it its APIs.
  await until(worker, 'return Boolean(globalThis.chrome?.storage?.local)', 'the worker never got its APIs')
  await worker.evaluate(`
    await chrome.storage.local.remove(['workspace', 'connection'])
    await chrome.storage.local.set({ config: ${JSON.stringify({ serverUrl, name })} })
    return true`)
  await until(
    worker,
    `const { workspace } = await chrome.storage.local.get('workspace')
     return Boolean(workspace) && (await chrome.scripting.getRegisteredContentScripts()).length === 2`,
    'no scripts registered',
  )
}

async function until(page, expression, complaint, ms = 10_000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await page.evaluate(expression).catch(() => false)) return
    await wait(100)
  }
  throw new Error(complaint)
}

/**
 * The panel, opened as an ordinary tab: a real side panel is browser chrome and nothing
 * can drive it. Opened like that it would take itself for the page being reported on, so
 * it is told which tab is in front. `answering: false` is a listed page with no agent in
 * it, such as one that failed to load.
 */
async function openPanel(browser, worker, about, { answering = true } = {}) {
  const id = await worker.evaluate('return chrome.runtime.id')
  const tab = about
    ? await worker.evaluate(`
        // A tab just opened is still a blank one for a moment, and the panel would be told so.
        for (const end = Date.now() + 10000; Date.now() < end; await new Promise(r => setTimeout(r, 50))) {
          const [t] = await chrome.tabs.query({ url: ${JSON.stringify(`${about}/*`)} })
          if (t?.status === 'complete' && t.url.startsWith(${JSON.stringify(about)})) {
            return { id: ${answering ? 't.id' : 999999999}, url: t.url }
          }
        }
        throw new Error('no loaded tab at ' + ${JSON.stringify(about)})`)
    : null
  const panel = await browser.newTab('about:blank')
  await panel.send('Page.enable')
  if (tab) {
    await panel.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `if (globalThis.chrome?.tabs) chrome.tabs.query = async () => [${JSON.stringify(tab)}]`,
    })
  }
  await panel.send('Page.navigate', { url: `chrome-extension://${id}/sidepanel.html` })
  await until(panel, 'return document.body.innerText.trim().length > 20', 'the panel rendered nothing')
  return panel
}

const shotsAt = process.argv.indexOf('--shots')
const SHOTS = shotsAt === -1 ? null : process.argv[shotsAt + 1]
if (SHOTS) mkdirSync(SHOTS, { recursive: true })

/** What the panel looks like at the width it really has, in both themes. Only with `--shots <folder>`. */
async function picture(panel, name) {
  if (!SHOTS) return
  await panel.send('Emulation.setDeviceMetricsOverride', {
    width: 360,
    height: 780,
    deviceScaleFactor: 2,
    mobile: false,
  })
  // The panel is a background tab here, where Chrome lets a transition take its time.
  await panel.evaluate(`
    const still = document.createElement('style')
    still.textContent = '* { transition: none !important }'
    document.head.append(still)
    return true`)
  for (const theme of ['dark', 'light']) {
    await panel.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] })
    await wait(250)
    const { data } = await panel.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(path.join(SHOTS, `${name}-${theme}.png`), Buffer.from(data, 'base64'))
  }
  await panel.send('Emulation.clearDeviceMetricsOverride')
}

/** Waits for the button, the way somebody does. A disabled one is not there yet either. */
const press = async (panel, label) => {
  const find = `[...document.querySelectorAll('button:enabled')].find(b => b.textContent.trim().startsWith(${JSON.stringify(label)}))`
  await until(panel, `return Boolean(${find})`, `no "${label}" button`).catch(async error => {
    const instead = await panel.evaluate("return document.body.innerText.replace(/\\s+/g, ' ').slice(0, 400)")
    throw new Error(`${error.message}, but: ${instead}`)
  })
  await panel.evaluate(`${find}.click(); return true`)
}

const shows = (panel, text) =>
  until(
    panel,
    `return document.body.innerText.toLowerCase().includes(${JSON.stringify(text.toLowerCase())})`,
    `the panel never showed "${text}"`,
  ).catch(async error => {
    const instead = await panel.evaluate("return document.body.innerText.replace(/\\s+/g, ' ').slice(0, 300)")
    throw new Error(`${error.message}, but: ${instead}`)
  })

/** By the words on the label, which is how somebody finds it. Waits: a report takes a moment to open. */
const fill = async (panel, label, value) => {
  const find = `[...document.querySelectorAll('label')].find(l => l.textContent.trim().startsWith(${JSON.stringify(label)}))?.querySelector('input, textarea')`
  await until(panel, `return Boolean(${find})`, `no "${label}" field`).catch(async error => {
    const instead = await panel.evaluate("return document.body.innerText.replace(/\\s+/g, ' ').slice(0, 400)")
    throw new Error(`${error.message}, but: ${instead}`)
  })
  await panel.evaluate(`
    const input = ${find}
    // React listens to the native setter, not to the property it put on the element.
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, ${JSON.stringify(value)})
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return true`)
}

/** From the form to the server, the way somebody goes: a title, the check, Send. Answers with what was stored. */
async function sendReport(panel, title, look = async () => {}) {
  await shows(panel, 'New report')
  await fill(panel, 'Title', title)
  await press(panel, 'Check and send')
  await shows(panel, 'Before it’s sent')
  await look()
  await press(panel, 'Send report')
  await shows(panel, 'Report another')
  return storedAs(title)
}

/** By name, because the other browsers send to this server too. Whoever finds one deletes it. */
async function storedAs(title) {
  const found = (await playbug.ask('GET', '/capsules')).capsules.find(capsule => capsule.title === title)
  assert.ok(found, `"${title}" is not on the server`)
  const stored = await playbug.ask('GET', `/capsules/${found.id}`)
  await playbug.ask('DELETE', `/capsules/${found.id}`)
  return stored
}

/** The recording out of the page and into a report, over the port the panel uses. */
const PACK = `
  const had = __packed.length
  __port.postMessage({ type: 'pack' })
  for (let i = 0; i < 100 && __packed.length === had; i++) await new Promise(r => setTimeout(r, 100))
  return __packed[had] ?? null`

const connectTo = (worker, site) =>
  worker.evaluate(`
    const [t] = await chrome.tabs.query({ url: ${JSON.stringify(`${site}/*`)}, active: true })
    globalThis.__packed = []
    globalThis.__port = chrome.tabs.connect(t.id, { name: 'playbug' })
    __port.onMessage.addListener(m => (m.type === 'packed' || m.type === 'packFailed') && __packed.push(m))
    return true`)

const checks = []
const check = (name, fn) => checks.push([name, fn])

check('the service worker starts and is ours', async ({ worker }) => {
  assert.equal(await worker.evaluate('return chrome.runtime.getManifest().name'), 'Playbug')
})

check('content scripts register for the listed sites and nothing else', async ({ worker }) => {
  const scripts = await worker.evaluate(
    'return (await chrome.scripting.getRegisteredContentScripts()).map(s => ({ id: s.id, world: s.world, runAt: s.runAt, matches: s.matches }))',
  )
  assert.deepEqual(
    scripts.map(({ id, world, runAt }) => ({ id, world, runAt })),
    [
      { id: 'playbug-agent', world: 'MAIN', runAt: 'document_start' },
      { id: 'playbug-bridge', world: 'ISOLATED', runAt: 'document_start' },
    ],
  )
  for (const { matches } of scripts) {
    // The site another check enables may already be here: the lanes share one server.
    assert.deepEqual(matches.filter(match => !match.includes('enable.localhost')).sort(), [
      'http://127.0.0.1/*',
      'http://localhost/*',
      'https://127.0.0.1/*',
      'https://localhost/*',
    ])
  }
})

check(
  'a listed site gets the agent, an unlisted one does not, and no page is told who this is',
  async ({ browser, origin }) => {
    const listed = await browser.newTab(`${origin}/`)
    await wait(1200)
    assert.equal(await listed.evaluate('return typeof window.__playbug'), 'object')

    // The whole document and everything reachable from `window`, because "we do not send it"
    // is a claim about code and this is the page's own view of it.
    const found = await listed.evaluate(`
    const name = ${JSON.stringify(NAME)}
    if (document.documentElement.outerHTML.includes(name)) return 'the DOM'
    const seen = new Set()
    const queue = [[window, 'window']]
    while (queue.length && seen.size < 60000) {
      const [value, at] = queue.shift()
      if (typeof value === 'string' && value.includes(name)) return at
      if ((typeof value !== 'object' && typeof value !== 'function') || value === null || seen.has(value)) continue
      seen.add(value)
      for (const key of Reflect.ownKeys(value)) {
        try { queue.push([value[key], at + '.' + String(key)]) } catch {}
      }
      if (value instanceof Map || value instanceof Set) queue.push([[...value], at + '[…]'])
    }
    return null`)
    assert.equal(found, null, `the name is readable from ${found}`)

    const unlisted = await browser.newTab(`${origin.replace('localhost', 'unlisted.localhost')}/`)
    await wait(1200)
    assert.equal(await unlisted.evaluate('return typeof window.__playbug'), 'undefined')
    assert.equal(await unlisted.evaluate('return document.documentElement.dataset.playbugServer ?? null'), null)
  },
)

/**
 * The page and the agent share a world, so a script on a listed site can post any message
 * the agent can. None of them may start a recording across somebody's tabs, read back what
 * other tabs recorded, or file a session under this person's name.
 */
check('a page cannot drive the extension by forging messages', async ({ browser, worker, origin }) => {
  const tab = await browser.newTab(`${origin}/`)
  await wait(1200)
  const answer = await tab.evaluate(`
    const say = message => window.postMessage({ source: 'playbug-agent', ...message }, '*')
    const heard = new Promise(resolve => {
      addEventListener('message', event => { if (event.data?.type === 'linkResult' && event.data.id === 777) resolve(event.data) })
      setTimeout(() => resolve(null), 3000)
    })
    say({ type: 'session', session: { id: 'forged', startedAt: Date.now(), totals: {} } })
    say({ type: 'capsule', payload: JSON.stringify({ title: 'forged' }) })
    say({ type: 'link', id: 777, op: 'drain', session: 'forged' })
    return heard`)
  assert.equal(answer?.ok, false, 'reading a recording back should be refused')
  await wait(800)
  assert.equal(await worker.evaluate('return (await chrome.storage.local.get("session")).session ?? null'), null)
  // By name, not by counting: the other browsers send and delete sessions on this server too.
  const { capsules } = await playbug.ask('GET', '/capsules')
  assert.ok(!capsules.some(({ title }) => title === 'forged'), 'a forged session was filed')
})

check(
  'the owner enables a site from the panel, and the page joins without a reload',
  async ({ browser, worker, origin }) => {
    const host = origin.replace('http://localhost', 'enable.localhost')
    const tab = await browser.newTab(`http://${host}/`)
    await tab.evaluate('window.__stillHere = true; return true')
    assert.equal(await tab.evaluate('return typeof window.__playbug'), 'undefined')

    const panel = await openPanel(browser, worker, `http://${host}`)
    await shows(panel, 'Playbug is off on this site')
    await shows(panel, host)
    await press(panel, 'Turn Playbug on here')
    await until(tab, "return typeof window.__playbug === 'object'", 'the agent never reached the open page')
    assert.equal(await tab.evaluate('return window.__stillHere'), true, 'the page was reloaded')
    await shows(panel, 'Report what just happened')
    await shows(panel, 'Start recording')

    const { projects } = await playbug.ask('GET', '/projects')
    assert.ok(
      projects[0].sites.some(site => site.pattern === host),
      'the site was not saved',
    )
  },
)

check('somebody on another computer can ask for a site', async ({ browser, worker, origin }) => {
  const host = origin.replace('http://localhost', 'ask.localhost')
  await connect(worker, { serverUrl: elsewhere.url, name: 'Mina' })
  await browser.newTab(`http://${host}/`)
  const panel = await openPanel(browser, worker, `http://${host}`)
  await shows(panel, 'Playbug is off on this site')
  await press(panel, 'Ask to record this site')
  await shows(panel, 'They have been asked')
  const { requests } = await playbug.ask('GET', '/access-requests')
  assert.ok(
    requests.some(request => request.host === host),
    `no request arrived: ${JSON.stringify(requests)}`,
  )
  await connect(worker)
})

/**
 * Somebody whose Playbug is on another computer. Starts from what version 1 left behind: a Jira
 * token under the same key, which must never be sent anywhere.
 */
check('an address and a name are all it takes, and both can be changed', async ({ browser, worker }) => {
  await worker.evaluate(`
    await chrome.storage.local.remove(['workspace', 'connection'])
    await chrome.storage.local.set({ config: { serverUrl: 'http://localhost:1', token: 'a-jira-token-from-v1' } })
    return true`)
  const panel = await openPanel(browser, worker)
  await shows(panel, 'Connect to Playbug')
  await shows(panel, 'Playbug is not answering at http://localhost:1')
  await picture(panel, 'connect')
  await fill(panel, 'Address', 'nowhere')
  await press(panel, 'Connect')
  await shows(panel, 'An address starts with')
  await fill(panel, 'Address', `${elsewhere.url}/`)
  await press(panel, 'Connect')
  await shows(panel, 'What is your name?')
  assert.equal(
    await worker.evaluate('return (await chrome.scripting.getRegisteredContentScripts()).length'),
    0,
    'Playbug runs on pages for somebody who has not said who they are',
  )
  await fill(panel, 'Your name', owner.name)
  await press(panel, 'Continue')
  await shows(panel, 'Choose another')
  await picture(panel, 'name')
  await fill(panel, 'Your name', 'Dara')
  await press(panel, 'Continue')
  // The panel's own address is what it takes for the page here, and Chrome allows no
  // extension on that: past the name, which is the point.
  await shows(panel, 'Chrome doesn’t allow this page')
  await until(worker, 'return (await chrome.scripting.getRegisteredContentScripts()).length === 2', 'not registered')

  await panel.evaluate(`document.querySelector('[aria-label$=", settings"]').click(); return true`)
  await shows(panel, 'Where Playbug records')
  await picture(panel, 'settings')
  const type = (label, value) =>
    panel.evaluate(`
      const input = document.querySelector(${JSON.stringify(`input[aria-label="${label}"]`)})
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)})
      input.dispatchEvent(new Event('input', { bubbles: true }))
      return true`)
  await type('Your name', 'دارا')
  await press(panel, 'Save')
  await until(
    worker,
    `return (await chrome.storage.local.get('workspace')).workspace?.user.name === 'دارا'`,
    'the new name never arrived',
  )
  const names = (await playbug.ask('GET', '/users')).users.map(({ name }) => name)
  assert.ok(names.includes('دارا') && !names.includes('Dara'), `renaming made another person: ${names}`)
  assert.deepEqual(elsewhere.credentials, [], 'a token was sent')

  await type('Playbug address', playbug.url)
  await press(panel, 'Use this one')
  await until(
    worker,
    `return (await chrome.storage.local.get('workspace')).workspace?.user.owner === true`,
    'the owner was not recognised on their own computer',
  )
  await connect(worker)
})

check('the panel port carries a recording, redacted', async ({ browser, worker, origin }) => {
  const tab = await browser.newTab(`${origin}/`)
  await wait(1200)
  await worker.evaluate(`
    globalThis.__log = []
    const [t] = await chrome.tabs.query({ url: ${JSON.stringify(`${origin}/*`)}, active: true })
    globalThis.__tabId = t.id
    globalThis.connect = () => {
      const p = chrome.tabs.connect(t.id, { name: 'playbug' })
      p.onMessage.addListener(m => __log.push(m))
      p.onDisconnect.addListener(() => { void chrome.runtime.lastError; __log.push({ type: 'disconnected' }) })
      return p
    }
    globalThis.__port = connect()
    return true`)
  await wait(600)

  await worker.evaluate("__port.postMessage({ type: 'start' }); return true")
  await wait(300)
  await tab.evaluate("document.getElementById('go').click(); return true")
  await wait(900)
  await tab.evaluate("document.getElementById('stream').click(); return true")
  await wait(400)
  await tab.evaluate("document.getElementById('chunk').click(); return true")
  await wait(600)
  await worker.evaluate("__port.postMessage({ type: 'stop' }); return true")
  await wait(500)

  const state = await worker.evaluate("return __log.filter(m => m.type === 'state').at(-1).state")
  assert.equal(state.recording, false)
  assert.ok(state.exchanges >= 1, 'the fetch should have been recorded')
  assert.ok(state.redacted.includes('authorization'), 'the bearer header should have been stripped')
  // The socket never connects, so what the panel must show is a connection that
  // errored — not silence, and not the old "replay will not cover this" note.
  assert.equal(state.streams, 1, 'the panel should be told the page opened a stream')
  // "Force a state" is a list somebody picks their own endpoint out of, so the
  // chunk the app pulled through `fetch` is recorded and not offered.
  const keys = state.endpoints.map(endpoint => endpoint.key)
  assert.ok(keys.includes('GET /api/items'), `the API call should be offered for forcing, got ${JSON.stringify(keys)}`)
  assert.ok(
    !keys.some(key => key.includes('/static/chunk')),
    `a static asset should not be in the force list, got ${JSON.stringify(keys)}`,
  )
  return tab
})

/**
 * The recording follows QA out of the tab it started in.
 *
 * This is the check the whole session-in-the-worker design exists for, and it is
 * deliberately run across two *origins* — localhost and 127.0.0.1 on the same
 * server — because that is the case no amount of page-side storage can reach:
 * `sessionStorage` and IndexedDB both stop at the origin boundary, so before this
 * the recording ended there, silently, and the capsule was whatever the first page
 * happened to still be holding.
 *
 * What is asserted is the second tab's own state: it is recording, its clock is
 * the first tab's clock rather than a new one, and its request count includes the
 * call made in the other tab on the other origin. That last number can only have
 * come back out of the service worker.
 */
check('a recording follows QA into another tab, on another origin', async ({ browser, worker, origin }) => {
  const other = origin.replace('localhost', '127.0.0.1')
  const first = await browser.newTab(`${origin}/`)
  await wait(1200)

  await worker.evaluate(`
    globalThis.__a = []
    const [t] = await chrome.tabs.query({ url: ${JSON.stringify(`${origin}/*`)}, active: true })
    globalThis.__pa = chrome.tabs.connect(t.id, { name: 'playbug' })
    __pa.onMessage.addListener(m => __a.push(m))
    __pa.postMessage({ type: 'start' })
    return true`)
  await wait(400)
  await first.evaluate("document.getElementById('go').click(); return true")
  // Long enough for one flush to reach the worker: that is what the second tab
  // will be counting.
  await wait(2200)

  const live = await worker.evaluate('return (await chrome.storage.local.get("session")).session ?? null')
  assert.ok(live?.id, 'pressing Record should have put a session in the browser')
  assert.ok(
    live.totals.exchanges >= 1,
    `the first tab should have parked its request, got ${JSON.stringify(live.totals)}`,
  )

  // A second tab, on an origin the first one cannot share any storage with.
  const second = await browser.newTab(`${other}/`)
  await wait(1800)
  await second.evaluate("document.getElementById('go').click(); return true")
  await wait(1200)

  const state = await worker.evaluate(`
    globalThis.__b = []
    const [t] = await chrome.tabs.query({ url: ${JSON.stringify(`${other}/*`)}, active: true })
    globalThis.__pb = chrome.tabs.connect(t.id, { name: 'playbug' })
    __pb.onMessage.addListener(m => __b.push(m))
    __pb.postMessage({ type: 'requestState' })
    await new Promise(r => setTimeout(r, 600))
    return __b.filter(m => m.type === 'state').at(-1).state`)

  assert.equal(state.recording, true, 'the second tab should have picked the recording up on its own')
  assert.ok(
    state.elapsedMs > 2000,
    `the second tab should carry on the first tab's clock, not start a new one — got ${state.elapsedMs}ms`,
  )
  assert.ok(state.exchanges >= 2, `the second tab should count both tabs' requests, got ${state.exchanges}`)

  // Stop in the second tab ends it everywhere, which is the other half: a session
  // left running in a tab nobody is looking at keeps recording somebody's email.
  await worker.evaluate("__pb.postMessage({ type: 'stop' }); return true")
  await until(
    worker,
    'return !(await chrome.storage.local.get("session")).session',
    'Stop should have ended the session for every tab, not just this one',
  )
  // Asked until it says so: it is behind the other tab now, and Chrome lets a hidden page take its time.
  await until(
    worker,
    `__a.length = 0
     __pa.postMessage({ type: 'requestState' })
     await new Promise(r => setTimeout(r, 600))
     return __a.filter(m => m.type === 'state').at(-1)?.state.recording === false`,
    'the tab the recording started in should have stopped too',
  )
  const firstState = await worker.evaluate("return __a.filter(m => m.type === 'state').at(-1).state")
  // And it lets go of the session's counts with it. Every meter in `state()` adds
  // what the worker holds to what the page holds, so a tab that kept those numbers
  // after somebody stopped the recording in *another* tab would sit there offering
  // to file a report built out of slices the other tab has already drained — two
  // capsules and two Jira tickets for one bug. The report belongs to the tab Stop
  // was pressed in.
  assert.equal(
    firstState.exchanges + firstState.actions + firstState.domEvents,
    0,
    `a tab that did not stop the recording should not still claim it: ${JSON.stringify(firstState)}`,
  )
})

/**
 * The report QA files with a screenshot and nothing else. It used to arrive with
 * no network at all, because `fetch` cannot be patched on a page nobody asked to
 * record. The browser's own resource timeline needs no patching, so the panel
 * knows about the page's requests without a recording ever starting.
 */
check('requests are known without a recording', async ({ browser, worker, origin }) => {
  const tab = await browser.newTab(`${origin}/`)
  await wait(1200)
  await worker.evaluate(`
    globalThis.__seen = []
    const [t] = await chrome.tabs.query({ url: ${JSON.stringify(`${origin}/*`)}, active: true })
    globalThis.__sp = chrome.tabs.connect(t.id, { name: 'playbug' })
    __sp.onMessage.addListener(m => __seen.push(m))
    return true`)
  // A fetch, with no `start` anywhere in this check.
  await tab.evaluate("document.getElementById('go').click(); return true")
  await wait(900)
  await worker.evaluate("__sp.postMessage({ type: 'requestState' }); return true")
  await wait(400)

  const state = await worker.evaluate("return __seen.filter(m => m.type === 'state').at(-1).state")
  assert.equal(state.recording, false, 'nothing should have started a recording')
  assert.equal(state.exchanges, 0, 'with no recording there are no exchanges — those need the interceptor')
  assert.ok(state.observed >= 1, `the resource timeline should have seen the fetch, got ${state.observed}`)
})

check('a dragged box comes back as a crop of the page', async ({ browser, worker, origin }) => {
  const tab = await browser.newTab(`${origin}/`)
  await wait(1200)
  await worker.evaluate(`
    globalThis.__shots = []
    const [t] = await chrome.tabs.query({ url: ${JSON.stringify(`${origin}/*`)}, active: true })
    globalThis.__p = chrome.tabs.connect(t.id, { name: 'playbug' })
    __p.onMessage.addListener(m => { if (m.type === 'shot') __shots.push(m) })
    __p.postMessage({ type: 'shot' })
    return true`)
  await wait(500)
  assert.ok(
    await tab.evaluate("return [...document.documentElement.children].some(el => el.style?.zIndex === '2147483647')"),
    'the drag overlay should be up',
  )

  const mouse = (type, x, y) =>
    tab.send('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button: 'left',
      buttons: type === 'mouseReleased' ? 0 : 1,
      clickCount: 1,
      pointerType: 'mouse',
    })
  // Entirely inside the fixture's red box, which starts at (24, 24).
  await mouse('mousePressed', 40, 40)
  await mouse('mouseMoved', 200, 150)
  await mouse('mouseReleased', 200, 150)
  await wait(1500)

  const [shot] = await worker.evaluate('return __shots')
  assert.ok(shot?.shot, `expected a shot, got ${JSON.stringify(shot)}`)
  assert.equal(shot.shot.w, 160)
  assert.equal(shot.shot.h, 110)
  assert.ok(shot.shot.id, 'every shot needs an id')
  assert.ok(
    !(await tab.evaluate(
      "return [...document.documentElement.children].some(el => el.style?.zIndex === '2147483647')",
    )),
    'the overlay should be gone afterwards',
  )

  await assertIsTheBox(tab, shot.shot.image)
})

/**
 * The overlay dims the page by 35%. If it were still up when Chrome took the
 * picture, the middle of the crop would come back around (153, 54, 50) instead
 * of the box's own red.
 *
 * Near, not equal: shots are encoded as WebP at q0.9 to fit a capsule inside a
 * proxy body limit, and lossy means a channel can land a point or two out. This
 * asserted equality until it did, and read as "the overlay is in the picture".
 */
async function assertIsTheBox(tab, image) {
  const pixel = await tab.evaluate(`
    const img = new Image()
    img.src = ${JSON.stringify(image)}
    await img.decode()
    const canvas = new OffscreenCanvas(img.width, img.height)
    const context = canvas.getContext('2d')
    context.drawImage(img, 0, 0)
    const data = context.getImageData(Math.floor(img.width / 2), Math.floor(img.height / 2), 1, 1).data
    return [data[0], data[1], data[2]]`)
  const off = [224, 74, 69].map((expected, channel) => Math.abs(pixel[channel] - expected))
  assert.ok(
    Math.max(...off) <= 6,
    `the crop should be the page, not the overlay over it — got rgb(${pixel.join(', ')})`,
  )
}

/**
 * The same drag with a finger, on an emulated phone — DevTools device mode is
 * where QA reproduces most mobile bugs, so it is where they take the screenshot.
 *
 * This is a regression test for a real one: with a touch pointer the browser
 * claims the gesture as a scroll of the page under the overlay unless the
 * overlay sets `touch-action: none`. `pointerdown` arrived, nothing else did,
 * and the drag simply never happened — no error anywhere, which is this
 * product's worst failure mode.
 */
check('a finger drag captures on an emulated phone', async ({ browser, worker, origin }) => {
  const tab = await browser.newTab(`${origin}/`)
  // A Pixel-ish viewport at 3x, and a real touch pointer rather than a mouse
  // pretending: `mobile: true` is what makes Chrome route these as touch.
  await tab.send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 3,
    mobile: true,
  })
  await tab.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  await wait(1200)

  await worker.evaluate(`
    globalThis.__touchShots = []
    const [t] = await chrome.tabs.query({ url: ${JSON.stringify(`${origin}/*`)}, active: true })
    globalThis.__tp = chrome.tabs.connect(t.id, { name: 'playbug' })
    __tp.onMessage.addListener(m => { if (m.type === 'shot') __touchShots.push(m) })
    __tp.postMessage({ type: 'shot' })
    return true`)
  await wait(500)

  const touch = (type, points) => tab.send('Input.dispatchTouchEvent', { type, touchPoints: points })
  const at = (x, y) => [{ x, y, id: 1, radiusX: 5, radiusY: 5, force: 1 }]
  // Inside the fixture's red box, which starts at (24, 24) and is 300x180.
  await touch('touchStart', at(40, 40))
  // Two moves, because one is what a browser treats as the start of a scroll.
  await touch('touchMove', at(120, 90))
  await touch('touchMove', at(200, 150))
  await touch('touchEnd', [])
  await wait(1500)

  const [shot] = await worker.evaluate('return __touchShots')
  assert.ok(shot?.shot, `a touch drag produced no screenshot: ${JSON.stringify(shot)}`)
  // The crop scales itself off the captured image rather than off
  // devicePixelRatio, which is what makes it right under emulation as well: the
  // page lays out at the device width, so the box is the box.
  assert.equal(shot.shot.w, 160)
  assert.equal(shot.shot.h, 110)
  await assertIsTheBox(tab, shot.shot.image)

  await tab.send('Emulation.clearDeviceMetricsOverride')
})

check('the port survives a navigation and reconnects', async ({ browser, worker, origin }) => {
  const tab = await browser.newTab(`${origin}/`)
  await wait(1200)
  await worker.evaluate(`
    __log = []
    const [t] = await chrome.tabs.query({ url: ${JSON.stringify(`${origin}/*`)}, active: true })
    globalThis.__tabId = t.id
    globalThis.connect = () => {
      const p = chrome.tabs.connect(t.id, { name: 'playbug' })
      p.onMessage.addListener(m => __log.push(m.type))
      p.onDisconnect.addListener(() => { void chrome.runtime.lastError; __log.push('disconnected') })
      return p
    }
    globalThis.__updates = []
    chrome.tabs.onUpdated.addListener((id, change) => { if (change.status === 'complete') __updates.push(id) })
    globalThis.__port = connect()
    return true`)
  await wait(600)

  await tab.send('Page.enable')
  await tab.send('Page.navigate', { url: `${origin}/?again` })
  await wait(2000)
  assert.ok((await worker.evaluate('return __log')).includes('disconnected'), 'the port should die with the document')
  assert.ok(
    await worker.evaluate('return __updates.includes(__tabId)'),
    'onUpdated should fire, which is what reconnects',
  )

  await worker.evaluate('__log.length = 0; __port = connect(); return true')
  await wait(800)
  assert.ok((await worker.evaluate('return __log')).includes('state'), 'reconnecting should resume state')
})

/**
 * The whole scrollable page. `captureVisibleTab` photographs the viewport and
 * nothing else, so this scrolls the page and composes the slices — and has to
 * put the page back where QA left it.
 */
check('a full-page capture scrolls, stitches, and restores the scroll', async ({ browser, worker, origin }) => {
  const tab = await browser.newTab(`${origin}/`)
  await wait(1200)
  await tab.evaluate('window.scrollTo(0, 300); return true')

  const answer = await worker.evaluate(`
    const [t] = await chrome.tabs.query({ url: ${JSON.stringify(`${origin}/*`)}, active: true })
    const p = chrome.tabs.connect(t.id, { name: 'playbug' })
    const shot = await new Promise(resolve => {
      p.onMessage.addListener(m => { if (m.type === 'shot') resolve(m) })
      p.postMessage({ type: 'fullShot' })
      setTimeout(() => resolve(null), 20000)
    })
    return shot`)

  assert.ok(answer?.shot, `the full-page capture failed: ${JSON.stringify(answer)}`)
  const height = await tab.evaluate('return window.innerHeight')
  // Taller than one viewport is the whole point; equal to it means the stitch
  // quietly captured the visible area and called it the page.
  assert.ok(
    answer.shot.h > height,
    `the stitched shot is ${answer.shot.h}px for a ${height}px viewport — it did not scroll`,
  )
  assert.ok(answer.shot.image.startsWith('data:image/'), 'the shot should be an image data URL')
  // Someone is mid-bug-report on this page. Where they were is where they stay.
  assert.equal(await tab.evaluate('return window.scrollY'), 300, 'the page was left somewhere else afterwards')
})

/**
 * The markup editor, opened over the page rather than in the 360px panel.
 *
 * An iframe of an extension page, so the editor is the panel's own component at a
 * size somebody can aim at, and the page's CSS cannot reach into it. Driven here
 * end to end: the panel asks, the frame appears in the *page*, and what it sends
 * back replaces the screenshot it was given.
 */
check('a screenshot can be marked up over the page', async ({ browser, worker, origin }) => {
  const tab = await browser.newTab(`${origin}/`)
  await wait(1200)

  const opened = await worker.evaluate(`
    const [t] = await chrome.tabs.query({ url: ${JSON.stringify(`${origin}/*`)}, active: true })
    globalThis.__ep = chrome.tabs.connect(t.id, { name: 'playbug' })
    globalThis.__edited = []
    __ep.onMessage.addListener(m => { if (m.type === 'shot') __edited.push(m) })
    // A 4x4 PNG, the same one the paste check uses.
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAADklEQVR4nGNwQAIMxHEAOEMMAfoZu1cAAAAASUVORK5CYII='
    __ep.postMessage({ type: 'edit', shot: { id: 'e1', t: 0, w: 4, h: 4, image: 'data:image/png;base64,' + png } })
    return true`)
  assert.ok(opened)
  await wait(2500)

  // The frame is in the page, over the app, and it is ours.
  const frame = await tab.evaluate(
    "return [...document.querySelectorAll('iframe')].map(f => f.src).find(src => src.includes('editor.html')) ?? null",
  )
  assert.ok(frame, 'no editor iframe was injected into the page')

  // The frame is an extension page and out-of-process, so it is driven as its own
  // target rather than through the page that hosts it.
  const editor = await browser.find('editor.html')
  const showing = await editor.evaluate("return document.body.innerText.replace(/\\s+/g, ' ')")
  assert.match(showing, /mark it up/i, `the editor frame rendered nothing: ${showing.slice(0, 120)}`)

  // Cancelling answers too — the panel waits for a reply and would otherwise sit
  // on "opened in the page" forever.
  await press(editor, 'Cancel')
  await wait(900)

  const answered = await worker.evaluate('return __edited')
  assert.equal(answered.length, 1, `the editor did not answer the panel: ${JSON.stringify(answered)}`)
  assert.equal(answered[0].shot, undefined, 'a cancelled edit must not come back with a picture')
  assert.ok(
    !(await tab.evaluate("return [...document.querySelectorAll('iframe')].some(f => f.src.includes('editor.html'))")),
    'the editor frame was left over the page after closing',
  )
})

/**
 * A screenshot taken with the OS's own tool and pasted in.
 *
 * The best region picker on any machine is the one the operating system already
 * ships — macOS ⌘⇧⌃4, Windows Win+Shift+S — and a paste event carries the image
 * with it, so this path needs no permission and no picker of ours. It also has to
 * work on a tab with no agent on it, because that is where somebody will be
 * standing when they paste.
 */
check(
  'a screenshot pasted from the OS lands in the panel, and can be marked up',
  async ({ browser, worker, origin }) => {
    await browser.newTab(`${origin}/`)
    await wait(500)
    const panel = await openPanel(browser, worker, origin, { answering: false })
    await shows(panel, 'Paste or drop a screenshot')

    // A 2x2 PNG through the clipboard, exactly as a paste delivers one.
    const pasted = await panel.evaluate(`
    // A real 4x4 PNG. The first one here was corrupt and decoded nowhere, which
    // reads exactly like the paste handler never running.
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAADklEQVR4nGNwQAIMxHEAOEMMAfoZu1cAAAAASUVORK5CYII='
    const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0))
    const transfer = new DataTransfer()
    transfer.items.add(new File([bytes], 'shot.png', { type: 'image/png' }))
    const before = document.body.innerText.replace(/\\s+/g, ' ')
    const event = new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true })
    document.dispatchEvent(event)
    await new Promise(r => setTimeout(r, 1200))
    return {
      carried: event.clipboardData ? [...event.clipboardData.items].map(i => i.kind + ':' + i.type).join(',') : 'no clipboardData',
      handled: event.defaultPrevented,
      before,
      text: document.body.innerText.replace(/\\s+/g, ' '),
      images: document.querySelectorAll('img[alt]').length,
    }`)

    // The drop target has to be on screen before any of this: a paste listener with
    // nothing saying it exists is a feature nobody finds.
    assert.match(pasted.before, /drop a screenshot/i, `no drop target on the panel: ${pasted.before.slice(0, 120)}`)

    // The crop step, which is where a pasted picture lands: already the right shape
    // usually, one click to keep, croppable if it was a whole screen.
    // Case-insensitive: the heading is uppercased in CSS, and innerText reports it
    // that way.
    assert.match(
      pasted.text,
      /crop it/i,
      `the paste did not reach the panel (carried ${pasted.carried}, handled=${pasted.handled}): ${pasted.text.slice(0, 110)}`,
    )
    assert.ok(pasted.images >= 1, 'the captured image should be previewed')

    // The same door from the other side: a file dragged in rather than pasted. The
    // pasted one is still on the crop step, so put it down first — the drop target
    // is not on screen while a capture is waiting to be kept.
    const dropped = await panel.evaluate(`
    document.querySelector('[aria-label="Discard this capture"]').click()
    await new Promise(r => setTimeout(r, 400))
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAADklEQVR4nGNwQAIMxHEAOEMMAfoZu1cAAAAASUVORK5CYII='
    const bytes = Uint8Array.from(atob(png), c => c.charCodeAt(0))
    const transfer = new DataTransfer()
    transfer.items.add(new File([bytes], 'shot.png', { type: 'image/png' }))
    document.dispatchEvent(new DragEvent('dragenter', { dataTransfer: transfer, bubbles: true }))
    // React renders on its own schedule; reading in the same tick as the dispatch
    // sees the DOM from before the event.
    await new Promise(r => setTimeout(r, 250))
    const lit = document.body.innerText.replace(/\\s+/g, ' ')
    document.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }))
    await new Promise(r => setTimeout(r, 1200))
    return { lit, text: document.body.innerText.replace(/\\s+/g, ' ') }`)

    // Holding a file over the panel has to say something, or the only feedback is
    // the cursor and people let go somewhere else.
    assert.match(dropped.lit, /drop it anywhere/i, `the drop target did not light up: ${dropped.lit.slice(0, 200)}`)
    assert.match(dropped.text, /crop it/i, `the drop did not reach the panel: ${dropped.text.slice(0, 120)}`)

    // Keep it, then mark it up: a circled total and a sentence are a different
    // report from a screenshot and a sentence, and the marks have to survive as
    // pixels — the ticket carries an image, not a list of shapes.
    const marked = await panel.evaluate(`
    const click = label => document.querySelector(\`[aria-label="\${label}"]\`)?.click()
    ;[...document.querySelectorAll('button')].find(b => /keep whole/i.test(b.textContent)).click()
    await new Promise(r => setTimeout(r, 600))
    const before = document.querySelector('img[alt^="Screenshot"]').src

    click('Mark up screenshot 1')
    await new Promise(r => setTimeout(r, 400))
    const editing = document.body.innerText.replace(/\\s+/g, ' ')
    if (!document.querySelector('img[alt="The screenshot being marked up"]')) return { editing }

    // A box dragged across the picture, in the frame the marks are measured in.
    const frame = document.querySelector('img[alt="The screenshot being marked up"]').parentElement
    const box = frame.getBoundingClientRect()
    const point = (type, x, y) => frame.dispatchEvent(new PointerEvent(type, {
      clientX: box.left + x, clientY: box.top + y, bubbles: true, pointerId: 1, isPrimary: true,
    }))
    // A tick between each: React re-renders between real pointer events, and the
    // move handler reads the drag it started from that render.
    const tick = () => new Promise(r => setTimeout(r, 60))
    point('pointerdown', 10, 10); await tick()
    point('pointermove', 60, 40); await tick()
    point('pointerup', 60, 40); await tick()

    ;[...document.querySelectorAll('button')].find(b => /^save/i.test(b.textContent.trim())).click()
    await new Promise(r => setTimeout(r, 900))
    return {
      editing, before,
      after: document.querySelector('img[alt^="Screenshot"]')?.src ?? '',
    }`)

    assert.match(marked.editing, /mark it up/i, `the editor did not open: ${marked.editing.slice(0, 120)}`)
    assert.ok(marked.after, 'the screenshot disappeared instead of coming back marked')
    assert.notEqual(marked.after, marked.before, 'saving produced the same image — the marks were not burnt in')
  },
)

check('a sign-in preset lands as cookies and localStorage', async ({ browser, worker, origin }) => {
  const tab = await browser.newTab(`${origin}/`)
  await wait(1200)
  assert.deepEqual(
    await tab.evaluate("return { token: localStorage.getItem('auth.token'), cookie: document.cookie }"),
    { token: null, cookie: '' },
    'the fixture should start signed out',
  )

  await tab.evaluate("localStorage.setItem('stale.key', 'x'); return true")

  // Written by hand under "Edit as text", so it names no site and leaves the rest of the page's storage alone.
  await worker.evaluate(`
    await chrome.storage.local.set({ presets: [{
      name: 'Boss',
      cookies: [{ name: 'session', value: 'admin-cookie' }],
      storage: { 'auth.token': 'admin-token', 'stale.key': null },
    }] })
    return true`)
  const panel = await openPanel(browser, worker, origin)
  await press(panel, 'Sign in as a test account')
  await press(panel, 'Boss')
  await until(
    tab,
    `return localStorage.getItem('auth.token') === 'admin-token' && document.cookie === 'session=admin-cookie'
      && localStorage.getItem('stale.key') === null && typeof window.__playbug === 'object'`,
    'the page is not signed in as the account that was picked',
  ).catch(async error => {
    const now = await tab.evaluate("return JSON.stringify({ ...localStorage }) + ' ' + document.cookie")
    throw new Error(
      `${error.message}. It has: ${now}. The panel: ${await panel.evaluate("return document.body.innerText.replace(/\\s+/g, ' ').slice(0, 300)")}`,
    )
  })

  // The page-world agent must not have seen it: a preset is not a command.
  assert.equal(await tab.evaluate('return window.__playbug.state().recording'), false)
  await worker.evaluate("await chrome.storage.local.remove('presets'); return true")
  await tab.evaluate("localStorage.clear(); document.cookie = 'session=; max-age=0; path=/'; return true")
})

/** Nobody who tests copies a session cookie out of DevTools. One press keeps the account, one press goes back to it. */
check('the account somebody is in can be kept and gone back to', async ({ browser, worker, origin }) => {
  const tab = await browser.newTab(`${origin}/`)
  await until(tab, "return typeof window.__playbug === 'object'", 'the page has no agent')
  const { hostname, port } = new URL(origin)
  await tab.evaluate(`localStorage.setItem('auth.token', 'admin'); document.cookie = 'who=admin; path=/'; return true`)
  const panel = await openPanel(browser, worker, origin)
  await press(panel, 'Sign in as a test account')
  await press(panel, 'Keep the account I’m in now')
  await fill(panel, 'What is this account?', 'Admin')
  await press(panel, 'Keep it')
  await until(panel, `return Boolean(document.querySelector('[aria-label="Forget Admin"]'))`, 'it was not kept')
  await picture(panel, 'accounts')

  const [kept] = await worker.evaluate("return (await chrome.storage.local.get('presets')).presets")
  assert.equal(kept.site, `${hostname}:${port}`)
  assert.ok(!('domain' in kept.cookies.find(({ name }) => name === 'who')), 'a cookie of one host was widened')

  // Somebody else now, with something of their own that must not follow them back.
  await tab.evaluate(`
    localStorage.setItem('auth.token', 'guest'); localStorage.setItem('guest.cart', '3')
    document.cookie = 'who=guest; path=/'; document.cookie = 'trial=1; path=/'; return true`)
  await press(panel, 'Admin')
  await until(
    tab,
    `return localStorage.getItem('auth.token') === 'admin' && document.cookie === 'who=admin' && localStorage.getItem('guest.cart') === null`,
    'the page is not in the account that was kept',
  )
  await worker.evaluate("await chrome.storage.local.remove('presets'); return true")
  await tab.evaluate("localStorage.clear(); document.cookie = 'who=; max-age=0; path=/'; return true").catch(() => null)
})

/**
 * The whole path, end to end, and across two origins — because the *stored
 * capsule* is the deliverable and it is the only place the merge can be checked.
 *
 * The panel can show a confident set of numbers over a capsule that arrives with
 * one tab's half of the session in it: the counts come from the worker and the
 * capsule is assembled somewhere else. So this asserts what came back off the
 * server, and asserts a request from each origin by name.
 */
check('a two-tab session uploads as one capsule', async ({ browser, worker, origin }) => {
  const other = origin.replace('localhost', '127.0.0.1')
  const tab = await browser.newTab(`${origin}/`)
  await until(tab, "return typeof window.__playbug === 'object'", 'the first tab has no agent')
  await wait(400)
  await worker.evaluate(`
    const [t] = await chrome.tabs.query({ url: ${JSON.stringify(`${origin}/*`)}, active: true })
    globalThis.__u = chrome.tabs.connect(t.id, { name: 'playbug' })
    __u.postMessage({ type: 'start' })
    return true`)
  await until(tab, 'return window.__playbug.state().recording', 'the first tab did not start recording')
  await tab.evaluate("document.getElementById('go').click(); return true")
  await wait(900)
  // The panel's Mark button, over the same port it uses. The payoff is on the
  // dashboard's replay scrubber, so the assertion is on the stored capsule: a
  // mark that never reaches the recorder looks identical in the panel.
  await worker.evaluate("__u.postMessage({ type: 'mark' }); return true")
  await wait(300)

  // And on to a second tab on a second origin, which is where QA actually goes.
  const second = await browser.newTab(`${other}/`)
  await until(second, 'return window.__playbug?.state().recording', 'the second tab did not join the recording')
  await wait(400)
  await second.evaluate("document.getElementById('go').click(); return true")
  await wait(1400)

  // The first tab is still working when Stop is pressed in the second: one request it has
  // not handed over yet, and one whose body has not finished arriving.
  await tab.evaluate("fetch('/api/last').then(r => r.text()); fetch('/api/slow').then(r => r.text()); return true")
  await wait(60)

  // Stopped and reported from the tab QA ended up in, not the one they started
  // in — that tab is still open, and it is not the one holding the panel.
  await connectTo(worker, other)
  const packed = await worker.evaluate(`
    __port.postMessage({ type: 'stop' })
    await new Promise(r => setTimeout(r, 1500))
    ${PACK}`)
  assert.equal(packed?.type, 'packed', `it did not become a report: ${JSON.stringify(packed)}`)

  // The panel was closed all this time, so the report is where one that was put off is.
  const panel = await openPanel(browser, worker, other)
  await shows(panel, 'Saved for later')
  await press(panel, 'Untitled report')
  const stored = await sendReport(panel, 'Extension smoke')
  assert.equal(stored.title, 'Extension smoke')
  assert.equal(stored.reporter, owner.name)
  assert.equal(stored.deployment, 'local')
  const urls = stored.exchanges.map(exchange => exchange.url)
  assert.ok(
    urls.some(url => url.startsWith(origin)),
    `the first tab's request is missing from the capsule: ${JSON.stringify(urls)}`,
  )
  for (const late of ['/api/last', '/api/slow']) {
    assert.equal(
      urls.filter(url => url === `${origin}${late}`).length,
      1,
      `${late} was under way in the other tab when Stop was pressed: ${JSON.stringify(urls)}`,
    )
  }
  assert.ok(
    urls.some(url => url.startsWith(other)),
    `the second tab's request is missing from the capsule: ${JSON.stringify(urls)}`,
  )
  // Both documents' DOM, in one stream, in order — the sort in `absorb` is what
  // makes a replay of this playable rather than two recordings glued together.
  assert.ok(stored.domEvents.length > 0, 'no DOM recording in a two-tab session')
  const timestamps = stored.domEvents.map(event => event.timestamp)
  assert.deepEqual(
    timestamps,
    [...timestamps].sort((a, b) => a - b),
    'the merged DOM stream is out of order',
  )
  // Every page the session passed through, in order and with its host, which is
  // the only way a reader can tell a two-site journey from a two-path one. The
  // capsule used to carry one `environment.url` — whichever page happened to build
  // it, meaning the last — and every page before it was anonymous.
  const visited = stored.actions.filter(a => a.kind === 'route').map(a => a.target)
  assert.ok(
    visited.some(url => url.startsWith(origin)),
    `the first tab's page is missing from the journey: ${JSON.stringify(visited)}`,
  )
  assert.ok(
    visited.some(url => url.startsWith(other)),
    `the second tab's page is missing from the journey: ${JSON.stringify(visited)}`,
  )
  assert.ok(
    visited.every(url => /^https?:\/\//.test(url)),
    `every route step should carry a full URL, not a bare path: ${JSON.stringify(visited)}`,
  )
  assert.deepEqual(
    stored.actions.filter(a => a.kind === 'route').map(a => a.t),
    stored.actions
      .filter(a => a.kind === 'route')
      .map(a => a.t)
      .sort((x, y) => x - y),
    'the journey is out of order',
  )

  // The mark was pressed in the first tab, and has to survive the move.
  const marks = stored.actions.filter(a => a.kind === 'note' && a.target === 'Marked by QA')
  assert.equal(
    marks.length,
    1,
    `the Mark button should land one note on the timeline: ${JSON.stringify(stored.actions)}`,
  )
})

/**
 * The recording is in the worker's database by the time it is sent. When that cannot be
 * read, a session with nothing in it uploads perfectly well, and QA finds out from the
 * developer. So it has to be refused, and still be whole when it is sent again.
 */
check('a recording that cannot be read back is not sent as an empty one', async ({ browser, worker, origin }) => {
  const tab = await browser.newTab(`${origin}/`)
  await until(tab, "return typeof window.__playbug === 'object'", 'the page has no agent')
  await wait(400)
  await connectTo(worker, origin)
  await worker.evaluate("__port.postMessage({ type: 'start' }); return true")
  await until(tab, 'return window.__playbug.state().recording', 'the recording did not start')
  await tab.evaluate("document.getElementById('go').click(); return true")
  await until(
    tab,
    'return window.__playbug.exchanges.length === 0 && window.__playbug.state().exchanges > 0',
    'not parked',
  )

  const refused = await worker.evaluate(`
    globalThis.__getAll = IDBObjectStore.prototype.getAll
    IDBObjectStore.prototype.getAll = () => { throw new Error('the disk went away') }
    __port.postMessage({ type: 'stop' })
    await new Promise(r => setTimeout(r, 300))
    ${PACK}`)
  await worker.evaluate('IDBObjectStore.prototype.getAll = __getAll; return true')
  assert.equal(refused?.type, 'packFailed', `it became a report anyway: ${JSON.stringify(refused)}`)
  assert.match(refused.error, /could not be read back/)

  const again = await worker.evaluate(PACK)
  assert.equal(again?.type, 'packed', `trying again failed: ${JSON.stringify(again)}`)
  const panel = await openPanel(browser, worker, origin)
  await press(panel, 'Untitled report')
  const stored = await sendReport(panel, 'Unreadable')
  assert.deepEqual(
    stored.exchanges.map(exchange => exchange.url),
    [`${origin}/api/items`],
  )
})

/**
 * The bug has already happened and nobody pressed Record. What the page was keeping anyway
 * is the report, and it is the first button on the panel.
 */
check('what just happened can be reported without a recording', async ({ browser, worker, origin }) => {
  const tab = await browser.newTab(`${origin}/`)
  await until(tab, "return typeof window.__playbug === 'object'", 'the page has no agent')
  // The panel is a tab here, and a page behind another tab keeps nothing of its DOM.
  const panel = await openPanel(browser, worker, origin)
  await tab.send('Page.bringToFront')
  await wait(500)
  await tab.evaluate("document.getElementById('go').click(); return true")
  await tab.evaluate("setTimeout(() => { throw new Error('the cart is undefined') }); return true")
  await wait(600)
  await shows(panel, 'Went wrong on this page')
  await picture(panel, 'ready')
  await press(panel, 'Report what just happened')
  // The words are offered from what was pressed before it broke, and nobody has to take them.
  await shows(panel, '“Load” does not work')
  await picture(panel, 'form')
  await press(panel, '“Load” does not work')
  const stored = await sendReport(panel, 'Never pressed Record', async () => {
    await picture(panel, 'review')
    // A list of calls and no answers is less than it looks like, and a developer finds out too late.
    await shows(panel, 'The answers are missing')
  })
  assert.ok(stored.domEvents.length > 0, 'the page from before the button is missing')
  assert.deepEqual(stored.exchanges, [], 'nobody recorded, so there are no exchanges')
  assert.ok(
    stored.observed.some(({ url }) => url === `${origin}/api/items`),
    `the call is not in the list: ${JSON.stringify(stored.observed)}`,
  )
  assert.ok(
    stored.logs.some(({ text }) => text.includes('the cart is undefined')),
    `the error is not in the console: ${JSON.stringify(stored.logs)}`,
  )
  assert.equal(stored.steps, '1. Open /\n2. Press “Load”', 'the steps were not written from what happened')
  assert.match(stored.actual, /^The page hit an error: .*the cart is undefined/, 'the suggestion was not taken')

  // Weeks later it is fixed, and whoever reported it has to know what to do to check.
  await picture(panel, 'sent')
  // `sendReport` took it off the server again, for the other browsers' sake.
  await playbug.ask('POST', '/capsules', { ...stored, title: 'Fixed since' })
  await playbug.ask('PATCH', `/capsules/${stored.id}`, { status: 'fixed' })
  await panel.send('Page.reload')
  await press(panel, 'Queue')
  await press(panel, 'How to check it')
  await shows(panel, '2. Press “Load”')
  await picture(panel, 'queue')
  await playbug.ask('DELETE', `/capsules/${stored.id}`)
  assert.equal(await tab.evaluate('return window.__playbug.state().recording'), false)
})

/** The same button, where there is nothing to report from. It still sends, and it says so first. */
check('an empty report says what is missing before it is sent', async ({ browser, worker, origin }) => {
  // Never in front, so nothing has recorded its DOM.
  await worker.evaluate(
    `await chrome.tabs.create({ url: ${JSON.stringify(`${origin}/`)}, active: false }); return true`,
  )
  await wait(1200)
  const panel = await openPanel(browser, worker, origin)
  await press(panel, 'Report what just happened')
  const stored = await sendReport(panel, 'Nothing in it', () => shows(panel, 'Nothing was recorded'))
  assert.deepEqual([stored.domEvents.length, stored.exchanges.length], [0, 0])
})

/**
 * "This request is the bug, and this is where it shows." Both are only worth having on the
 * stored session, and both are names for things inside it: an exchange's id, and the
 * number the recording gave an element.
 */
check(
  'the failure and the element somebody points at reach the stored session',
  async ({ browser, worker, origin }) => {
    const tab = await browser.newTab(`${origin}/`)
    await until(tab, "return typeof window.__playbug === 'object'", 'the page has no agent')
    const panel = await openPanel(browser, worker, origin)
    // The panel is a tab here, and a page behind another tab does not record its DOM.
    await tab.send('Page.bringToFront')
    await press(panel, 'Start recording')
    await until(tab, 'return window.__playbug.state().recording', 'the recording did not start')
    await tab.evaluate("fetch('/api/broken', { method: 'POST' }); return true")
    await shows(panel, 'Is one of these the bug?')
    await shows(panel, 'Sending broken')
    await panel.evaluate("document.querySelector('[role=radio]').click(); return true")
    await picture(panel, 'recording')

    await panel.evaluate(`document.querySelector('[aria-label="Point at what’s wrong"]').click(); return true`)
    await until(tab, "return Boolean(document.querySelector('[data-playbug-overlay]'))", 'nothing to point with')
    const at = { x: 60, y: 60, button: 'left', clickCount: 1 }
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await tab.send('Input.dispatchMouseEvent', { type, ...at })
    }
    await until(panel, `return Boolean(document.querySelector('[placeholder="What should it be?"]'))`, 'no mark for it')
    await press(panel, 'Stop and report')

    const stored = await sendReport(panel, 'Pointed at')
    const broken = stored.exchanges.find(({ url }) => url.endsWith('/api/broken'))
    assert.deepEqual(stored.culprit, { kind: 'request', ref: broken?.id, label: 'POST /api/broken → 500' })
    assert.equal(stored.severity, 'blocker', 'a 500 was picked as the bug and the severity was not suggested from it')
    assert.equal(stored.pointed.length, 1, `nothing was pointed at: ${JSON.stringify(stored.pointed)}`)
    const [pointed] = stored.pointed
    assert.equal(pointed.selector, '#box')
    assert.deepEqual({ w: pointed.box.w, h: pointed.box.h }, { w: 300, h: 180 })
    // The replay finds it by this number, so it has to be the recording's own.
    const nodes = JSON.stringify(stored.domEvents.find(({ type }) => type === 2))
    assert.ok(typeof pointed.nodeId === 'number', 'the element has no number in the recording')
    assert.match(nodes, new RegExp(`"id":"box"[^}]*}[^}]*"id":${pointed.nodeId}\\b`), 'the number is another element’s')
    assert.ok(
      !stored.actions.some(({ kind, target }) => kind === 'click' && target.includes('box')),
      'pointing at it was recorded as pressing it',
    )
  },
)

/** The keys Chrome was given, and what the worker does when one is pressed. */
check('the shortcuts mark, photograph and report with no panel open', async ({ browser, worker, origin }) => {
  const commands = await worker.evaluate('return chrome.commands.getAll()')
  for (const name of ['report', 'mark', 'shot']) {
    assert.ok(
      commands.find(command => command.name === name)?.shortcut,
      `${name} has no key: ${JSON.stringify(commands)}`,
    )
  }
  const tab = await browser.newTab(`${origin}/`)
  await until(tab, "return typeof window.__playbug === 'object'", 'the page has no agent')
  await wait(500)
  const fire = name =>
    worker.evaluate(`
      const [t] = await chrome.tabs.query({ url: ${JSON.stringify(`${origin}/*`)}, active: true })
      globalThis.__fired = t.id
      chrome.commands.onCommand.dispatch(${JSON.stringify(name)}, t)
      return true`)

  await fire('mark')
  await until(
    worker,
    `return ((await chrome.storage.local.get('notes')).notes ?? []).length === 1`,
    'the mark was not kept',
  )
  // The panel is closed, so the toolbar is the only thing that can say it worked.
  assert.equal(await worker.evaluate('return chrome.action.getBadgeText({ tabId: __fired })'), '⚑')

  await fire('shot')
  await until(tab, "return Boolean(document.querySelector('[data-playbug-overlay]'))", 'nothing to drag a box on')
  for (const type of ['keyDown', 'keyUp'])
    await tab.send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })

  // The panel Chrome opens for this one is not a page a script can reach, so it is one that is already open.
  const panel = await openPanel(browser, worker, origin)
  await shows(panel, 'Marked')
  await tab.send('Page.bringToFront')
  await fire('report')
  const stored = await sendReport(panel, 'From the keyboard')
  assert.equal(stored.actions.filter(({ kind, target }) => kind === 'note' && target === 'Marked by QA').length, 1)
})

/**
 * The one promise the panel makes about sending. The server is down, Chrome has stopped
 * the worker, and the panel has been closed: the report is still here, still whole, and it
 * goes the next time anything answers.
 */
check('a report outlives a server that is down and a worker that was stopped', async ({ origin }) => {
  // Its own browser, because it loses its worker, and its own way to the server, because
  // the other browsers are using that one.
  const { browser, worker } = await prepare()
  const door = await doorTo(playbug.url)
  try {
    await worker.evaluate(`
      await chrome.storage.local.set({ config: ${JSON.stringify({ serverUrl: door.url, name: NAME })} })
      return true`)
    const tab = await browser.newTab(`${origin}/`)
    await until(tab, "return typeof window.__playbug === 'object'", 'the page has no agent')
    const panel = await openPanel(browser, worker, origin)
    await tab.send('Page.bringToFront')
    await wait(500)
    await press(panel, 'Report what just happened')
    await shows(panel, 'New report')
    await fill(panel, 'Title', 'Sent while it was down')
    await press(panel, 'Check and send')
    await shows(panel, 'Before it’s sent')
    await door.shut()
    await press(panel, 'Send report')
    await shows(panel, '1 report is waiting')
    await shows(panel, 'Sent while it was down')

    const stopped = await browser.listedWorker()
    await panel.send('Target.closeTarget', { targetId: stopped.targetId }).catch(() => null)
    await until(
      { evaluate: async () => !(await browser.targets()).some(({ targetId }) => targetId === stopped.targetId) },
      '',
      'the worker would not stop',
    )
    await panel.send('Page.reload')
    await wait(500)
    await shows(panel, '1 report is waiting')

    const woken = await browser.worker()
    const waiting = await woken.evaluate(`
      const db = await new Promise((yes, no) => {
        const opening = indexedDB.open('playbug-sessions')
        opening.onsuccess = () => yes(opening.result)
        opening.onerror = () => no(opening.error)
      })
      const all = await new Promise(yes => (db.transaction('outbox').objectStore('outbox').getAll().onsuccess = e => yes(e.target.result)))
      return { sizes: all.map(({ body }) => body?.byteLength ?? body?.length ?? 0), alarm: Boolean(await chrome.alarms.get('playbug-outbox')) }`)
    assert.equal(waiting.sizes.length, 1)
    assert.ok(waiting.sizes[0] > 100, 'the recording is not in the outbox')
    assert.ok(waiting.alarm, 'nothing would wake the worker to try again')
    const { capsules } = await playbug.ask('GET', '/capsules')
    assert.ok(!capsules.some(({ title }) => title === 'Sent while it was down'), 'the server was not down')

    await door.open()
    await press(panel, 'Send now')
    await until(
      panel,
      "return !document.body.innerText.includes('report is waiting')",
      'it is still waiting with the server back',
    )
    const stored = await storedAs('Sent while it was down')
    assert.ok(stored.domEvents.length > 0, 'it arrived without the recording')
  } finally {
    browser.close()
    await door.shut()
  }
})

/** The same server at another address, which can stop answering. */
async function doorTo(target, added = {}) {
  const { hostname, port } = new URL(target)
  let at = 0
  let server
  const door = {
    /** Everything anybody sent as a credential. Nothing should. */
    credentials: [],
    open: () =>
      new Promise(resolve => {
        server = createServer((request, response) => {
          if (request.headers.authorization) door.credentials.push(request.headers.authorization)
          const onward = ask(
            {
              hostname,
              port,
              path: request.url,
              method: request.method,
              headers: { ...request.headers, ...added, host: `${hostname}:${port}` },
            },
            answer => {
              response.writeHead(answer.statusCode, answer.headers)
              answer.pipe(response)
            },
          )
          onward.on('error', () => response.destroy())
          request.pipe(onward)
        })
        server.listen(at, 'localhost', () => {
          at = server.address().port
          door.url = `http://localhost:${at}`
          resolve()
        })
      }),
    shut: () =>
      new Promise(resolve => {
        server.close(() => resolve())
        server.closeAllConnections()
      }),
  }
  await door.open()
  return door
}

const binary = findChrome()
if (!binary) {
  console.error(
    'No Chrome for Testing found. Branded Google Chrome refuses --load-extension, so this needs one:\n' +
      '  npx @puppeteer/browsers install chrome@stable\n' +
      'or point CHROME_PATH at a Chrome for Testing binary.',
  )
  process.exit(1)
}
if (!existsSync(path.join(EXTENSION, 'manifest.json'))) {
  console.error(`No built extension at ${EXTENSION}. Run \`pnpm build\` first.`)
  process.exit(1)
}

const page = await fixture()
const origin = `http://localhost:${page.port}`
const playbug = await startPlaybug()
await playbug.project(['localhost', '127.0.0.1'])
const { user: owner } = await playbug.ask('GET', '/me')
/** The way in for a browser on another computer. */
const elsewhere = await doorTo(playbug.url, FROM_ELSEWHERE)

/**
 * Several browsers, each taking the next check off one queue. Nearly all of this
 * suite is waiting for a real Chrome to settle, not computing, so one browser
 * working through it in a row took over a minute of mostly idle time.
 *
 * Each browser has its own profile, worker and storage, so the only thing a check
 * may assume is what `prepare` sets up. Within one browser checks still run one
 * at a time: they drive "the active tab", and there is only one of those.
 *
 * SMOKE_BROWSERS=1 is the old serial run, for telling a real failure from load.
 */
const LANES = Math.min(
  checks.length,
  Math.max(1, Number(process.env.SMOKE_BROWSERS) || Math.min(4, Math.floor(availableParallelism() / 2) - 1)),
)

async function prepare() {
  const browser = await launch(binary, { extension: EXTENSION })
  const worker = await browser.worker()
  await worker.send('Runtime.enable')
  await connect(worker)
  return { browser, worker }
}

/** What one check leaves behind, another would take for its own: a page, a mark, a screenshot. */
const tidy = worker =>
  worker.evaluate(`
    const left = await chrome.tabs.query({})
    await chrome.tabs.create({ url: 'about:blank' })
    await chrome.tabs.remove(left.map(tab => tab.id))
    await chrome.storage.local.remove(['session', 'notes', 'shots'])
    await chrome.storage.session.clear()
    return true`)

/** How long a check sits waiting, read off its own `wait(…)` calls. Only ever used to order the queue. */
const waiting = fn => [...fn.toString().matchAll(/wait\((\d+)\)/g)].reduce((total, [, ms]) => total + Number(ms), 0)

// `SMOKE_ONLY=pasted node scripts/extension-smoke.mjs`, for working on one of them.
const only = process.env.SMOKE_ONLY
if (only) checks.splice(0, checks.length, ...checks.filter(([name]) => name.includes(only)))

// Longest first, so no browser is left alone at the end with the slowest check.
const queue = checks.map((_, index) => index).sort((a, b) => waiting(checks[b][1]) - waiting(checks[a][1]))
const results = Array.from({ length: checks.length })
let next = 0
const lanes = await Promise.allSettled(
  Array.from({ length: LANES }, async () => {
    const { browser, worker } = await prepare()
    try {
      while (next < queue.length) {
        const index = queue[next++]
        const started = Date.now()
        try {
          await tidy(worker)
          const note = await checks[index][1]({ browser, worker, origin })
          results[index] = { ok: true, note, ms: Date.now() - started }
        } catch (error) {
          results[index] = { ok: false, error, ms: Date.now() - started }
        }
      }
    } finally {
      browser.close()
    }
  }),
)
page.close()
await elsewhere.shut()
await playbug.close()

// Printed in the order they are written, whichever browser finished first.
let failed = 0
checks.forEach(([name], index) => {
  const result = results[index]
  if (result?.ok) {
    const note = typeof result.note === 'string' ? `  (${result.note})` : ''
    console.log(`  ok    ${name}${note}  ${(result.ms / 1000).toFixed(1)}s`)
    return
  }
  failed++
  // A check no browser reached is a failure, never a gap in the list.
  const why = result ? String(result.error?.message ?? result.error) : 'never ran'
  console.log(`  FAIL  ${name}\n        ${why.split('\n').slice(0, 12).join('\n        ')}`)
})
const broken = lanes.filter(lane => lane.status === 'rejected')
for (const lane of broken) console.log(`  FAIL  a browser did not start: ${lane.reason?.message ?? lane.reason}`)

console.log(
  failed || broken.length
    ? `\n${failed} of ${checks.length} checks failed`
    : `\n${checks.length} checks passed in ${LANES} browser${LANES === 1 ? '' : 's'}`,
)
process.exit(failed || broken.length ? 1 : 0)
