import { describe, expect, it } from 'vitest'
import { describeEnvironment, describeJourney, pagesVisited, toReport } from './environment.js'

const env = (userAgent: string, rest: Record<string, unknown> = {}) =>
  describeEnvironment({
    url: 'https://staging.acme.com/checkout',
    route: '/checkout',
    viewport: { w: 390, h: 844, dpr: 3 },
    userAgent,
    ...rest,
  } as never)

/** Real strings, copied from real browsers. A hand-written one proves nothing. */
const AGENTS = {
  chromeMac:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36',
  edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0',
  safari:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  iphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  android:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/UD1A.230803.041) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36',
  frozenAndroid:
    'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36',
  firefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0',
}

describe('describeEnvironment', () => {
  it('names the browser, not the four other browsers every UA claims to be', () => {
    expect(env(AGENTS.chromeMac).browser).toBe('Chrome 141')
    // Edge and Opera both say "Chrome" too, and both mean it less.
    expect(env(AGENTS.edge).browser).toBe('Edge 141')
    expect(env(AGENTS.safari).browser).toBe('Safari 18')
    expect(env(AGENTS.firefox).browser).toBe('Firefox 130')
  })

  it('reads the operating system, kernel versions translated', () => {
    expect(env(AGENTS.edge).platform).toBe('Windows 10 or 11')
    expect(env(AGENTS.chromeMac).platform).toBe('macOS 10.15.7')
    expect(env(AGENTS.iphone).platform).toBe('iOS 17.5.1')
    expect(env(AGENTS.android).platform).toBe('Android 14')
    expect(env(AGENTS.firefox).platform).toBe('Linux')
  })

  it('names the device, including the model when Android still gives one', () => {
    expect(env(AGENTS.iphone).device).toBe('iPhone')
    expect(env(AGENTS.android).device).toBe('Pixel 8')
    // Chrome froze the model to "K". That is not a device, so do not print it as one.
    expect(env(AGENTS.frozenAndroid).device).toBe('Android phone')
    expect(env(AGENTS.chromeMac).device).toBe('Desktop')
  })

  it('never invents what the string does not say', () => {
    const facts = env('some-crawler/1.0')
    expect(facts.browser).toBe('Unknown')
    expect(facts.platform).toBe('Unknown')
    expect(facts.version).toBe('Unknown')
  })

  it("carries the project's own word for the site when there is one", () => {
    const facts = describeEnvironment(
      { url: 'https://shop.acme.com/x', route: '/x', viewport: { w: 1, h: 1, dpr: 1 }, userAgent: '' },
      'staging',
    )
    expect(facts.environment).toBe('Staging — shop.acme.com')
  })

  it('names the environment the project gave the site, and never guesses one from the host', () => {
    expect(env(AGENTS.chromeMac).environment).toBe('staging.acme.com')
    expect(env(AGENTS.chromeMac, { url: 'http://localhost:5173/x' }).environment).toBe('localhost:5173')
    expect(env(AGENTS.chromeMac, { url: 'https://shop.acme.com/x' }).environment).toBe('shop.acme.com')
  })

  it('carries the build and the viewport it was recorded at', () => {
    const facts = env(AGENTS.iphone, { build: 'web-1.4.2' })
    expect(facts.version).toBe('web-1.4.2')
    expect(facts.screen).toBe('390×844 @3x')
  })
})

