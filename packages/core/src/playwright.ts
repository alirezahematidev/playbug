import { isAsset } from './assets.js'
import type { ActionEntry, Capsule, Exchange } from './capsule.js'
import { endpointOf } from './network.js'
import { settled } from './walk.js'

/**
 * A recorded session as a Playwright test: the same clicks, against the same answers.
 *
 * It fails while the bug is there and passes once it is gone, so the bug report becomes the
 * regression test nobody had to write. It is a file somebody reads and commits, so it is
 * written to be edited: names from the page, one line per step, and the API in one place.
 */

const str = (value: string): string => {
  const quoted = JSON.stringify(value).replaceAll("'", "\\'").replaceAll('\\"', '"')
  return `'${quoted.slice(1, -1).replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029')}'`
}
/** For a comment, where a line break would end it and start running. */
const line = (text: string): string => text.replace(/[\r\n\u2028\u2029]+/g, ' ').trim()

/** `describeElement` writes one of four shapes. Each is the best locator for what it names. */
function locator(target: string): string {
  const testId = /^\[(.+)\]$/.exec(target)?.[1]
  if (testId) return `page.getByTestId(${str(testId)})`
  if (target.startsWith('#')) return `page.locator(${str(`[id="${target.slice(1).replaceAll('"', '\\"')}"]`)})`
  const labelled = /^([a-z][\w-]*) "(.*)"$/s.exec(target)
  if (!labelled) return `page.locator(${str(target)}).first()`
  const [, tag = '', label = ''] = labelled
  // The recorder keeps 40 characters, so a label that long is only how the text begins.
  const name = str(label)
  if (tag === 'button' || tag === 'a') return `page.getByRole('${tag === 'a' ? 'link' : 'button'}', { name: ${name} })`
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return `page.getByLabel(${name})`
  return `page.locator('${tag}').filter({ hasText: ${name} }).last()`
}

function step(action: ActionEntry, previous: ActionEntry | undefined): string | null {
  // Which of several that read the same. The recorder counts from none, and leaves the first one out.
  const target = action.nth
    ? `${locator(action.target).replace(/\.(?:first|last)\(\)$/, '')}.nth(${action.nth})`
    : locator(action.target)
  switch (action.kind) {
    case 'click':
      return `await ${target}.click()`
    case 'input':
      if (action.detail === 'true') return `await ${target}.check()`
      if (action.detail === 'false') return `await ${target}.uncheck()`
      if (action.detail === '«redacted»')
        return `await ${target}.fill('') // Playbug never records this value: put one here`
      return `await ${target}.fill(${str(action.detail ?? '')})`
    case 'key':
      return `await ${target}.press(${str(action.detail ?? 'Enter')})`
    case 'submit':
      // The click or the key just before it is what submitted.
      return previous && action.t - previous.t < 500 ? null : `await ${target}.press('Enter')`
    case 'note':
      return `// Marked by the reporter: ${line(action.target)}`
    case 'scroll':
      return null
    case 'route':
      return action.detail === 'page reloaded' ? 'await page.reload()' : null
  }
  return null
}

const pathOf = (url: string): string => {
  try {
    const { pathname, search } = new URL(url)
    return pathname + search
  } catch {
    return url.startsWith('/') ? url : '/'
  }
}

const contentType = (exchange: Exchange): string =>
  Object.entries(exchange.resHeaders).find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? 'application/json'

/** A body over this makes a test nobody can open. The call is left to the real server, and the file says so. */
const MAX_BODY = 200_000

export function toPlaywright(
  capsule: Pick<Capsule, 'title' | 'environment' | 'actions' | 'exchanges' | 'logs'> &
    Partial<Pick<Capsule, 'expected' | 'actual' | 'steps'>>,
  sessionUrl?: string,
): string {
  const actions = settled([...capsule.actions].sort((a, b) => a.t - b.t))
  const start = actions.find(action => action.kind === 'route')?.target ?? capsule.environment.url
  const calls = capsule.exchanges.filter(exchange => !isAsset(exchange)).sort((a, b) => a.t - b.t)
  const answers = calls.filter(exchange => !exchange.truncated && (exchange.resBody?.length ?? 0) <= MAX_BODY)
  const left = calls.filter(exchange => !answers.includes(exchange))
  const errors = capsule.logs.filter(log => log.level === 'error').slice(0, 3)
  const { w, h } = capsule.environment.viewport

  const body = actions.map((action, i) => step(action, actions[i - 1])).filter((text): text is string => text !== null)
  const recorded = answers.map(exchange =>
    exchange.failed
      ? `  { method: ${str(exchange.method)}, path: ${str(pathOf(exchange.url))}, failed: true },`
      : `  { method: ${str(exchange.method)}, path: ${str(pathOf(exchange.url))}, status: ${exchange.status}, type: ${str(contentType(exchange))}, body: ${str(exchange.resBody ?? '')} },`,
  )

  return `import { expect, test } from '@playwright/test'

// ${line(capsule.title)}
${sessionUrl ? `// Recorded by Playbug: ${line(sessionUrl)}\n` : ''}${capsule.expected ? `// Expected: ${line(capsule.expected)}\n` : ''}${capsule.actual ? `// What happened: ${line(capsule.actual)}\n` : ''}
// What the API answered in that session, in order. The page is served these and never the real one.
const answers: { method: string; path: string; status?: number; type?: string; body?: string; failed?: boolean }[] = [
${recorded.join('\n')}
]
${left.length ? `\n// Too large to put in a test, so these go to the real server:\n${left.map(exchange => `//   ${line(endpointOf(exchange))}`).join('\n')}\n` : ''}
test.use({ viewport: { width: ${w}, height: ${h} } })

test(${str(line(capsule.title))}, async ({ page }) => {
  const thrown: string[] = []
  page.on('pageerror', error => thrown.push(error.message))

  const asked = new Map<string, number>()
  await page.route('**/*', async route => {
    const request = route.request()
    if (!['fetch', 'xhr'].includes(request.resourceType())) return route.fallback()
    const { pathname, search } = new URL(request.url())
    const same = (path: string) => answers.filter(answer => answer.method === request.method() && answer.path === path)
    // The same address first, then the same path whatever its query was.
    const known = same(pathname + search)
    const matches = known.length
      ? known
      : answers.filter(answer => answer.method === request.method() && answer.path.split('?')[0] === pathname)
    if (!matches.length) return route.fallback()
    const key = \`\${request.method()} \${known.length ? pathname + search : pathname}\`
    const turn = asked.get(key) ?? 0
    asked.set(key, turn + 1)
    // Asked again after the last answer, it says the last one again.
    const answer = matches[Math.min(turn, matches.length - 1)]!
    if (answer.failed) return route.abort()
    await route.fulfill({ status: answer.status, contentType: answer.type, body: answer.body })
  })

  // baseURL in playwright.config.ts decides which server this opens.
  await page.goto(${str(pathOf(start))})
${body.map(text => `  ${text}`).join('\n')}

  // Fails while the bug is there.${errors.length ? ' The session recorded:' : ''}
${errors.map(error => `  //   ${line(error.text).slice(0, 160)}\n`).join('')}  await page.waitForLoadState('networkidle')
  expect(thrown).toEqual([])
${capsule.expected ? `  // Then say what should be on the page instead: ${line(capsule.expected)}\n` : ''}})
`
}
