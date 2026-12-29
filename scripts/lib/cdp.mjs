/**
 * A small CDP client, shared by the scripts under scripts/ that need a real
 * browser. It speaks CDP over `--remote-debugging-pipe` rather than a WebSocket
 * for one reason: Chrome 137+ ignores `--load-extension` whenever
 * `--remote-debugging-port` is open, so the extension harness cannot use a port
 * at all. One transport for both scripts beats two.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'

/** Longer than anything a check asks a page to do. */
const ANSWER_MS = 45_000

export const wait = ms => new Promise(r => setTimeout(r, ms))

/** Waits for a server to answer. A fixed sleep is a guess about a machine that is also running two other suites. */
/** Generous: a busy machine takes its time to start, and no check is about how long. */
export async function untilUp(url, ms = 60_000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(125)) {
    const up = await fetch(`${url}/health`).then(
      r => r.ok,
      () => false,
    )
    if (up) return
  }
  throw new Error(`Nothing answered at ${url}. Run \`pnpm build\` first.`)
}

/** Stops a server and waits for it: it still writes to its directory while it shuts down. */
export async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const gone = new Promise(resolve => child.once('exit', resolve))
  child.kill()
  await Promise.race([gone, wait(5000).then(() => child.kill('SIGKILL'))])
  await gone
}

/** A port nobody is on, from the OS. The suites run side by side, so none may guess. */
export const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })

/**
 * Branded Google Chrome refuses `--load-extension` outright ("not allowed in
 * Google Chrome, ignoring"), so anything loading an extension needs Chrome for
 * Testing. Install one with `npx @puppeteer/browsers install chrome@stable`.
 */
export function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH
  const cache = path.join(process.env.HOME ?? '', '.cache/puppeteer/chrome')
  if (!existsSync(cache)) return null
  for (const build of readdirSync(cache).sort().reverse()) {
    for (const candidate of [
      `${build}/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
      `${build}/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
      `${build}/chrome-linux64/chrome`,
    ]) {
      const full = path.join(cache, candidate)
      if (existsSync(full)) return full
    }
  }
  return null
}

/** The id Chrome gives an extension loaded from a folder: a hash of where the folder is, in the letters a to p. */
const idOf = folder =>
  createHash('sha256')
    .update(realpathSync(folder))
    .digest('hex')
    .slice(0, 32)
    .replace(/./g, digit => 'abcdefghijklmnop'[Number.parseInt(digit, 16)])

/**
 * CDP over the pipe, with flat sessions so every target shares the one channel.
 * `extension` is optional: without it this is just a headless browser. `mouse` is said either way,
 * because a build machine has none and a desk does, and pages are laid out differently for each.
 */
