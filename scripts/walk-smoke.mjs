/**
 * A replay that does the steps itself, on an app with a real bug in it.
 *
 *     pnpm build && pnpm test:walk
 *
 * Somebody records a purchase across two pages that ends in an error. The walk then has to
 * find the same buttons, fill the same fields, follow the same link, and say "it still
 * happens" on the code that has the bug and "it is gone" on the code that does not, with the
 * API switched off. Then a storm breaks every answer in turn and has to say which ones the
 * page did not survive.
 *
 * What is asserted is what the app and the server saw, never what the walk says it did: a
 * walk that presses nothing and reports "fixed" is the worst thing this could be.
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { findChrome, keepPicture, launch, wait } from './lib/cdp.mjs'
import { startPlaybug } from './lib/playbug.mjs'

const binary = findChrome()
if (!binary) {
  console.error('No Chrome found. Install one with `npx @puppeteer/browsers install chrome@stable`.')
  process.exit(1)
}

let key = ''
let alive = true

const page = (serverUrl, body) => `<!doctype html><meta charset="utf-8"><title>Shop</title>
<script>window.__PLAYBUG__=${JSON.stringify({ server: serverUrl, build: 'walk-1' })}</script>
<script src="${serverUrl}/b.js" data-key="${key}"></script><body>${body}`

const shopPage = `<h1>The shop with a long enough name to be read</h1><ul id="list"></ul>
<label>Coupon <input name="coupon" aria-label="Coupon"></label>
<label><input type="checkbox" aria-label="Gift wrap"> Gift wrap</label>
<p id="said"></p><a href="/checkout">Go to checkout</a>
<script>
  const did = JSON.parse(localStorage.getItem('did') ?? '[]')
  const say = text => { did.push(text); localStorage.setItem('did', JSON.stringify(did)); document.getElementById('said').textContent = did.join(', ') }
  document.querySelector('[name=coupon]').addEventListener('input', event => say('coupon ' + event.target.value))
  document.querySelector('[type=checkbox]').addEventListener('change', event => say('gift ' + event.target.checked))
  fetch('/api/products').then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json() }).then(({ products }) => {
    for (const { name, stock } of products) {
      const row = document.createElement('li')
      row.append(name + ' (' + stock.left + ') ', Object.assign(document.createElement('button'), { textContent: 'Add', onclick: () => say('add ' + name) }))
      document.getElementById('list').append(row)
    }
  }).catch(error => {
    if (!String(error.message).startsWith('HTTP')) throw error
    document.getElementById('list').textContent = 'The products could not be loaded. Try again in a minute.'
  })
</script>`

const checkoutPage =
  code => `<h1>Checkout, with a long enough heading to be read</h1><p id="total"></p><button id="pay">Pay now</button><p id="done"></p>
<script>
  fetch('/api/total').then(r => r.json()).then(({ total }) => { document.getElementById('total').textContent = 'Total ' + total })
  document.getElementById('pay').onclick = async () => {
    ${code.audits ? "fetch('/api/audit', { method: 'POST', body: 'x' }).catch(() => {})" : ''}
    const order = await (await fetch('/api/pay', { method: 'POST', body: '{"a":1}' })).json()
    document.getElementById('done').textContent = 'Paid ' + order.${code.bug ? 'receipt.id' : 'receipt?.id'}
    const did = JSON.parse(localStorage.getItem('did') ?? '[]'); did.push('pay'); localStorage.setItem('did', JSON.stringify(did))
  }
</script>`

const playbug = await startPlaybug()

/**
 * One developer's working copy, on a port of its own: whether the bug is in it, whether it
 * sends something new, and everything its real API was asked for once that was switched off.
 */
