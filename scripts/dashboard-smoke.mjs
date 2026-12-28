/**
 * The dashboard, used the way a team uses it, in a real browser: somebody sets a new
 * Playbug up and shares it with a second person, a session is triaged, filed and handed over, and
 * every screen is opened wide and on a phone. A console error or a page that scrolls
 * sideways is a failure, whatever the step was about.
 *
 *     pnpm build && pnpm test:dashboard
 *     SMOKE_ONLY=triage node scripts/dashboard-smoke.mjs     # one part
 *     node scripts/dashboard-smoke.mjs --shots <folder>      # keep a picture of every screen
 */
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { fakeJira, SERVICE_TOKEN } from '../packages/server/src/fake-jira.ts'
import { makeCapsule, makeStory, SEED_HOST } from './lib/capsules.mjs'
import { findChrome, launch } from './lib/cdp.mjs'
import { openPage, sayName } from './lib/page.mjs'
import { startPlaybug } from './lib/playbug.mjs'

const chrome = findChrome()
if (!chrome) {
  console.log('  skipped — no Chrome for Testing (npx @puppeteer/browsers install chrome@stable)')
  process.exit(0)
}
const shotsAt = process.argv.indexOf('--shots')
const SHOTS = shotsAt === -1 ? null : process.argv[shotsAt + 1]
if (SHOTS) mkdirSync(SHOTS, { recursive: true })

/** Nothing was logged, and nothing sticks out of the side. */
const clean = async (page, where) => {
  assert.deepEqual(page.problems, [], `${where}: the console complained`)
  assert.equal(await page.overflow(), 0, `${where}: the page scrolls sideways`)
}
const picture = async (page, name) => {
  if (SHOTS) writeFileSync(path.join(SHOTS, `${name}.png`), await page.screenshot())
}

/** A seeded Playbug: one project, some sessions, and a Jira that answers. */
async function seeded(count = 9, env = {}) {
  const [playbug, jira] = await Promise.all([startPlaybug({ env }), fakeJira()])
  const { ask } = playbug
  await ask('PUT', '/jira', {
    connection: { enabled: true, baseUrl: jira.url, authMode: 'pat', email: '' },
    token: SERVICE_TOKEN,
  })
  const { project } = await ask('POST', '/projects', {
    key: 'SHOP',
    name: 'Demo shop',
    sites: [{ pattern: SEED_HOST, environment: 'staging' }],
    config: { jira: { projectKey: 'SHOP' }, areas: ['Checkout'] },
  })
  const capsules = Array.from({ length: count }, (_, index) => makeCapsule(index))
  for (const capsule of capsules) await ask('POST', '/capsules', capsule)
  return {
    playbug,
    jira,
    project,
    capsules,
    close: async () => {
      jira.close()
      await playbug.close()
    },
  }
}