export async function launch(binary, { extension, mouse = true } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'playbug-smoke-'))
  const child = spawn(
    binary,
    [
      '--headless=new',
      `--user-data-dir=${dir}`,
      '--remote-debugging-pipe',
      '--enable-unsafe-extension-debugging',
      '--no-first-run',
      // Hover: 1 is none, 2 is hover. Pointer: 2 is a finger, 4 is a mouse.
      mouse
        ? '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4'
        : '--blink-settings=primaryHoverType=1,availableHoverTypes=1,primaryPointerType=2,availablePointerTypes=2',
      '--no-default-browser-check',
      '--disable-background-timer-throttling',
      ...(extension ? [`--load-extension=${extension}`, `--disable-extensions-except=${extension}`] : []),
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] },
  )
  let stderr = ''
  child.stderr.on('data', d => {
    stderr += d
  })

  const [, , , write, read] = child.stdio
  let nextId = 0
  const pending = new Map()
  const listeners = new Set()
  let buffer = Buffer.alloc(0)
  read.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk])
    let end
    while ((end = buffer.indexOf(0)) !== -1) {
      const message = JSON.parse(buffer.subarray(0, end).toString())
      buffer = buffer.subarray(end + 1)
      const slot = pending.get(message.id)
      if (!slot) {
        // Everything without an id is an event: Runtime.exceptionThrown and
        // friends, which the callers use to fail on a console error.
        for (const listener of listeners) listener(message)
        continue
      }
      pending.delete(message.id)
      if (message.error) slot.rej(new Error(JSON.stringify(message.error)))
      else slot.res(message.result)
    }
  })
  /** A target that goes away takes its answer with it. Without a limit the suite would wait for it, and say nothing. */
  const send = (method, params = {}, sessionId) =>
    new Promise((res, rej) => {
      const id = ++nextId
      const limit = setTimeout(() => {
        pending.delete(id)
        rej(new Error(`Chrome never answered ${method} ${(params.expression ?? JSON.stringify(params)).slice(0, 400)}`))
      }, ANSWER_MS)
      const settled = then => value => {
        clearTimeout(limit)
        then(value)
      }
      pending.set(id, { res: settled(res), rej: settled(rej) })
      write.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`)
    })

  const session = sessionId => ({
    sessionId,
    send: (method, params) => send(method, params, sessionId),
    async evaluate(expression) {
      const result = await send(
        'Runtime.evaluate',
        { expression: `(async () => { ${expression} })()`, awaitPromise: true, returnByValue: true },
        sessionId,
      )
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'evaluate failed')
      return result.result.value
    },
  })

  await send('Target.setDiscoverTargets', { discover: true })
  const attach = async targetId => session((await send('Target.attachToTarget', { targetId, flatten: true })).sessionId)

  // By its whole address: Chrome comes with extensions of its own, and some have a background.js too.
  const background = extension && `chrome-extension://${idOf(extension)}/background.js`

  return {
    stderr: () => stderr,
    /** Every CDP event, for callers that watch one target's console. */
    on: listener => (listeners.add(listener), () => listeners.delete(listener)),
    async targets() {
      return (await send('Target.getTargets')).targetInfos
    },
    /** The extension's worker as Chrome lists it, or nothing while it is stopped. */
    async listedWorker() {
      return (await this.targets()).find(t => t.type === 'service_worker' && t.url === background)
    },
    async worker() {
      for (let i = 0; i < 100; i++) {
        const found = await this.listedWorker()
        if (found) return attach(found.targetId)
        await wait(100)
      }
      throw new Error(`The extension's service worker never started.\n${stderr.slice(-2000)}`)
    },
    /** A tab with its page in it. Handed over any sooner, what a check leaves on the page can go with the blank one before it. */
    async newTab(url) {
      const tab = await attach((await send('Target.createTarget', { url })).targetId)
      if (url === 'about:blank') return tab
      for (const end = Date.now() + 10_000; Date.now() < end; await wait(25)) {
        const there = await tab
          .evaluate("return location.href !== 'about:blank' && document.readyState === 'complete'")
          .catch(() => false)
        if (there) return tab
      }
      throw new Error(`${url} never loaded in a new tab`)
    },
    /**
     * Any other target whose URL contains `match` — an extension page opened as an
     * iframe, say. Those are out-of-process, so they cannot be reached from the
     * page that hosts them and have to be attached to in their own right.
     */
    async find(match) {
      for (let i = 0; i < 100; i++) {
        const found = (await this.targets()).find(t => t.url.includes(match))
        if (found) return attach(found.targetId)
        await wait(100)
      }
      throw new Error(`No target matching ${match} appeared.`)
    },
    close() {
      child.kill('SIGKILL')
      try {
        rmSync(dir, { recursive: true, force: true })
      } catch {}
    },
  }
}

let pictures = 0
/** What a tab looks like, into the folder `SMOKE_SHOTS` names. Nothing when it names none. */
export async function keepPicture(tab, name) {
  const folder = process.env.SMOKE_SHOTS
  if (!folder) return
  mkdirSync(folder, { recursive: true })
  const { data } = await tab.send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(path.join(folder, `${name}-${++pictures}.png`), Buffer.from(data, 'base64'))
}
