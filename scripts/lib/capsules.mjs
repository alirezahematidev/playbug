/** Realistic sessions, for a dashboard that has to be looked at with something in it. */

const REPORTERS = ['sara-qa', 'marcus-qa', 'nadia-qa', 'tom-qa']
const BUILDS = ['web-2.14.0', 'web-2.14.1', 'web-2.15.0-rc1']

const SCENARIOS = [
  {
    title: 'Checkout button does nothing on the third attempt with an expired card',
    note: 'First two attempts show the decline message correctly. The third does nothing at all — no spinner, no error, no network request.',
    route: '/checkout',
    severity: 'blocker',
    tags: ['checkout'],
    errors: ['Uncaught TypeError: Cannot read properties of null (reading "submit")'],
    requests: [
      ['POST', '/api/payments/authorize', 402],
      ['POST', '/api/payments/authorize', 402],
      ['GET', '/api/cart', 200],
    ],
  },
  {
    title: 'Product list goes blank when the catalogue API returns 500',
    note: 'No error state at all. Users think the store is empty rather than broken.',
    route: '/search?q=laptop',
    severity: 'blocker',
    tags: ['search'],
    errors: ['product load failed Error: HTTP 500'],
    requests: [
      ['GET', '/api/products?page=1', 500],
      ['GET', '/api/facets', 200],
    ],
  },
  {
    title: 'Address form loses the postcode when you go back a step',
    note: 'Only when the postcode was autofilled by the browser.',
    route: '/checkout/address',
    severity: 'major',
    tags: ['checkout'],
    errors: [],
    requests: [
      ['GET', '/api/address/validate?postcode=1968917563', 200],
      ['POST', '/api/checkout/address', 200],
    ],
  },
  {
    title: 'Offline state is indistinguishable from an empty cart',
    note: 'On a flaky connection the cart renders as empty. Users think their basket was wiped.',
    route: '/cart',
    severity: 'major',
    tags: ['cart', 'offline'],
    errors: ['Failed to fetch'],
    requests: [['GET', '/api/cart', 0]],
  },
  {
    title: 'Order history pagination skips page 2',
    note: 'Clicking 2 lands on 3. Direct URL works.',
    route: '/account/orders',
    severity: 'minor',
    tags: ['account'],
    errors: [],
    requests: [
      ['GET', '/api/orders?page=1', 200],
      ['GET', '/api/orders?page=3', 200],
    ],
  },
  {
    title: 'Search suggestions flash the previous query for a moment',
    note: 'Race between two in-flight suggestion requests. Cosmetic but looks broken.',
    route: '/search',
    severity: 'trivial',
    tags: ['search'],
    errors: [],
    requests: [
      ['GET', '/api/suggest?q=lap', 200],
      ['GET', '/api/suggest?q=lapt', 200],
      ['GET', '/api/suggest?q=laptop', 200],
    ],
  },
  {
    title: 'Discount code field accepts codes that are already expired',
    note: 'The error only appears after payment is attempted, which is far too late.',
    route: '/checkout',
    severity: 'major',
    tags: ['checkout'],
    errors: [],
    requests: [
      ['POST', '/api/discounts/apply', 200],
      ['POST', '/api/payments/authorize', 409],
    ],
  },
  {
    title: 'Session expires silently and every action fails afterwards',
    note: 'No redirect to login. The page just stops working until you reload.',
    route: '/account',
    severity: 'blocker',
    tags: ['auth'],
    errors: ['Unhandled rejection: Error: Unauthorized', 'refresh token request failed'],
    requests: [
      ['GET', '/api/me', 401],
      ['POST', '/api/auth/refresh', 401],
      ['GET', '/api/orders', 401],
    ],
  },
]

const pick = (list, index) => list[index % list.length]
const uid = () => Math.random().toString(36).slice(2, 12)

export const SEED_HOST = 'staging.shop.internal'

