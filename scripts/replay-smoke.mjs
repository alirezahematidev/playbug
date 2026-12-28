/**
 * The loop the whole product rests on, run end to end with nothing stubbed:
 * record a session against a live API, kill the API, open the replay link, and
 * assert the app still renders what it rendered the first time.
 *
 *     pnpm build && pnpm test:replay
 *
 * It starts its own Playbug server on a scratch directory and serves its own
 * app, so it needs no `pnpm serve`, no `pnpm demo`, and touches nothing in the
 * repo. The app is deliberately plain: one `<script src=".../b.js">`, one fetch,
 * one list. That is the install the CLI documents, and it is the one that breaks
 * if the agent stops being a classic script.
 *
 * The assertion that matters is not "the page looks right" — it is that the
 * stored capsule *contains the exchange*, with its status and a non-empty body.
 * A refactor once left a stale reference in the capture path whose rejection went
 * unhandled: every exchange was silently dropped, nothing threw, nothing logged,
 * and sessions just arrived empty. Only counting what was stored catches that.
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { findChrome, keepPicture, launch, wait } from './lib/cdp.mjs'
import { startPlaybug } from './lib/playbug.mjs'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const CLI = path.join(ROOT, 'packages/cli/dist/cli.js')

const PRODUCTS = [
  { id: 1, name: 'Widget A', price: 1200 },
  { id: 2, name: 'Gadget C', price: 4500 },
]

/**
 * The app under test. `mode` flips the API between working and dead without
 * restarting anything, which is what "the developer's API is switched off" means.
 */
function app(serverUrl) {
  let mode = 'live'
  let key = ''
  const page = () => `<!doctype html><meta charset="utf-8"><title>Shop</title>
<script>window.__PLAYBUG__=${JSON.stringify({ server: serverUrl, build: 'smoke-1.0.0' })}</script>
<script src="${serverUrl}/b.js" data-key="${key}"></script>
<body>
<h1>Shop</h1><ul id="list"></ul><p id="error"></p><button id="reload">Reload</button>
<button id="stream">Stream</button><ul id="ticker"></ul>
<script>
  // Logged at load, long before anyone presses Record. The console hook is
  // installed eagerly and buffered precisely so this survives into the report —
  // the error that makes QA open the panel is always already in the past.
  console.warn('playbug-smoke: logged before the recording started')

  // A socket the interceptor cannot help with: it never connects. Recorded as a
  // connection that errored, and it must not take its token up with it.
  document.getElementById('stream').onclick = () => new WebSocket('ws://localhost:1/live?token=secret')

  // Server-sent events, opened by the same click so the frames land inside the
  // recording. Prices only ever arrive over this stream, never over fetch.
  document.getElementById('stream').addEventListener('click', () => {
    const events = new EventSource('/api/prices')
    const show = text => {
      const li = document.createElement('li')
      li.textContent = text
      document.getElementById('ticker').append(li)
    }
    // onmessage and addEventListener are two different paths through the
    // recorder: a named SSE event is invisible unless someone subscribed to it.
    events.onmessage = event => show(JSON.parse(event.data).name)
    events.addEventListener('sale', event => show('SALE ' + JSON.parse(event.data).name))
  })

  async function load() {
    document.getElementById('error').textContent = ''
    try {
      const response = await fetch('/api/products')
      if (!response.ok) throw new Error('HTTP ' + response.status)
      const products = await response.json()
      document.getElementById('list').innerHTML =
        products.map(p => '<li>' + p.name + '</li>').join('')
    } catch (error) {
      document.getElementById('list').innerHTML = ''
      document.getElementById('error').textContent = 'Could not load products: ' + error.message
    }
  }
  document.getElementById('reload').onclick = load
  load()
</script>`

  const server = createServer((request, response) => {
    if (request.url.startsWith('/api/prices')) {
      if (mode === 'dead') {
        response.writeHead(500)
        return response.end()
      }
      response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      response.write(`data: ${JSON.stringify({ name: 'Widget A', price: 1200 })}\n\n`)
      setTimeout(() => response.write(`event: sale\ndata: ${JSON.stringify({ name: 'Gadget C' })}\n\n`), 200)
      return
    }
    if (request.url.startsWith('/api/products')) {
      if (mode === 'dead') {
        response.writeHead(500, { 'content-type': 'application/json' })
        return response.end('{"error":"the api is down"}')
      }
      response.writeHead(200, { 'content-type': 'application/json' })
      return response.end(JSON.stringify(PRODUCTS))
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(page())
  })
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () =>
      resolve({
        origin: `http://localhost:${server.address().port}`,
        kill: () => {
          mode = 'dead'
        },
        setKey: value => {
          key = value
        },
        close: () => server.close(),
      }),
    )
  })
}