async function serve(code) {
  const copy = { code, reached: [] }
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url, 'http://x')
    const json = body => {
      if (!alive) copy.reached.push(`${request.method} ${pathname}`)
      response.writeHead(alive ? 200 : 500, { 'content-type': 'application/json' })
      response.end(alive ? JSON.stringify(body) : '{"error":"down"}')
    }
    if (pathname === '/api/products') {
      return json({ products: ['Tea', 'Coffee', 'Cocoa'].map((name, i) => ({ name, stock: { left: i + 1 } })) })
    }
    if (pathname === '/api/total') return json({ total: 12 })
    if (pathname.startsWith('/api/')) return json({ receipt: null })
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    response.end(page(playbug.url, pathname === '/checkout' ? checkoutPage(copy.code) : shopPage))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return Object.assign(copy, { origin: `http://localhost:${server.address().port}`, close: () => server.close() })
}
const mine = await serve({ bug: true, audits: false })
const { origin } = mine
/** Somebody else's machine, where it is fixed. The storm runs there while the walks run here. */
const theirs = await serve({ bug: false, audits: false })
key = (await playbug.project([mine, theirs].map(copy => new URL(copy.origin).host))).key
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
    console.log(`  FAIL  ${name}\n        ${String(error.message).split('\n').slice(0, 8).join('\n        ')}`)
  }
}
/** Asks until it is so. A walk takes as long as the machine lets it. */
const until = async (what, read, ms = 45_000) => {
  let last
  for (const end = Date.now() + ms; Date.now() < end; await wait(150)) {
    // A page that is just being replaced cannot answer. The next one can.
    last = await read().catch(error => ({ error: error.message }))
    if (last && !last.error) return last
  }
  throw new Error(`${what}: not in time. Last answer: ${JSON.stringify(last)}`)
}
const hud = `document.getElementById('playbug-walk')?.shadowRoot`
const did = `return localStorage.getItem('did')`

let session = ''
const tab = await browser.newTab(`${origin}/`)
await wait(1_000)

await step('somebody records a purchase that ends in an error', async () => {
  const press = selector => tab.evaluate(`document.querySelector(${JSON.stringify(selector)}).click(); return true`)
  const typed = value =>
    tab.evaluate(`const el = document.querySelector('[name=coupon]'); el.value = ${JSON.stringify(value)}
      for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true })); return true`)
  await tab.evaluate('window.__playbug.start(); return true')
  // From the first request of the page, as somebody who reloads to be sure does.
  await tab.evaluate('setTimeout(() => location.reload(), 0); return true')
  await wait(1_500)
  await press('#list li:nth-child(2) button')
  await typed('TEA10')
  await press('[type=checkbox]')
  await wait(200)
  await tab.evaluate(`setTimeout(() => document.querySelector('a').click(), 0); return true`)
  await wait(1_500)
  await press('#pay')
  await wait(800)
  await tab.evaluate('window.__playbug.stop(); return true')
  session = await tab.evaluate(`
    await window.__playbug.settle()
    const capsule = window.__playbug.build({ title: 'Paying says nothing', note: '', reporter: '', severity: 'major', tags: [] })
    const answer = await fetch('${playbug.url}/api/capsules', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ${key}' }, body: window.__playbug.serialise(capsule) })
    return (await answer.json()).id`)
  const capsule = await playbug.ask('GET', `/capsules/${session}`)
  const add = capsule.actions.find(action => action.target === 'button "Add"')
  assert.equal(add?.nth, 1, `which Add it was is not in the recording: ${JSON.stringify(capsule.actions)}`)
  assert.ok(
    capsule.logs.some(log => /receipt|null/.test(log.text) && log.level === 'error'),
    'the bug did not happen while it was recorded',
  )
  alive = false
})

const link = async mode => (await playbug.ask('POST', `/capsules/${session}/links`, { mode })).token
const walk = async () => {
  mine.reached = []
  // The last verdict goes too, or it is read again before the next page is there.
  await tab.evaluate(
    `localStorage.clear(); sessionStorage.clear(); document.getElementById('playbug-walk')?.remove(); return true`,
  )
  await tab.evaluate(`setTimeout(() => location.assign('${origin}/?playbug=${await link('walk')}'), 0); return true`)
  const said = await until('the walk’s verdict', () =>
    tab.evaluate(`return ${hud}?.querySelector('.end .words')?.textContent ?? ''`),
  )
  await keepPicture(tab, 'walk')
  const { walks } = await playbug.ask('GET', `/capsules/${session}/runs`)
  return { said, result: walks[0].result }
}
/** Every step, on the second row, with the word that was typed. */
const DID = ['add Coffee', 'coupon TEA10', 'gift true']