const parts = {
  /** From an empty Playbug to a second person reading the inbox. */
  async setup({ browser, second, defer, step }) {
    const playbug = await startPlaybug()
    defer(playbug.close)
    const page = await openPage(browser, playbug.url)

    await step('a new Playbug opens at its first project, and asks nobody who they are', async () => {
      await page.shows('Add your first project')
      assert.equal(await page.evaluate('return location.pathname'), '/setup')
      await page.goto(playbug.url)
      await page.shows('Add your first project')
    })

    await step('it offers the setup once, and then waits to be asked', async () => {
      await page.press('Finish later')
      await page.shows('Finish setting up')
      await clean(page, 'the empty inbox')
      await page.press('Add a project and its sites')
      await page.shows('Add your first project')
    })

    await step('a project is added, and its sites are tried before saving', async () => {
      await page.fill('Name', 'Shop')
      await page.fill('Site 1', 'https://Staging.Shop.test/cart')
      await page.fill('Try an address', 'https://elsewhere.test/')
      await page.shows('No site covers this')
      await page.fill('Areas', 'Checkout')
      await page.key('Enter', 13)
      await page.until('Enter did not start a new line in the list', `return field('Areas').value === 'Checkout\\n'`)
      await page.send('Input.insertText', { text: 'Search' })
      await picture(page, 'setup-project')
      await page.press('Save and continue')
      await page.shows('Connect Teams and Jira')
    })

    await step('going back shows what was saved, tidied', async () => {
      await page.press('Back')
      await page.shows('Add your first project')
      assert.equal(await page.value('Site 1'), 'staging.shop.test', 'the site was not tidied to its host')
      assert.equal(await page.value('Areas'), 'Checkout\nSearch')
      await page.fill('Try an address', 'https://staging.shop.test/cart')
      await page.shows('Shop · Staging')
      // Nothing changed, and the button still means "next".
      await page.press('Save and continue')
      await page.shows('Connect Teams and Jira')
    })

    await step('integrations can be skipped, but nothing typed is dropped without asking', async () => {
      await page.fill('Webhook', 'https://teams.test/hook')
      await page.press('Continue')
      await page.shows('Leave without saving?')
      await picture(page, 'setup-integrations')
      await page.press('Leave it')
      await page.shows('It is already on this computer')
      await page.shows(`${playbug.dir.split('/').at(-1)}/extension`)
      await picture(page, 'setup-extension')
    })

    const first = makeCapsule(0)
    first.environment = {
      ...first.environment,
      url: 'https://staging.shop.test/checkout',
      origin: 'https://staging.shop.test',
    }
    await step('the last step notices the first session by itself', async () => {
      await page.shows('Waiting for your first session')
      await playbug.ask('POST', '/capsules', first)
      await page.shows('Your first session is here')
      await picture(page, 'setup-done')
      await page.press('Open the inbox')
      await page.shows(first.title)
      await clean(page, 'setup')
    })

    await step('it fits a phone, and says that nobody else can reach it', async () => {
      const phone = await openPage(browser, `${playbug.url}/settings/people`, { width: 400, height: 800 })
      await phone.shows('playbug --share')
      await picture(phone, 'people-alone-400')
      await clean(phone, 'people')
      await phone.goto(`${playbug.url}/settings/install`)
      await phone.shows('It is already on this computer')
      await picture(phone, 'install-400')
      await clean(phone, 'install')
    })

    const link = `${playbug.url}/c/${first.id}`
    const sara = await openPage(second, link, { width: 400, height: 800, elsewhere: true })
    await step('somebody on another computer says their name once, and is where the link pointed', async () => {
      await sara.shows('There is no password')
      await picture(sara, 'name-400')
      await sayName(sara, 'سارا احمدی')
      await sara.shows(first.title)
      assert.equal(await sara.evaluate('return location.href'), link)
      await sara.reload()
      await sara.shows(first.title)
      await clean(sara, 'the session they were sent')
      const { users } = await playbug.ask('GET', '/users')
      assert.deepEqual(
        users.map(({ name, owner }) => [name, owner]).filter(([, owner]) => !owner),
        [['سارا احمدی', false]],
      )
    })

    await step('nobody can take the name of the person whose Playbug it is', async () => {
      const { user } = await playbug.ask('GET', '/me')
      await sara.goto(`${playbug.url}/profile`)
      await sara.fill('Name', user.name)
      await sara.press('Save')
      await sara.shows('already called')
      sara.problems.length = 0
      await sara.reload()
      await sara.shows('Your profile')
      assert.equal(await sara.value('Name'), 'سارا احمدی')
    })

    await step('they are offered nothing that belongs to the person at this computer', async () => {
      for (const where of ['/settings', '/settings/projects', '/settings/install', '/issues', '/endpoints']) {
        await sara.goto(`${playbug.url}${where}`)
        await sara.until(`${where} never finished loading`, `return !document.querySelector('main .animate-spin')`)
        // A request they would be refused is an error in the console, and this is what looks for it.
        await clean(sara, `${where} as somebody else`)
        await picture(sara, `guest${where.replaceAll('/', '-')}-400`)
      }
      await sara.goto(`${playbug.url}/setup`)
      await sara.shows(first.title)
    })
  },

  /** Reading, deciding, filing, handing over. */
  async triage({ browser, defer, step }) {
    const { playbug, jira, capsules, close } = await seeded()
    defer(close)
    const page = await openPage(browser, playbug.url)
    const [first, other] = capsules

    await step('the inbox lists what was sent, and search narrows it', async () => {
      await page.shows(first.title)
      await page.fill('Search sessions', 'postcode')
      await page.until(
        'the search did not narrow the list',
        `return !document.querySelector('ul[aria-label=Sessions]')?.innerText.includes(${JSON.stringify(first.title)})`,
      )
      await page.shows('loses the postcode')
      assert.match(await page.evaluate('return location.search'), /q=postcode/, 'the address does not say the search')
    })

    await step('a search is kept as a view, and taken away again', async () => {
      await page.press('Save this view')
      await page.fill('Name', 'Postcodes')
      await page.press('Save', '[role=dialog] button')
      await page.press('Postcodes', '[role=tab]')
      await page.until(
        'the view did not open',
        `return location.search.startsWith('?view=') && !location.search.includes('custom')`,
      )
      await page.shows('loses the postcode')
      await page.press('Delete “Postcodes”')
      await page.until('the view is still there', `return !document.body.innerText.includes('Postcodes')`)
      await page.shows(first.title)
    })

    await step('the list is worked from the keyboard, and the preview keeps up', async () => {
      const heading = () => page.evaluate(`return document.querySelector('aside[aria-label=Preview] h2')?.innerText`)
      const before = await heading()
      await page.key('j', 74)
      await page.until(
        'j did not move on',
        `return document.querySelector('aside[aria-label=Preview] h2')?.innerText !== ${JSON.stringify(before)}`,
      )
      await page.key('k', 75)
      await page.until(
        'k did not move back',
        `return document.querySelector('aside[aria-label=Preview] h2')?.innerText === ${JSON.stringify(before)}`,
      )
      await page.key('x', 88)
      await page.key('j', 74)
      await page.key('x', 88)
      await page.shows('2 selected')
      await picture(page, 'inbox-bulk')
      await page.press('Severity', '[role=toolbar] button')
      await page.press('Trivial', '[role=menuitem]')
      await page.until('the selection stayed', `return !document.querySelector('[role=toolbar]')`)
      const { capsules: rows } = await playbug.ask('GET', '/capsules?severity=trivial')
      assert.ok(rows.length >= 2, `${rows.length} sessions are trivial`)
    })

    await step('two sessions become one bug, and part again', async () => {
      await page.key('x', 88)
      await page.key('j', 74)
      await page.key('x', 88)
      await page.press('Same bug')
      await page.press('They are the same')
      await page.until('the selection stayed', `return !document.querySelector('[role=toolbar]')`)
      const { capsules: rows } = await playbug.ask('GET', '/capsules')
      const merged = rows.find(row => row.duplicateOf)
      assert.ok(merged, 'nothing was merged')
      await page.goto(`${playbug.url}/c/${merged.id}?tab=details`)
      await page.press('It is not')
      await page.until('it is still a duplicate', `return !document.body.innerText.includes('The same bug as')`)
    })

    await step('⌘K finds a session by its words, and opens it', async () => {
      await page.goto(playbug.url)
      await page.press('Search')
      await page.fill('Search sessions, or say what to do', 'postcode')
      const first = await page.evaluate(`return document.querySelector('[aria-label=Results] [role=option]').innerText`)
      assert.doesNotMatch(first, /Checkout button/, 'the list before the words is still on offer')
      await page.until(
        'the session was not found',
        `return [...document.querySelectorAll('[role=option]')].some(el => el.innerText.includes('loses the postcode'))`,
      )
      await picture(page, 'palette')
      await page.press('Address form loses the postcode', '[role=option]')
      await page.until('it did not open', `return location.pathname.startsWith('/c/')`)
    })

    await step('a session is given to somebody and moved on', async () => {
      await page.goto(`${playbug.url}/c/${first.id}`)
      await page.shows('Demo shop staging')
      await page.press('Assignee: nobody')
      const { user: owner } = await playbug.ask('GET', '/me')
      await page.press(owner.name, '[role=menuitem]')
      await page.until(
        'the assignee did not change',
        `return !!find('button', ${JSON.stringify(`Assignee: ${owner.name}`)})`,
      )
      await page.press('Start')
      await page.until('the status did not change', `return !!find('button', 'Fixed')`)
      const stored = await playbug.ask('GET', `/capsules/${first.id}`)
      assert.equal(stored.status, 'in_progress')
      assert.ok(stored.assigneeId)
    })

    await step('"can’t reproduce" asks what was tried', async () => {
      await page.press('Change the status')
      await page.press('Can’t reproduce', '[role=menuitem]')
      await page.shows('What did you try?')
      await page.fill('What you tried', 'Same steps, a new account.')
      await page.press('Can’t reproduce', '[role=dialog] button')
      await page.until('the dialog stayed open', `return !document.querySelector('[role=dialog]')`)
      assert.equal((await playbug.ask('GET', `/capsules/${first.id}`)).status, 'cannot_reproduce')
    })

    await step('a ticket is refused while its links would lead nowhere', async () => {
      await page.goto(`${playbug.url}/c/${other.id}?tab=jira`)
      // Links in a ticket have to lead somewhere, and this Playbug was told its address by nobody.
      await page.press('File it in SHOP')
      await page.shows('does not know its own address')
      page.problems.length = 0
      assert.equal(jira.issues.size, 0)
    })

    await step('a replay link is made, listed and revoked', async () => {
      await page.goto(`${playbug.url}/c/${other.id}?tab=handoff`)
      await page.shows('Reproduce locally')
      await page.fill('Your dev server', 'http://localhost:3999')
      await page.press('Get a link')
      const link = new URL(
        await page.until(
          'no link',
          `return document.body.innerText.match(/http:\\/\\/localhost:3999\\S+playbug=\\S+/)?.[0]`,
        ),
      )
      const opens = () =>
        fetch(`${playbug.url}/api/replay/${link.searchParams.get('playbug')}`).then(answer => answer.status)
      assert.equal(await opens(), 200)
      await page.shows('Links that work now')
      await picture(page, 'reproduce')
      await page.press('Revoke')
      await page.until('the link is still listed', `return !document.body.innerText.includes('Links that work now')`)
      assert.equal(await opens(), 410)
      const { user } = await playbug.ask('GET', '/me')
      assert.ok(Object.values(user.prefs.devServers).includes('http://localhost:3999'), 'the dev server was not kept')
    })

    await step('a session is deleted, after being asked about', async () => {
      await page.goto(`${playbug.url}/c/${first.id}`)
      await page.press('More actions')
      await page.press('Delete session')
      await page.shows('Delete this session?')
      await page.press('Delete the session')
      await page.until('it stayed on the deleted session', `return location.pathname === '/'`)
      await clean(page, 'triage')
      await page.goto(`${playbug.url}/c/${first.id}`)
      await page.shows('Session not found')
      page.problems.length = 0
    })
  },

  /** The network screen, asked the questions somebody fixing a bug asks it. */
  async network({ browser, defer, step }) {
    const { playbug, close } = await seeded(1)
    defer(close)
    const [good, story] = [makeStory({ broken: false }), makeStory()]
    await playbug.ask('POST', '/capsules', good)
    await playbug.ask('POST', '/capsules', story)
    const page = await openPage(browser, playbug.url)
    const rows = () => page.evaluate(`return document.querySelectorAll('[aria-label=Requests] [role=option]').length`)

    await step('the cause of the error is worked out, and leads to the field', async () => {
      await page.goto(`${playbug.url}/c/${story.id}`)
      await page.press('Why it broke')
      await page.shows('was null in the answer')
      await page.until('the request did not open', `return new URLSearchParams(location.search).get('req') === 'cart2'`)
      await page.until(
        'the field is not shown',
        `return document.querySelector('[role=treeitem][data-path=total]')?.innerText.includes('null')`,
      )
      await picture(page, 'network-cause')
    })

    await step('a search reaches into the bodies', async () => {
      await page.goto(`${playbug.url}/c/${story.id}`)
      await page.fill('Search addresses and bodies', 'total is null')
      await page.until(
        'nothing was filtered',
        `const n = document.querySelectorAll('[aria-label=Requests] [role=option]').length; return n > 0 && n < 5`,
      )
      await page.fill('Search addresses and bodies', 'is:failed method:post')
      await page.until(
        'the filters do not work together',
        `return document.querySelectorAll('[aria-label=Requests] [role=option]').length === 3`,
      )
      assert.equal(await rows(), 3)
    })

    await step('a request is compared with the same one from a session that worked', async () => {
      await page.goto(`${playbug.url}/c/${story.id}?with=${good.id}`)
      await page.shows(good.title)
      await picture(page, 'network-compared')
    })

    await step('an answer is changed, and the replay gives the changed one', async () => {
      await page.goto(`${playbug.url}/c/${story.id}?req=pay1`)
      await page.press('Edit and replay')
      await page.fill('Status', '200')
      await picture(page, 'network-edit')
      await page.press('Use this answer')
      await page.press('Reproduce locally')
      await page.press('Get a link')
      const link = new URL(
        await page.until(
          'no link',
          `return document.body.innerText.match(/http:\\/\\/localhost:\\d+\\S+playbug=\\S+/)?.[0]`,
        ),
      )
      const replay = await fetch(`${playbug.url}/api/replay/${link.searchParams.get('playbug')}`).then(answer =>
        answer.json(),
      )
      assert.equal(replay.exchanges.find(call => call.id === 'pay1').status, 200)
      assert.equal(
        (await playbug.ask('GET', `/capsules/${story.id}`)).exchanges.find(call => call.id === 'pay1').status,
        500,
      )
      await clean(page, 'the network screen')
    })
  },

  /** A ticket, from the button to Jira and back, including while Jira is away. */
  async filing({ browser, defer, step }) {
    const { playbug, jira, capsules, close } = await seeded(2, { PLAYBUG_PUBLIC_URL: 'http://playbug.test' })
    defer(close)
    const page = await openPage(browser, playbug.url)
    const [first, second] = capsules

    await step('a session becomes a ticket that links back to it', async () => {
      await page.goto(`${playbug.url}/c/${first.id}?tab=jira`)
      await page.press('File it in SHOP')
      await page.shows('Linked issue')
      await page.shows('SHOP-1')
      const [ticket] = jira.issues.values()
      assert.equal(ticket.fields.summary.includes(first.title), true, `filed as "${ticket.fields.summary}"`)
      assert.ok(
        JSON.stringify(ticket).includes(`http://playbug.test/c/${first.id}`),
        'nothing links back to the session',
      )
      const stored = await playbug.ask('GET', `/capsules/${first.id}`)
      assert.equal(stored.jira.key, 'SHOP-1')
      assert.equal(stored.status, 'triaged')
      await picture(page, 'jira-filed')
      await clean(page, 'a filed session')
    })

    await step('moving the ticket from the session moves it in Jira', async () => {
      await page.press('Move')
      await page.press('Move to In Progress', '[role=menuitem]')
      await page.until('the new status is not shown', `return document.body.innerText.includes('In Progress')`)
      assert.equal(jira.issues.get('SHOP-1').status, 'In Progress')
      await page.goto(`${playbug.url}/issues`)
      await page.press('Actions for SHOP-1')
      await page.press('Move to Done', '[role=menuitem]')
      await page.until('the list kept the old status', `return document.body.innerText.includes('Done')`)
      assert.equal(jira.issues.get('SHOP-1').status, 'Done')
    })

    await step('while Jira is away the ticket waits, and is filed once when it is back', async () => {
      jira.state.down = true
      await page.goto(`${playbug.url}/c/${second.id}?tab=jira`)
      await page.press('File it in SHOP')
      await page.shows('Waiting for Jira')
      assert.equal(jira.issues.size, 1)
      await picture(page, 'jira-waiting')
      // The browser reports every request that failed. While Jira is away these are meant to.
      const others = page.problems.filter(problem => !/502 .*\/api\/jira\//.test(problem))
      page.problems.splice(0, Infinity, ...others)
      jira.state.down = false
      await page.press('Try now')
      await page.shows('Linked issue')
      assert.equal(jira.issues.size, 2)
      await clean(page, 'a ticket that waited')
    })
  },

  /** What the recording can answer by itself: where a value came from, what is unusual, and whether it still breaks. */
  async deep({ browser, defer, step }) {
    const { playbug, project, close } = await seeded(0)
    defer(close)
    const page = await openPage(browser, playbug.url)
    for (let i = 0; i < 4; i++) await playbug.ask('POST', '/capsules', makeStory({ broken: false }))
    const story = makeStory()
    await playbug.ask('POST', '/capsules', story)
    const inVideo = selector =>
      page.until(
        `${selector} is not in the video`,
        `const frame = document.querySelector('.replayer-wrapper iframe'); const el = frame?.contentDocument?.querySelector(${JSON.stringify(selector)})
         if (!el || !document.querySelector('[data-ask]')) return null
         const f = frame.getBoundingClientRect(), scale = f.width / frame.clientWidth, r = el.getBoundingClientRect()
         return { x: f.x + (r.x + r.width / 2) * scale, y: f.y + (r.y + r.height / 2) * scale }`,
      )

    await step('what broke it is something no other session had', async () => {
      await page.goto(`${playbug.url}/c/${story.id}`)
      await page.shows('Not so in 4 of 4 other sessions')
      await picture(page, 'deep-odd')
    })

    await step('clicking a price in the video names the field it came from', async () => {
      await page.press('Inspect')
      // Nothing had been answered yet at the very start, and what is on the page then came from later.
      await page.press('0:05')
      await page.tap(await inVideo('strong + strong'))
      await page.shows('Best match')
      await page.shows('total.amount')
      await picture(page, 'deep-inspect')
      await page.press('total.amount')
      await page.until(
        'the field was not opened',
        `return new URLSearchParams(location.search).get('path') === 'total.amount'`,
      )
      assert.equal(await page.evaluate(`return new URLSearchParams(location.search).get('req')`), 'cart1')
      await page.press('Close')
      await page.press('0:09')
      await page.tap(await inVideo('strong + strong'))
      await page.shows('“NaN”')
      await page.shows('These fields were empty at the time')
      await picture(page, 'deep-nan')
      await page.press('Close')
      await page.press('0:05')
      await page.key('Escape', 27)
      await page.until('Escape did not end it', `return !document.querySelector('[data-ask]')`)
    })

    await step('a value in an answer is marked where the page says it', async () => {
      await page.hover('[data-path="total.amount"]')
      await page.press('On the page')
      await page.shows('One place says 122')
      await picture(page, 'deep-find')
      await clean(page, 'the inspected session')
    })

    await step('with no mouse, a field that is tapped offers the same', async () => {
      const phone = await launch(chrome, { mouse: false })
      defer(() => phone.close())
      const touched = await openPage(phone, `${playbug.url}/c/${story.id}?tab=network&req=cart1&path=total.amount`, {
        width: 400,
      })
      const field = '[data-path="total.currency"]'
      await touched.tap(
        await touched.until(
          `${field} is not there`,
          `const el = document.querySelector('${field}'); return el && at(el)`,
        ),
      )
      await touched.until(
        'the field that was tapped offers nothing',
        `return [...document.querySelectorAll('${field} button')].filter(visible).length === 3`,
      )
      assert.ok(
        await touched.evaluate(`
          const row = document.querySelector('${field}')
          const said = [...row.children].find(el => el.innerText.includes('EUR')).getBoundingClientRect()
          return row.querySelector('button').getBoundingClientRect().top >= said.bottom - 1`),
        'the buttons cover the value',
      )
      await picture(touched, 'deep-touch')
      await clean(touched, 'a field on a phone')
    })

    await step('the API screen has the type nobody wrote, and what changed in it', async () => {
      await page.goto(`${playbug.url}/endpoints`)
      await page.shows('can now be null')
      await picture(page, 'endpoints')
      await page.press('GET /api/carts/')
      await page.shows('export type')
      await page.shows('Can be null')
      await page.shows('Seen in 5 sessions')
      assert.equal(await page.evaluate(`return new URLSearchParams(location.search).get('project')`), project.id)
      await picture(page, 'endpoints-open')
      await clean(page, 'the API screen')
      await page.press('Sessions that call it')
      await page.shows(story.title)
    })

    await step('walking opens the developer’s app, and what it saw comes back by itself', async () => {
      // An app that is walked says what it saw. This one is only the saying.
      const seen = { thrown: [], logged: [], steps: 4, missed: [], served: 9, pointed: [null, null], words: 300 }
      const app = createServer((request, response) => {
        const token = new URL(request.url, 'http://x').searchParams.get('playbug')
        response.writeHead(200, { 'content-type': 'text/html' })
        response.end(`<!doctype html><title>App</title><link rel="icon" href="data:,"><script>
          ${token ? `fetch('${playbug.url}/api/replay/${token}/result', { method: 'POST', headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(JSON.stringify({ seen: { ...seen, thrown: story.logs.filter(log => log.level === 'error').map(log => log.text) } }))} })` : ''}
        </script>`)
      })
      await new Promise(resolve => app.listen(0, '127.0.0.1', resolve))
      defer(() => app.close())
      await page.goto(`${playbug.url}/c/${story.id}?reproduce=1`)
      await page.fill('Your dev server', `http://localhost:${app.address().port}`)
      await page.press('Walk me there')
      await page.shows('It still happens')
      await picture(page, 'deep-walked')
      const { token } = await playbug.ask('POST', `/capsules/${story.id}/links`, { mode: 'storm' })
      const { walk } = await (await fetch(`${playbug.url}/api/replay/${token}`)).json()
      for (let run = 0; run < walk.storm.runs - 2; run++) {
        const how = run % 4 === 1 ? { thrown: ['TypeError: cart.total is null'] } : run % 7 === 3 ? { words: 0 } : {}
        await fetch(`${playbug.url}/api/replay/${token}/result`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ run, seen: { ...seen, ...how } }),
        })
      }
      await page.goto(`${playbug.url}/c/${story.id}?reproduce=1`)
      await page.shows(`Run ${walk.storm.runs - 1} of ${walk.storm.runs}`)
      await page.press('Error 500: Threw an error')
      await page.shows('Use this answer in my replay')
      await picture(page, 'deep-storm')
      await page.press('Use this answer in my replay')
      await page.shows('edited in this replay')
      await clean(page, 'the reproduce dialog')
      await page.goto(`${playbug.url}/c/${story.id}`)
      await page.shows('Still there when it was walked')
    })
  },

  /** Every screen with something in it, wide and narrow. */
  async screens({ browser, defer, step }) {
    const { playbug, jira, project, capsules, close } = await seeded(12)
    defer(close)
    jira.add({ summary: 'Refunds are sent twice', labels: ['checkout'] })
    jira.add({ summary: 'پرداخت با کارت منقضی خطا نمی‌دهد', labels: [] })
    await playbug.guest('Sara')
    const { settings } = await playbug.ask('GET', '/settings')
    await playbug.ask('PUT', '/settings', { ...settings, workspaceName: 'Acme' })
    await playbug.ask('POST', '/access-requests', { url: 'https://other.test/', note: 'The new checkout' })
    await playbug.ask('PATCH', `/capsules/${capsules[1].id}`, { status: 'fixed' })
    const story = makeStory()
    await playbug.ask('POST', '/capsules', story)
    const session = `/c/${capsules[0].id}`
    const screens = {
      inbox: ['/', 'Needs triage'],
      ...Object.fromEntries(
        ['network', 'console', 'steps', 'streams', 'shots', 'discussion', 'jira', 'details'].map(tab => [
          `session-${tab}`,
          [`${session}?tab=${tab}`, capsules[0].title],
        ]),
      ),
      issues: ['/issues', 'Refunds are sent twice'],
      endpoints: ['/endpoints', 'What every endpoint answers with'],
      'endpoints-open': ['/endpoints?e=GET%20/api/carts/:id', 'export type'],
      metrics: ['/metrics', 'Report to fix'],
      'settings-workspace': ['/settings/workspace', 'Public address'],
      'settings-projects': ['/settings/projects', project.name],
      'settings-people': ['/settings/people', 'Let other people report here'],
      'settings-integrations': ['/settings/integrations', 'Microsoft Teams'],
      'settings-capture': ['/settings/capture', 'What is removed'],
      'settings-install': ['/settings/install', 'Source maps'],
      'settings-activity': ['/settings/activity', 'settings'],
      profile: ['/profile', 'Your dev servers'],
      setup: ['/setup', 'Set up Playbug'],
      'network-open': [`/c/${story.id}?req=pay1`, 'Internal Server Error'],
      'network-cause': [`/c/${story.id}?req=cart2&path=total`, 'total'],
      reproduce: [`/c/${story.id}?reproduce=1`, 'Your dev server'],
      'docs-qa': ['/docs/qa', 'Playbug'],
      'docs-frontend': ['/docs/frontend', 'Playbug'],
    }
    // Each width in a tab of its own, side by side: they only read.
    await Promise.all(
      [1280, 400].map(async width => {
        const page = await openPage(browser, `${playbug.url}/`, { width, height: width === 400 ? 800 : 900 })
        for (const [name, [route, words]] of Object.entries(screens)) {
          await step(`${name} at ${width}px`, async () => {
            page.problems.length = 0
            await page.goto(`${playbug.url}${route}`)
            await page.shows(words)
            await page.until(`${name} never finished loading`, `return !document.querySelector('main .animate-spin')`)
            await picture(page, `${name}-${width}`)
            await clean(page, name)
          })
        }
      }),
    )
  },
}