/** The widget lives in a shadow root; its buttons are the app's only UI for this. */
const widget = action =>
  `document.getElementById('playbug-widget').shadowRoot.querySelector('[data-a="${action}"]').click(); return true`
const field = (name, value) =>
  `const el = document.getElementById('playbug-widget').shadowRoot.querySelector('[data-f="${name}"]')
   el.focus()
   el.value = ${JSON.stringify(value)}
   el.dispatchEvent(new Event('input', { bubbles: true }))
   return true`

if (!existsSync(CLI)) {
  console.error('No built CLI at packages/cli/dist/cli.js. Run `pnpm build` first.')
  process.exit(1)
}
const binary = findChrome()
if (!binary) {
  console.error(
    'No Chrome found. Install one with `npx @puppeteer/browsers install chrome@stable`, or set CHROME_PATH.',
  )
  process.exit(1)
}

const server = await startPlaybug()
const shop = await app(server.url)
shop.setKey((await server.project([new URL(shop.origin).host])).key)
const browser = await launch(binary)

let failed = 0
let ran = 0

const step = async (name, fn) => {
  ran++
  try {
    await fn()
    console.log(`  ok    ${name}`)
  } catch (error) {
    failed++
    console.log(`  FAIL  ${name}\n        ${String(error.message).split('\n').slice(0, 5).join('\n        ')}`)
  }
}

const page = await browser.newTab(`${shop.origin}/`)
await page.send('Runtime.enable')
const consoleErrors = []
browser.on(message => {
  if (message.sessionId !== page.sessionId) return
  if (message.method === 'Runtime.exceptionThrown') consoleErrors.push(message.params.exceptionDetails.text)
})
await wait(1500)

let capsuleId = ''
let recordedDomEvents = 0

await step('the app renders against a live API, with the agent installed', async () => {
  assert.equal(await page.evaluate('return typeof window.__playbug'), 'object')
  assert.deepEqual(await page.evaluate("return [...document.querySelectorAll('#list li')].map(li => li.textContent)"), [
    'Widget A',
    'Gadget C',
  ])
})

let beforeReload = 0

await step('QA records a session through the widget', async () => {
  await page.evaluate(widget('open'))
  await wait(200)
  await keepPicture(page, 'widget-ready')
  await page.evaluate(widget('start'))
  await wait(300)
  await page.evaluate("document.getElementById('reload').click(); return true")
  await wait(900)
  await page.evaluate("document.getElementById('stream').click(); return true")
  await wait(700)
  beforeReload = (await page.evaluate('return window.__playbug.state()')).exchanges
  assert.ok(beforeReload >= 1, `expected a recorded exchange, got ${beforeReload}`)
})

/**
 * Reloading is how half of all bugs are reproduced, and the recorder lives in
 * the page: without the sessionStorage handover the reload ends the recording
 * and says nothing — the widget shows Record again and the first half is gone.
 */
