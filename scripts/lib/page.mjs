/**
 * A dashboard page, driven the way a person drives it: real clicks and real typing, found
 * by the words on the screen. A control that only answers `element.click()` is one nobody
 * can use, and this is how that gets noticed.
 */
import { wait } from './cdp.mjs'
import { FROM_ELSEWHERE } from './playbug.mjs'

/** Everything something can be pressed by, and the words it is known by. */
const FINDER = `
  const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' }
  const words = el => (el.getAttribute('aria-label') || el.innerText || el.value || '').replace(/\\s+/g, ' ').trim()
  const find = (selector, text) => {
    const all = [...document.querySelectorAll(selector)].filter(visible)
    return all.find(el => words(el) === text) ?? all.find(el => words(el).startsWith(text)) ?? null
  }
  const field = label => {
    const named = [...document.querySelectorAll('input:not([type=hidden]), textarea, button[role=combobox]')].filter(visible)
    const tag = [...document.querySelectorAll('label')].filter(visible).find(el => el.innerText.trim().startsWith(label))
    return named.find(el => el.getAttribute('aria-label') === label || el.placeholder === label) ?? tag?.control ?? tag?.querySelector('input, textarea, button') ?? null
  }
  const at = el => { el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, off: el.disabled || el.getAttribute('aria-disabled') === 'true' } }
`
const PRESSABLE = 'button, a[href], [role=tab], [role=option], [role=menuitem], [role=menuitemradio]'

