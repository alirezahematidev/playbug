import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { testServer } from './testing.js'

/**
 * What older recorders send, written out by hand on purpose. An agent inside somebody's app
 * is not upgraded when the server is, so these are the wire format as it was, and building
 * them from today's schema would only prove that today's schema agrees with itself.
 * Never edit one to make a test pass.
 */
const environment = {
  url: 'https://staging.shop.example/cart',
  route: '/cart',
  viewport: { w: 1440, h: 900, dpr: 2 },
  userAgent: 'Mozilla/5.0',
}

const RECORDERS = {
  /** 0.1.0: no streams, no observed requests, nothing about steps or areas. */
  'the first agent': {
    id: 'first00001',
    createdAt: 1_756_000_000_000,
    title: 'Cart empties itself',
    note: 'happens on the second visit',
    reporter: 'marcus',
    severity: 'major',
    status: 'open',
    tags: ['cart'],
    environment,
    exchanges: [
      {
        id: 'x1',
        t: 120,
        method: 'POST',
        url: 'https://staging.shop.example/api/checkout',
        status: 500,
        statusText: 'Internal Server Error',
        reqHeaders: { 'content-type': 'application/json' },
        resHeaders: { 'content-type': 'application/json' },
        reqBody: '{"cart":1}',
        resBody: '{"message":"stock service unavailable"}',
        duration: 88,
        initiator: 'xhr',
      },
    ],
    logs: [{ t: 130, level: 'error', text: 'TypeError: cart is undefined', stack: 'at Cart (app.js:1:2)' }],
    actions: [{ t: 100, kind: 'click', target: 'button.pay' }],
    domEvents: [{ type: 4, data: { href: environment.url, width: 1440, height: 900 }, timestamp: 1 }],
    shots: [{ id: 's1', t: 0, image: 'data:image/png;base64,iVBORw0KGgo=', w: 10, h: 10 }],
    // Before streams were recorded they were only counted. Nothing sends these kinds now.
    untracked: [{ kind: 'websocket', url: 'wss://staging.shop.example/live', count: 3 }],
    redacted: ['authorization'],
    errorCount: 1,
    durationMs: 4000,
  },
  /** The least anything ever sent: every other key had a default. */
  'a screenshot-only report': {
    id: 'least00001',
    createdAt: 1_756_000_000_000,
    title: 'Logo is stretched',
    environment,
  },
  /** The last one before version 2. */
  'the last v1 agent': {
    id: 'lastv10001',
    createdAt: 1_765_000_000_000,
    title: 'Prices stop updating',
    environment: { ...environment, build: 'b41', timezone: 'Asia/Tehran' },
    exchanges: [
      {
        id: 'x1',
        t: 5,
        method: 'GET',
        url: 'https://staging.shop.example/api/prices',
        status: 0,
        reqHeaders: {},
        resHeaders: {},
        duration: 30,
        failed: true,
      },
    ],
    observed: [{ t: -20, url: 'https://staging.shop.example/api/me', status: 200, duration: 4 }],
    frames: [
      { t: 1, c: 'c1', transport: 'websocket', url: 'wss://staging.shop.example/live', kind: 'open' },
      { t: 9, c: 'c1', transport: 'websocket', url: 'wss://staging.shop.example/live', kind: 'close', code: 1006 },
    ],
    jira: null,
  },
}

describe('recorders older than this server', () => {
  let server: Awaited<ReturnType<typeof testServer>>
  let admin: Awaited<ReturnType<typeof server.person>>
  let key: string
  beforeAll(async () => {
    server = await testServer()
    admin = server.owner
    key = (await admin.ask('GET', `/projects/${server.project.id}/ingest-key`)).json.key
  })
  afterAll(() => server.services.sql.close())

  it.each(Object.entries(RECORDERS))('%s is accepted, and every part of it can be read back', async (_, sent) => {
    const answer = await server.ask('POST', '/capsules', sent, {
      authorization: `Bearer ${key}`,
      origin: 'https://staging.shop.example',
    })
    expect(answer.status).toBe(201)
    const { json } = await admin.ask('GET', `/capsules/${sent.id}`)
    expect(json).toMatchObject(sent)
    // What the dashboard reads without asking whether it is there.
    for (const list of [
      'exchanges',
      'logs',
      'actions',
      'domEvents',
      'shots',
      'untracked',
      'observed',
      'frames',
      'pointed',
    ]) {
      expect(json[list], list).toBeInstanceOf(Array)
    }
    expect(json).toMatchObject({ steps: expect.any(String), area: expect.any(String), severity: expect.any(String) })
  })
})