await step('a reload mid-recording does not end the recording', async () => {
  await page.evaluate('location.reload(); return true').catch(() => {})
  await wait(2000)
  const resumed = await page.evaluate('return window.__playbug.state()')
  assert.equal(resumed.recording, true, 'the recording did not survive the reload')
  assert.ok(
    resumed.exchanges >= beforeReload,
    `the reload lost exchanges: ${beforeReload} before, ${resumed.exchanges} after`,
  )
  // The page's own load requests are on the far side of the patch, which is the
  // reason to resume at document_start rather than when the panel reconnects.
  await page.evaluate("document.getElementById('reload').click(); return true")
  await wait(900)
  const after = await page.evaluate('return window.__playbug.state()')
  assert.ok(after.exchanges > beforeReload, 'nothing was recorded after the reload')
})

await step('QA stops the recording', async () => {
  await page.evaluate(widget('open'))
  await wait(200)
  await keepPicture(page, 'widget-recording')
  await page.evaluate(widget('stop'))
  await wait(400)
  const state = await page.evaluate('return window.__playbug.state()')
  assert.equal(state.recording, false)
  assert.ok(state.exchanges > beforeReload, `expected both halves, got ${state.exchanges}`)
  recordedDomEvents = state.domEvents
})

await step('the session uploads and carries the exchange it recorded', async () => {
  await page.evaluate(field('title', 'Products vanish'))
  await page.evaluate(field('reporter', 'replay-smoke'))
  // The page goes on working while somebody types, and each request redraws the widget.
  await page.evaluate("await fetch('/api/products').catch(() => {}); return true")
  await wait(300)
  assert.equal(
    await page.evaluate(
      `return document.getElementById('playbug-widget').shadowRoot.querySelector('[data-f="title"]').value`,
    ),
    'Products vanish',
    'a request on the page wiped the title somebody typed',
  )
  await keepPicture(page, 'widget-report')
  await page.evaluate(widget('send'))
  for (let i = 0; i < 60; i++) {
    const link = await page.evaluate(
      "return document.getElementById('playbug-widget').shadowRoot.querySelector('.ok')?.textContent ?? ''",
    )
    if (link.includes('/c/')) {
      capsuleId = link.trim().split('/c/')[1]
      break
    }
    await wait(200)
  }
  assert.ok(
    capsuleId,
    // Every warning, not `.warn:last-of-type` — that selector means "the last
    // element of its tag among its siblings", so the error div stopped matching
    // the moment a row was rendered after it, and every failure here read as
    // "(nothing)" while the widget was saying exactly what went wrong.
    `the widget never showed a session link. It said: ${await page.evaluate(
      "return [...document.getElementById('playbug-widget').shadowRoot.querySelectorAll('.warn')].map(w => w.textContent).join(' | ') || '(nothing)'",
    )}`,
  )

  const capsule = await server.ask('GET', `/capsules/${capsuleId}`)
  assert.equal(capsule.title, 'Products vanish')
  const products = capsule.exchanges.filter(exchange => exchange.url.includes('/api/products'))
  // Counts, statuses and a non-empty body: an empty capsule uploads and stores
  // perfectly happily, so anything less than this passes on a broken recorder.
  assert.ok(products.length >= 1, `no /api/products exchange in the capsule (${capsule.exchanges.length} total)`)
  assert.equal(products[0].status, 200)
  assert.ok(products[0].resBody?.includes('Gadget C'), 'the recorded response body is empty or wrong')
  assert.ok(capsule.domEvents.length > 0, 'no DOM recording')
  // The DOM stream is spilled to IndexedDB while recording and read back in
  // `settle()`. Losing or reordering a chunk there costs the recording without
  // emptying it, so count and order are both asserted rather than "not zero".
  assert.equal(
    capsule.domEvents.length,
    recordedDomEvents,
    'the capsule carries a different number of DOM events than the recorder counted',
  )
  const stamps = capsule.domEvents.map(event => event.timestamp)
  assert.ok(
    stamps.every((stamp, i) => i === 0 || stamp >= stamps[i - 1]),
    'the DOM events came back out of order',
  )
  // The rolling buffer: rrweb runs from page load, so the recording carries what
  // the page did before anyone pressed Record. The page was open for a second or
  // two before that here, so the DOM stream has to be longer than the recording.
  const span = stamps[stamps.length - 1] - stamps[0]
  assert.ok(
    span > capsule.durationMs + 500,
    `the DOM buffer from before Record was not kept: ${span}ms of DOM for a ${capsule.durationMs}ms recording`,
  )
  // And it has to start somewhere a player can start. rrweb opens with whatever
  // lifecycle events it saw (DOMContentLoaded, load) before its first snapshot, so
  // the rule is not "index 0 is a meta" — it is that the full snapshot comes with a
  // meta in front of it and before any mutation, or the replay renders blank.
  const types = capsule.domEvents.map(event => event.type)
  const snapshot = types.indexOf(2)
  assert.ok(snapshot > 0, 'the DOM recording has no full snapshot to replay from')
  assert.equal(types[snapshot - 1], 4, 'the full snapshot has no meta event in front of it')
  assert.ok(
    !types.slice(0, snapshot).includes(3),
    'the DOM recording has mutations before its first full snapshot — nothing to apply them to',
  )

  // The buffered console: this line was logged at page load, before Record, and
  // it lands with a timestamp at or before zero so the scrubber puts it ahead of
  // the first frame rather than pretending it happened at second zero.
  const early = capsule.logs.find(log => log.text.includes('logged before the recording started'))
  assert.ok(early, `the console from before the recording was dropped (${capsule.logs.length} lines kept)`)
  assert.ok(early.t <= 0, `a pre-recording line should be timestamped at or before zero, got ${early.t}`)

  // The resource timeline: the page's first fetch happened at load, before
  // anything was patched, so the only trace of it is here. No bodies, which is
  // why it is its own list and not a thin exchange.
  const seen = capsule.observed?.filter(entry => entry.url.includes('/api/products')) ?? []
  assert.ok(seen.length, `the observed request list is empty (${capsule.observed?.length ?? 0} entries)`)
  assert.ok(
    seen.some(entry => entry.t < 0),
    'the fetch from before the recording should be timestamped before it',
  )
  assert.ok(
    seen.every(entry => entry.initiator === 'fetch'),
    'only fetch and XHR belong in the observed list',
  )

  // Frames, not just a note that a stream existed: an empty `frames` array
  // replays as a page whose ticker never fills, which looks exactly like the bug.
  const sse = capsule.frames.filter(frame => frame.transport === 'eventsource')
  assert.ok(
    sse.some(frame => frame.kind === 'in' && frame.data?.includes('Widget A')),
    `no server-sent frame recorded, got ${JSON.stringify(capsule.frames.map(f => [f.kind, f.event]))}`,
  )
  assert.ok(
    sse.some(frame => frame.event === 'sale'),
    'the named SSE event was not recorded — only listeners see one, so it has to be teed',
  )
  const socket = capsule.frames.find(frame => frame.transport === 'websocket')
  assert.ok(socket, 'the dead WebSocket left no frames at all')
  assert.doesNotMatch(socket.url, /secret/, 'the socket url went up with its token in it')
  assert.equal(capsule.environment.build, 'smoke-1.0.0')
})