export async function openPage(browser, url, { width = 1280, height = 900, elsewhere = false } = {}) {
  const tab = await browser.newTab('about:blank')
  /** Anything the console complained about. Empty at the end, or the page has a bug. */
  const problems = []
  browser.on(({ sessionId, method, params }) => {
    if (sessionId !== tab.sessionId) return
    if (method === 'Runtime.exceptionThrown') {
      problems.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text)
    }
    if (method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(params.type)) {
      problems.push(`${params.type}: ${params.args.map(arg => arg.value ?? arg.description ?? '').join(' ')}`)
    }
    if (method === 'Log.entryAdded' && ['error', 'warning'].includes(params.entry.level)) {
      problems.push(`${params.entry.level}: ${params.entry.text} ${params.entry.url ?? ''}`)
    }
  })
  await Promise.all([tab.send('Runtime.enable'), tab.send('Log.enable'), tab.send('Page.enable')])
  // Somebody on another computer, as far as Playbug can tell.
  if (elsewhere) {
    await tab.send('Network.enable')
    await tab.send('Network.setExtraHTTPHeaders', { headers: FROM_ELSEWHERE })
  }
  const resize = (w, h = height) =>
    tab.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false })
  await resize(width)
  // `SMOKE_THEME=light` with `--shots`, for looking at the theme the machine is not in.
  if (process.env.SMOKE_THEME) {
    await tab.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: process.env.SMOKE_THEME }],
    })
  }

  const text = () => tab.evaluate(`return document.body.innerText.replace(/\\s+/g, ' ')`)
  /** Asks until the page answers with something, or says what was on it instead. */
  const until = async (about, expression, ms = 8000) => {
    const deadline = Date.now() + ms
    for (;;) {
      let refused = ''
      // A page on its way somewhere else has no document to ask for a moment.
      const answer = await tab.evaluate(`${FINDER} ${expression}`).catch(error => {
        refused = ` (asking failed: ${error.message})`
        return null
      })
      if (answer) return answer
      if (Date.now() > deadline) throw new Error(`${about}${refused}. The page says: ${(await text()).slice(0, 600)}`)
      await wait(40)
    }
  }
  const tap = async ({ x, y }) => {
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
      await tab.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 })
    }
  }

  const page = {
    ...tab,
    problems,
    resize,
    text,
    until,
    tap,
    goto: async next => {
      await tab.send('Page.navigate', { url: next })
      await until(
        `${next} never loaded`,
        `return document.readyState === 'complete' && document.body.innerText.trim() !== ''`,
      )
    },
    reload: async () => {
      await tab.send('Page.reload')
      await wait(100)
      await until(
        'The page never came back',
        `return document.readyState === 'complete' && document.body.innerText.trim() !== ''`,
      )
    },
    shows: words =>
      until(
        `Never showed "${words}"`,
        `return document.body.innerText.replace(/\\s+/g, ' ').toLowerCase().includes(${JSON.stringify(words.toLowerCase())})`,
      ),
    press: async (words, within = PRESSABLE) => {
      const where = () =>
        until(
          `Nothing to press called "${words}"`,
          `const el = find(${JSON.stringify(within)}, ${JSON.stringify(words)}); if (!el) return null; const spot = at(el); return spot.off ? null : spot`,
        )
      // A dialog still sliding in is somewhere else by the time the click arrives.
      let spot = await where()
      for (let tries = 0; tries < 50; tries++) {
        await wait(30)
        const now = await where()
        if (now.x === spot.x && now.y === spot.y) break
        spot = now
      }
      await tap(spot)
    },
    /**
     * Puts the mouse over something and leaves it there. Looks whether it arrived, because a page
     * that is still moving has taken the thing somewhere else, and then nothing is under the mouse.
     */
    hover: async selector => {
      const find = `document.querySelector(${JSON.stringify(selector)})`
      for (const end = Date.now() + 8000; ;) {
        const { x, y } = await until(`${selector} is not there`, `const el = ${find}; return el && at(el)`)
        await tab.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
        await wait(100)
        if (await tab.evaluate(`return Boolean(${find}?.matches(':hover'))`)) return
        if (Date.now() > end) throw new Error(`The mouse never got onto ${selector}`)
      }
    },
    /** Replaces what is in a field, by typing. */
    fill: async (label, value) => {
      await until(
        `No field called "${label}"`,
        `const el = field(${JSON.stringify(label)}); if (!el || el.disabled) return null; el.scrollIntoView({ block: 'center' }); el.focus(); el.select?.(); return document.activeElement === el`,
      )
      if (value) await tab.send('Input.insertText', { text: value })
      else await page.key('Backspace', 8)
    },
    /** What a field holds now. */
    value: label => tab.evaluate(`${FINDER} return field(${JSON.stringify(label)})?.value ?? null`),
    key: async (key, code) => {
      const event = { key, code: key, windowsVirtualKeyCode: code, ...(key === 'Enter' ? { text: '\r' } : {}) }
      await tab.send('Input.dispatchKeyEvent', { type: 'keyDown', ...event })
      await tab.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event })
    },
    /** Opens a dropdown by its name and takes one of its options. */
    choose: async (label, option) => {
      await tap(
        await until(`No dropdown called "${label}"`, `const el = field(${JSON.stringify(label)}); return el && at(el)`),
      )
      await page.press(option, '[role=option]')
      await until(`The "${label}" dropdown stayed open`, `return !document.querySelector('[role=option]')`)
    },
    /** How far the page can be scrolled sideways. Anything but 0 is a layout that does not fit. */
    overflow: () => tab.evaluate('return document.documentElement.scrollWidth - document.documentElement.clientWidth'),
    screenshot: async () => {
      // A panel caught halfway through fading in looks broken. A spinner never ends, so it is left.
      await tab.evaluate(`document.getAnimations()
        .filter(animation => animation.effect.getComputedTiming().endTime !== Infinity)
        .forEach(animation => animation.finish())`)
      const { data } = await tab.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
      return Buffer.from(data, 'base64')
    },
  }
  await page.goto(url)
  return page
}

/** Says who somebody on another computer is, the first time they open Playbug. */
export async function sayName(page, name) {
  await page.fill('Your name', name)
  await page.press('Continue')
  await page.until('Saying a name went nowhere', `return !field('Your name')`)
}