/** The parts with somebody else in them, which need a second browser. */
const TWO_PEOPLE = new Set(['setup'])
const only = process.env.SMOKE_ONLY
let failed = 0
let passed = 0
await Promise.all(
  Object.entries(parts)
    .filter(([name]) => !only || name === only)
    .map(async ([name, run]) => {
      const cleanups = []
      const lines = []
      const step = async (about, work) => {
        try {
          await work()
          passed++
          lines.push(`  ok    ${name}: ${about}`)
        } catch (error) {
          failed++
          lines.push(
            `  FAIL  ${name}: ${about}\n        ${String(error.message).split('\n').slice(0, 12).join('\n        ')}`,
          )
        }
      }
      try {
        // Two people are two browsers: the name somebody says is kept in one.
        const [browser, second] = await Promise.all([launch(chrome), TWO_PEOPLE.has(name) ? launch(chrome) : null])
        cleanups.push(
          () => browser.close(),
          () => second?.close(),
        )
        await run({ browser, second, step, defer: work => cleanups.push(work) })
      } catch (error) {
        failed++
        lines.push(`  FAIL  ${name}: ${error.stack}`)
      } finally {
        for (const cleanup of cleanups) await cleanup()
        console.log(lines.join('\n'))
      }
    }),
)
console.log(failed ? `\n${failed} failed, ${passed} passed` : `\n${passed} steps passed`)
process.exit(failed ? 1 : 0)