/**
 * A tab left open on a busy app used to get slower and heavier until something in
 * it gave out. `requestKey` keeps the query string, so a page that varies one
 * mints a new endpoint key every request — and the map holding them was
 * unbounded, carried a response sample per entry, and was rebuilt, re-sorted and
 * structure-cloned to the panel on every single request.
 *
 * Driven here rather than unit-tested because the leak only exists through the
 * interceptor, in a real page, over real requests.
 */
await step('a page with an ever-changing query string does not grow the endpoint map forever', async () => {
  const before = await page.evaluate('return window.__playbug.state().endpoints.length')
  await page.evaluate(`
    const shots = []
    for (let i = 0; i < 420; i++) shots.push(fetch('/api/products?cachebust=' + i).catch(() => {}))
    return Promise.all(shots).then(() => true)
  `)
  await wait(600)
  const endpoints = await page.evaluate('return window.__playbug.state().endpoints.length')
  assert.ok(endpoints <= 300, `420 distinct URLs should evict down to the cap, got ${endpoints}`)
  // And it really did see them — a cap that passes because nothing was recorded
  // proves nothing. The interceptor stays patched after `stop()`, which is the
  // whole reason this map grew for the life of the tab.
  assert.ok(endpoints > before, `the burst was never seen: ${before} -> ${endpoints}`)
})