describe('toReport', () => {
  const capsule = {
    id: 'abc123',
    createdAt: Date.parse('2026-09-06T08:00:00Z'),
    title: 'Checkout does nothing',
    note: 'Only with an expired card.',
    reporter: 'Marcus',
    severity: 'major',
    status: 'open',
    tags: ['checkout'],
    durationMs: 12_000,
    errorCount: 1,
    environment: {
      url: 'https://staging.acme.com/cart',
      route: '/cart',
      viewport: { w: 1280, h: 800, dpr: 2 },
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/141.0.0.0 Safari/537.36',
    },
    exchanges: [
      { id: '1', t: 10, method: 'GET', url: '/api/cart', status: 200, duration: 40, resBody: 'x'.repeat(200_000) },
      { id: '2', t: 20, method: 'POST', url: '/api/pay', status: 500, duration: 90, resBody: '{"error":"declined"}' },
    ],
    logs: [{ t: 21, level: 'error', text: 'TypeError: x is not a function' }],
    actions: [{ t: 5, kind: 'click', target: 'button.pay' }],
    // The two that make a capsule megabytes.
    domEvents: Array.from({ length: 4000 }, (_, i) => ({ type: 3, data: 'y'.repeat(200), i })),
    shots: [{ id: 's1', t: 1, image: `data:image/webp;base64,${'z'.repeat(300_000)}`, w: 800, h: 600 }],
    untracked: [],
    observed: [],
    frames: [],
    redacted: ['authorization'],
  } as unknown as Parameters<typeof toReport>[0]

  const report = toReport(capsule, 'https://playbug.local/c/abc123')

  it('leaves out what makes a capsule too big to read', () => {
    const size = JSON.stringify(report).length
    const whole = JSON.stringify(capsule).length
    // The DOM recording, the screenshots and a 200's body are the megabytes.
    expect(size).toBeLessThan(whole / 100)
    expect(JSON.stringify(report)).not.toContain('data:image/webp')
    expect(JSON.stringify(report)).not.toContain('x'.repeat(1000))
  })

  it('keeps what a developer opens it for', () => {
    expect(report.title).toBe('Checkout does nothing')
    expect(report.session).toBe('https://playbug.local/c/abc123')
    expect(report.steps).toEqual([{ t: 5, kind: 'click', target: 'button.pay' }])
    expect(report.counts).toMatchObject({ requests: 2, failed: 1, consoleErrors: 1, domEvents: 4000 })
    // Every request, without bodies — the shape of the session.
    expect(report.requests).toHaveLength(2)
  })

  it('keeps the body of what failed, which is usually the answer', () => {
    expect(report.failedRequests).toEqual([
      { t: 20, method: 'POST', url: '/api/pay', status: 500, duration: 90, response: '{"error":"declined"}' },
    ])
  })

  it('says what was stripped, so nobody hunts for a header that was never sent', () => {
    expect(report.redacted).toEqual(['authorization'])
  })
})

describe('the pages a session moved through', () => {
  const route = (t: number, target: string, detail?: string) => ({
    t,
    kind: 'route' as const,
    target,
    ...(detail ? { detail } : {}),
  })

  it('is the route steps, in order, and nothing else', () => {
    const actions = [
      route(0, 'https://shop.test/cart', 'recording started'),
      { t: 1, kind: 'click' as const, target: 'button.pay' },
      route(2, 'https://shop.test/checkout'),
    ]
    expect(pagesVisited(actions).map(page => page.url)).toEqual([
      'https://shop.test/cart',
      'https://shop.test/checkout',
    ])
  })

  it('drops a repeat of the page already showing', () => {
    // A reload and a replaceState both land where you already are. Three rows
    // saying "went to /cart" is noise, not history.
    const actions = [
      route(0, 'https://shop.test/cart', 'recording started'),
      route(5, 'https://shop.test/cart', 'page reloaded'),
      route(9, 'https://shop.test/pay'),
      route(12, 'https://shop.test/cart'),
    ]
    expect(pagesVisited(actions).map(page => page.url)).toEqual([
      'https://shop.test/cart',
      'https://shop.test/pay',
      // Revisited later, which is a real step and not a duplicate.
      'https://shop.test/cart',
    ])
  })

  it('names the host once, and again the moment it changes', () => {
    // The whole point: a session that went out to a payment provider and came
    // back has to read as three places, not as five anonymous paths.
    expect(
      describeJourney([
        route(0, 'https://shop.test/cart', 'recording started'),
        route(2, 'https://shop.test/checkout'),
        route(6, 'https://pay.test/session/99', 'moved here'),
        route(9, 'https://pay.test/session/99/3ds'),
        route(20, 'https://shop.test/thanks', 'moved here'),
      ]),
    ).toEqual([
      'https://shop.test/cart',
      '/checkout',
      'https://pay.test/session/99',
      '/session/99/3ds',
      'https://shop.test/thanks',
    ])
  })

  it('still renders a capsule recorded before the URL was kept', () => {
    // Those carry a bare path in `target`. There is no origin to compare and
    // nothing to hide, so they come back exactly as they were stored.
    expect(describeJourney([route(0, '/cart', 'recording started'), route(4, '/checkout')])).toEqual([
      '/cart',
      '/checkout',
    ])
  })

  it('has nothing to say about a session that never navigated', () => {
    expect(describeJourney([{ t: 1, kind: 'click', target: 'button.pay' }])).toEqual([])
  })
})