const storm = async () =>
  step('a storm breaks every answer in turn, and says which ones the page did not survive', async () => {
    const other = await browser.newTab(`${theirs.origin}/`)
    await wait(500)
    // That was this tab, opened the ordinary way. What counts is what the storm asks for.
    theirs.reached = []
    await other.evaluate(`sessionStorage.clear(); localStorage.setItem('did', '["mine"]'); return true`)
    await other.evaluate(
      `setTimeout(() => location.assign('${theirs.origin}/?playbug=${await link('storm')}'), 0); return true`,
    )
    const said = await until(
      'the end of the storm',
      () => other.evaluate(`return ${hud}?.querySelector('.end .words')?.textContent ?? ''`),
      150_000,
    )
    assert.match(said, /Done/)
    const { storms } = await playbug.ask('GET', `/capsules/${session}/runs`)
    const { runs } = storms[0]
    assert.ok(
      runs.every(run => run.verdict),
      `some runs never came back: ${JSON.stringify(runs)}`,
    )
    const of = (kind, endpoint, path) =>
      runs.find(run => run.kind === kind && run.endpoint.endsWith(endpoint) && (!path || run.path === path))
    assert.equal(runs[0].verdict, 'held')
    // It says it could not load, but there is no "Add" left to press.
    assert.equal(of('error', '/api/products').verdict, 'stuck')
    assert.equal(of('null', '/api/products', 'products').verdict, 'broke')
    assert.match(of('null', '/api/products', 'products').why, /null|iterable/)
    assert.equal(of('null', '/api/total', 'total').verdict, 'held')
    // Every run begins where the first one did, and the developer's own things are back at the end.
    assert.equal(await other.evaluate(did), '["mine"]')
    assert.deepEqual(theirs.reached, [], 'the storm asked the real API')
  })

const walks = async () => {
  await step('the walk does every step, and finds the bug on the code that has it', async () => {
    const { said, result } = await walk()
    assert.deepEqual(JSON.parse(await tab.evaluate(did)), DID)
    assert.equal(await tab.evaluate('return location.pathname'), '/checkout')
    assert.match(said, /It still happens/)
    assert.equal(result?.verdict, 'broken', JSON.stringify(result))
    assert.deepEqual(result.seen.missed, [])
    assert.equal(result.origin, origin)
    assert.deepEqual(mine.reached, [], 'the walk asked the real API')
  })

  await step('the walk says it is gone on the code where it is fixed, and writes nothing real', async () => {
    mine.code = { bug: false, audits: true }
    const { said, result } = await walk()
    assert.deepEqual(JSON.parse(await tab.evaluate(did)), [...DID, 'pay'])
    assert.match(said, /The bug is gone/)
    assert.equal(result?.verdict, 'fixed', JSON.stringify(result))
    // The fix sends something the recording has never heard of.
    assert.deepEqual(mine.reached, [], 'a write that is not in the recording reached the real API')
  })

  await step('once it is over the page is the developer’s again', async () => {
    assert.equal(await tab.evaluate('return window.__playbug.sealed'), false)
    await tab.evaluate(`setTimeout(() => location.assign('/'), 0); return true`)
    await wait(1_000)
    assert.equal(await tab.evaluate('return window.__playbug.state().replaying'), false)
    assert.equal(await tab.evaluate(`return Boolean(${hud})`), false)
  })
}

await Promise.all([walks(), storm()])
await browser.close()
mine.close()
theirs.close()
await playbug.close()
console.log(failed ? `\n${failed} of ${ran} checks failed` : `\nall ${ran} checks passed`)
process.exit(failed ? 1 : 0)