await step('with the API dead the app really is broken', async () => {
  shop.kill()
  const broken = await browser.newTab(`${shop.origin}/`)
  await wait(1500)
  assert.deepEqual(
    await broken.evaluate("return [...document.querySelectorAll('#list li')].map(li => li.textContent)"),
    [],
  )
  assert.match(await broken.evaluate("return document.getElementById('error').textContent"), /HTTP 500/)
})

let link = {}

await step('the replay link renders the recorded products anyway', async () => {
  link = await server.ask('POST', `/capsules/${capsuleId}/links`, { hours: 1 })
  const replay = await browser.newTab(`${shop.origin}/?playbug=${link.token}`)
  await wait(1500)
  // The same click QA made while recording, on a machine whose API is dead.
  await replay.evaluate("document.getElementById('stream').click(); return true")
  await wait(1000)
  assert.deepEqual(
    await replay.evaluate("return [...document.querySelectorAll('#list li')].map(li => li.textContent)"),
    ['Widget A', 'Gadget C'],
    'the replayed response was not served to the app',
  )
  // The ticker is fed only by the SSE stream, and the API is dead: anything in
  // it came out of the capsule.
  assert.deepEqual(
    await replay.evaluate("return [...document.querySelectorAll('#ticker li')].map(li => li.textContent)"),
    ['Widget A', 'SALE Gadget C'],
    'the recorded stream frames were not replayed to the app',
  )
  const state = await replay.evaluate('return window.__playbug.state()')
  assert.equal(state.replaying, true)
  assert.ok(state.replay.served >= 1, 'replay served nothing')
  assert.equal(state.replay.recordedBuild, 'smoke-1.0.0')
})

await step('exit replay leaves the replay behind', async () => {
  // Its own step because the button rewrites the URL, and a rename once left the
  // pattern it strips pointing at the old query parameter — replay never exited,
  // and nothing anywhere said so.
  const replay = await browser.newTab(`${shop.origin}/?playbug=${link.token}`)
  await wait(1500)
  await replay.evaluate(widget('open'))
  await wait(200)
  await replay.evaluate(widget('exit'))
  await wait(1500)
  assert.doesNotMatch(await replay.evaluate('return location.search'), /playbug=/, 'the replay id survived Exit replay')
  assert.equal(await replay.evaluate('return window.__playbug.state().replaying'), false)
})

await step('a revoked link says so on the page, rather than quietly replaying nothing', async () => {
  await server.ask('DELETE', `/capsules/${capsuleId}/links/${link.id}`)
  const dead = await browser.newTab(`${shop.origin}/?playbug=${link.token}`)
  await wait(1500)
  assert.equal(await dead.evaluate('return window.__playbug.state().replaying'), false)
  assert.match(
    await dead.evaluate("return document.getElementById('playbug-notice')?.shadowRoot.textContent ?? ''"),
    /expired or was revoked/,
  )
  await keepPicture(dead, 'notice')
})

await step('nothing threw along the way', () => {
  assert.deepEqual(consoleErrors, [])
})

browser.close()
shop.close()
await server.close()
// Counted rather than written down: the literal said 7 while nine steps ran.
console.log(failed ? `\n${failed} of ${ran} steps failed` : `\n${ran} steps passed`)
process.exit(failed ? 1 : 0)