export function makeCapsule(index) {
  const scenario = SCENARIOS[index % SCENARIOS.length]
  const spread = index * 7 + (index % 5) * 3
  const createdAt = Date.now() - spread * 3_600_000
  let clock = 0

  const exchanges = scenario.requests.map(([method, url, status]) => {
    clock += 300 + ((index * 137) % 900)
    const failed = status === 0
    return {
      id: uid(),
      t: clock,
      method,
      url: `https://${SEED_HOST}${url}`,
      status,
      statusText: failed ? 'network failure' : '',
      reqHeaders: { accept: 'application/json', authorization: '«redacted»' },
      resHeaders: failed ? {} : { 'content-type': 'application/json' },
      reqBody: method === 'POST' ? JSON.stringify({ cartId: 'c_8812', token: '«redacted»' }) : undefined,
      resBody: failed
        ? undefined
        : status >= 400
          ? JSON.stringify({ error: status === 402 ? 'card_declined' : 'request_failed', status })
          : JSON.stringify({ ok: true, items: [], page: 1 }),
      duration: 40 + ((index * 53) % 400),
      failed,
      initiator: 'fetch',
    }
  })

  const logs = scenario.errors.map((text, i) => ({
    t: 600 + i * 900,
    level: 'error',
    text,
    stack: `at handleSubmit (checkout.tsx:184:11)\n    at onClick (Button.tsx:42:5)`,
  }))

  const actions = [
    { t: 0, kind: 'route', target: scenario.route, detail: 'recording started' },
    { t: 900, kind: 'click', target: '[primary-cta]' },
    { t: 1800, kind: 'input', target: '[discount-code]', detail: 'SUMMER24' },
    { t: 2600, kind: 'click', target: `button "${scenario.severity === 'blocker' ? 'Pay now' : 'Continue'}"` },
  ]

  return {
    id: uid(),
    createdAt,
    title: scenario.title,
    note: scenario.note,
    reporter: pick(REPORTERS, index),
    severity: scenario.severity,
    status: index % 6 === 0 ? 'triaged' : index % 7 === 0 ? 'in_progress' : 'open',
    tags: scenario.tags,
    environment: {
      url: `https://${SEED_HOST}${scenario.route}`,
      route: scenario.route,
      build: pick(BUILDS, index),
      viewport: index % 3 === 0 ? { w: 390, h: 844, dpr: 3 } : { w: 1512, h: 860, dpr: 2 },
      userAgent:
        index % 3 === 0
          ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'
          : 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/151.0.0.0 Safari/537.36',
      platform: index % 3 === 0 ? 'iPhone' : 'MacIntel',
      language: 'en-GB',
      timezone: 'Asia/Tehran',
    },
    exchanges,
    logs,
    actions,
    domEvents: [],
    redacted: ['authorization', 'token'],
    errorCount: logs.length,
    durationMs: clock + 1200,
    jira: null,
  }
}

/** The page of the story below, as rrweb writes one down. */
const pageOf = total => {
  let id = 1
  const text = textContent => ({ type: 3, textContent, id: ++id })
  const el = (tagName, attributes = {}, ...childNodes) => ({ type: 2, tagName, attributes, childNodes, id: ++id })
  const row = 'display:flex;justify-content:space-between;margin:12px 0'
  const button = el(
    'button',
    {
      style:
        'margin-top:24px;padding:12px 24px;border:0;border-radius:6px;background:#1c2b23;color:#fff;font:600 14px sans-serif',
    },
    text('Pay now'),
  )
  const amount = text(total)
  const body = el(
    'body',
    { style: 'margin:0;padding:40px;font:15px sans-serif;color:#141c18;background:#fff' },
    el('h1', { style: 'font-size:24px' }, text('Payment')),
    el('div', { style: row }, el('span', {}, text('2 × Linen shirt')), el('span', {}, text('84.00'))),
    el('hr'),
    el('div', { style: row }, el('strong', {}, text('Total')), el('strong', {}, amount)),
    button,
  )
  const node = { type: 0, childNodes: [el('html', {}, el('head'), body)], id: 1 }
  return { node, amount: amount.id, button: button.id }
}

