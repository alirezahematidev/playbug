/**
 * Playbug behind a path prefix, in a real browser.
 *
 * `playbug` runs at the root. Somebody can also put an nginx in front of it, at `/playbug/`,
 * which strips the prefix before it arrives. Three
 * separate things break under that and none of them fails as an error:
 *
 *   · assets — an absolute `/assets/index.js` resolves against the *host* root,
 *     reaches whatever app lives there and comes back as HTML. The browser then
 *     reports a MIME type error about a module script, naming none of the cause.
 *   · the API — `/api/capsules` reaches that app's API rather than Playbug's.
 *   · routing — `/playbug/c/abc` does not match `/c/:id`, so a session link
 *     silently renders the inbox instead.
 *
 * So this stands up the real topology — server, prefix-stripping proxy, Chrome —
 * and asserts the page it loads is the session page, with everything fetched from
 * under the prefix.
 *
 *     node scripts/mount-smoke.mjs
 *
 * Needs Chrome, same as the other two harnesses.
 */
import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { findChrome, freePort, launch } from './lib/cdp.mjs'
import { openPage, sayName } from './lib/page.mjs'
import { startPlaybug } from './lib/playbug.mjs'

const PREFIX = '/playbug'
const EDGE = await freePort()

const chrome = await findChrome()
if (!chrome) {
  console.log('  skipped — no Chrome for Testing (npx @puppeteer/browsers install chrome@stable)')
  process.exit(0)
}

const playbug = await startPlaybug({ env: { PLAYBUG_PUBLIC_URL: `http://127.0.0.1:${EDGE}${PREFIX}` } })

/** `location /playbug/ { proxy_pass http://127.0.0.1:4477/; }` — the trailing slash strips the prefix. */
const proxy = createServer((incoming, response) => {
  const url = incoming.url.startsWith(PREFIX) ? incoming.url.slice(PREFIX.length) || '/' : incoming.url
  const upstream = request(
    {
      host: 'localhost',
      port: new URL(playbug.url).port,
      path: url,
      method: incoming.method,
      headers: { ...incoming.headers, 'x-forwarded-for': '192.0.2.7' },
    },
    answer => {
      response.writeHead(answer.statusCode, answer.headers)
      answer.pipe(response)
    },
  )
  upstream.on('error', () => response.writeHead(502).end())
  incoming.pipe(upstream)
})

let browser = null
let failed = 0
try {
  await new Promise(resolve => proxy.listen(EDGE, '127.0.0.1', resolve))

  browser = await launch(chrome)
  // Straight to a session, as somebody new: the way a link in a ticket is opened. It has to
  // still be there once they have said their name.
  const tab = await openPage(browser, `http://127.0.0.1:${EDGE}${PREFIX}/c/nosuchsession`)
  await sayName(tab, 'Sara')
  await tab.shows('Session not found')

  const page = await tab.evaluate(`return {
    base: document.querySelector('base')?.getAttribute('href') ?? null,
    scripts: [...document.querySelectorAll('script[src]')].map(s => s.src),
    text: document.body.innerText.replace(/\\s+/g, ' '),
    fetched: performance.getEntriesByType('resource').map(e => e.name),
    broken: performance.getEntriesByType('resource').filter(e => e.responseStatus >= 400).map(e => e.name),
  }`)

  const check = (name, run) => {
    try {
      run()
      console.log(`  ok    ${name}`)
    } catch (error) {
      failed++
      console.log(`  FAIL  ${name}\n        ${String(error.message).split('\n').slice(0, 4).join('\n        ')}`)
    }
  }

  check('the server says where it is mounted', () => {
    assert.equal(page.base, `${PREFIX}/`, 'index.html should carry a <base> built from PLAYBUG_PUBLIC_URL')
  })

  check('the module script loads from under the prefix', () => {
    const script = page.scripts.find(src => src.includes('/assets/'))
    assert.ok(script, `no module script on the page: ${page.scripts.join(', ')}`)
    assert.ok(script.includes(`${PREFIX}/assets/`), `${script} is not under ${PREFIX}/`)
  })

  check('the router matched the session route rather than the inbox', () => {
    // A store with nothing in it, so the session page is the one that says so.
    // The inbox says "Nothing here yet" — matching that means the prefix ate the route.
    assert.match(page.text, /Session not found/, `rendered: ${page.text.slice(0, 120)}`)
  })

  check('the API was called under the prefix', () => {
    const api = page.fetched.filter(url => url.includes('/api/'))
    assert.ok(api.length, 'the page made no API call at all')
    for (const url of api) assert.ok(url.includes(`${PREFIX}/api/`), `${url} bypasses the mount path`)
  })

  check('nothing else 404s', () => {
    // The session that does not exist is meant to 404; anything else is a path bug.
    const unexpected = page.broken.filter(url => !url.includes('/api/capsules/nosuchsession'))
    assert.deepEqual(unexpected, [], `these came back 4xx/5xx: ${unexpected.join(', ')}`)
  })
} finally {
  await browser?.close()
  proxy.close()
  await playbug.close()
}

console.log(failed ? `\n${failed} of 5 checks failed` : '\n5 checks passed')
process.exit(failed ? 1 : 0)