/**
 * One session with a cause in it, and something in every tab. The second cart answers with
 * no total, the page reads `total.amount` from it, and the button stops working.
 */
export function makeStory({ broken = true } = {}) {
  const createdAt = Date.now() - 2 * 3_600_000
  const api = `https://${SEED_HOST}/api`
  const cart = total => ({
    id: 'c_1180',
    currency: 'EUR',
    items: [
      { id: 'i_1', name: 'Linen shirt', size: 'M', quantity: 2, price: { amount: 42, currency: 'EUR' } },
      { id: 'i_2', name: 'پیراهن کتان', size: 'L', quantity: 1, price: { amount: 38, currency: 'EUR' } },
    ],
    total,
    shipping: { method: 'post', days: 3, free: true },
  })
  const call = (id, t, method, path, status, body, duration = 80, more = {}) => ({
    id,
    t,
    method,
    url: path.startsWith('http') ? path : `${api}${path}`,
    status,
    reqHeaders: {
      accept: 'application/json',
      authorization: '«redacted»',
      ...(method === 'GET' ? {} : { 'content-type': 'application/json' }),
    },
    resHeaders: status ? { 'content-type': 'application/json', 'x-request-id': `req_${id}` } : {},
    resBody: body === undefined ? undefined : JSON.stringify(body),
    duration,
    initiator: 'fetch',
    ...(status ? {} : { failed: true }),
    ...more,
  })
  const good = { amount: 122, currency: 'EUR' }
  const exchanges = [
    call('me', 300, 'GET', '/me', 200, { id: 'u_7', name: 'Mina', cart: 'c_1180' }, 41),
    call('cart1', 420, 'GET', '/carts/c_1180', 200, cart(good), 84),
    call('style', 500, 'GET', `https://${SEED_HOST}/assets/checkout.js`, 200, undefined, 30, {
      resHeaders: { 'content-type': 'text/javascript' },
    }),
    ...['84', '85', '86', '87', '88'].map((id, i) =>
      call(`stock${i}`, 700 + i * 90, 'GET', `/stock/${id}`, 200, { id, left: i }, 60),
    ),
    call('coupon', 6200, 'POST', '/coupons', 422, { error: 'This code has expired', code: 'SUMMER24' }, 120, {
      reqBody: '{"code":"SUMMER24"}',
    }),
    call('cart2', 6500, 'GET', '/carts/c_1180', 200, cart(broken ? null : good), 96),
    ...(broken
      ? [
          call(
            'pay1',
            9100,
            'POST',
            '/checkout',
            500,
            { error: 'total is null', cart: 'c_1180', token: '«redacted»' },
            1240,
            { reqBody: '{"cart":"c_1180","total":null}' },
          ),
          call(
            'pay2',
            9400,
            'POST',
            '/checkout',
            500,
            { error: 'total is null', cart: 'c_1180', token: '«redacted»' },
            1310,
            { reqBody: '{"cart":"c_1180","total":null}' },
          ),
        ]
      : [
          call('pay1', 9100, 'POST', '/checkout', 201, { order: 'o_55' }, 640, {
            reqBody: '{"cart":"c_1180","total":122}',
          }),
        ]),
    call('ads', 9900, 'GET', 'https://ads.example.com/pixel?ref=undefined', 0, undefined, 15),
  ]
  const { node, amount, button } = pageOf('122.00')
  const at = t => createdAt + t
  return {
    id: uid(),
    createdAt,
    title: broken ? 'Pay button does nothing after a coupon is refused' : 'Paying after a refused coupon, working',
    note: broken ? 'Every time, on staging. بعد از زدن کد تخفیف، دکمه پرداخت دیگر کار نمی‌کند.' : '',
    expected: broken ? 'The order goes through, with the coupon refused' : '',
    actual: broken ? 'The total turns into NaN and the button does nothing' : '',
    reporter: 'Mina',
    severity: 'blocker',
    tags: ['checkout'],
    environment: {
      url: `https://${SEED_HOST}/checkout`,
      route: '/checkout',
      build: 'web-2.14.0',
      viewport: { w: 960, h: 640, dpr: 2 },
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/151.0.0.0 Safari/537.36',
      platform: 'MacIntel',
      language: 'en-GB',
      timezone: 'Europe/Berlin',
      flags: { checkout_v2: 'on' },
    },
    exchanges,
    logs: [
      { t: 900, level: 'info', text: 'cart ready' },
      { t: 6320, level: 'warn', text: 'coupon refused: SUMMER24' },
      ...(broken
        ? [
            {
              t: 6640,
              level: 'error',
              text: "Uncaught TypeError: Cannot read properties of null (reading 'amount')",
              stack:
                "TypeError: Cannot read properties of null (reading 'amount')\n    at Total (src/checkout/Total.tsx:18:31)\n    at renderWithHooks (react-dom.js:1:4821)",
            },
          ]
        : []),
    ],
    actions: [
      { t: 0, kind: 'route', target: `https://${SEED_HOST}/checkout`, detail: 'recording started' },
      { t: 4800, kind: 'input', target: '#coupon', detail: 'SUMMER24' },
      { t: 6100, kind: 'click', target: 'button "Apply"' },
      { t: 9000, kind: 'click', target: 'button "Pay now"' },
      { t: 9350, kind: 'click', target: 'button "Pay now"' },
      ...(broken ? [{ t: 11_000, kind: 'note', target: 'Third press, nothing happens' }] : []),
    ],
    domEvents: [
      { type: 4, timestamp: at(0), data: { href: `https://${SEED_HOST}/checkout`, width: 960, height: 640 } },
      { type: 2, timestamp: at(10), data: { node, initialOffset: { top: 0, left: 0 } } },
      { type: 3, timestamp: at(4800), data: { source: 1, positions: [{ x: 300, y: 200, id: button, timeOffset: 0 }] } },
      ...(broken
        ? [
            {
              type: 3,
              timestamp: at(6650),
              data: { source: 0, texts: [{ id: amount, value: 'NaN' }], attributes: [], removes: [], adds: [] },
            },
          ]
        : []),
      { type: 3, timestamp: at(9000), data: { source: 2, type: 2, id: button, x: 90, y: 300 } },
      {
        type: 3,
        timestamp: at(13_000),
        data: { source: 1, positions: [{ x: 400, y: 300, id: button, timeOffset: 0 }] },
      },
    ],
    pointed: broken
      ? [
          {
            t: 11_500,
            selector: 'button',
            nodeId: button,
            text: 'Pay now',
            box: { x: 40, y: 280, w: 110, h: 42 },
            shouldBe: 'Goes to the receipt',
          },
        ]
      : [],
    culprit: broken ? { kind: 'request', ref: 'pay1', label: 'POST /api/checkout 500' } : null,
    frames: [
      { t: 200, c: 's1', transport: 'websocket', url: `wss://${SEED_HOST}/live`, kind: 'open' },
      {
        t: 2200,
        c: 's1',
        transport: 'websocket',
        url: `wss://${SEED_HOST}/live`,
        kind: 'in',
        data: '{"stock":{"84":3}}',
      },
    ],
    shots: [
      {
        id: 'shot1',
        t: 11_200,
        w: 2,
        h: 1,
        image:
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEElEQVR4nGNkYPj/n4GBgQEADgAC/1n0Z0kAAAAASUVORK5CYII=',
      },
    ],
    observed: [{ t: -900, url: `${api}/config`, status: 200, duration: 33, size: 812, initiator: 'fetch' }],
    redacted: ['authorization', 'token'],
    errorCount: broken ? 1 : 0,
    durationMs: 13_000,
    jira: null,
  }
}
