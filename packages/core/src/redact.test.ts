import { describe, expect, it } from 'vitest'
import { capsuleSchema } from './capsule.js'
import { toCurl } from './har.js'
import { describeElement, redactBody, redactHeaders, redactUrl, requestKey } from './redact.js'

const element = (tag: string, attrs: Record<string, string> = {}, text = '') =>
  ({
    tagName: tag.toUpperCase(),
    id: attrs.id ?? '',
    textContent: text,
    getAttribute: (name: string) => attrs[name] ?? null,
  }) as unknown as Element

describe('redactHeaders', () => {
  it('strips credentials and reports what it took', () => {
    const hit = new Set<string>()
    expect(redactHeaders({ Authorization: 'Bearer abc', Accept: 'json', cookie: 'sid=1' }, hit)).toEqual({
      Authorization: '«redacted»',
      Accept: 'json',
      cookie: '«redacted»',
    })
    expect([...hit].sort()).toEqual(['authorization', 'cookie'])
  })

  it('honours extra headers from settings', () => {
    const hit = new Set<string>()
    redactHeaders({ 'X-Internal-Trace': 'abc' }, hit, { extraHeaders: ['x-internal-trace'] })
    expect([...hit]).toEqual(['x-internal-trace'])
  })
})

describe('redactBody', () => {
  it('strips secrets at any depth in JSON', () => {
    const hit = new Set<string>()
    const out = redactBody(JSON.stringify({ user: { name: 'ada', password: 'hunter2' }, access_token: 't' }), hit)
    expect(JSON.parse(out as string)).toEqual({
      user: { name: 'ada', password: '«redacted»' },
      access_token: '«redacted»',
    })
    expect([...hit].sort()).toEqual(['access_token', 'password'])
  })

  it('strips payment details, not just passwords', () => {
    const hit = new Set<string>()
    const out = redactBody(JSON.stringify({ card: '4111111111111111', cvv: '123', iban: 'DE89', items: [1, 2] }), hit)
    expect(JSON.parse(out as string)).toEqual({
      card: '«redacted»',
      cvv: '«redacted»',
      iban: '«redacted»',
      items: [1, 2],
    })
  })

  it('strips secrets from form-encoded bodies', () => {
    const hit = new Set<string>()
    expect(redactBody('email=a@b.c&password=hunter2', hit)).toBe('email=a@b.c&password=«redacted»')
    expect([...hit]).toEqual(['password'])
  })

  it('leaves innocent payloads untouched', () => {
    const hit = new Set<string>()
    expect(JSON.parse(redactBody('{"items":[1,2],"page":3}', hit) as string)).toEqual({ items: [1, 2], page: 3 })
    expect(hit.size).toBe(0)
  })
})

describe('redactUrl', () => {
  it('strips secrets hiding in the query string', () => {
    const hit = new Set<string>()
    expect(redactUrl('https://api.test/v1/me?token=abc&page=2', hit)).toBe(
      'https://api.test/v1/me?token=%C2%ABredacted%C2%BB&page=2',
    )
    expect([...hit]).toEqual(['token'])
  })

  it('strips every copy of a repeated secret, and the secret after it', () => {
    const hit = new Set<string>()
    const out = redactUrl('https://api.test/me?token=one&token=two&password=three&page=2', hit)
    for (const secret of ['one', 'two', 'three']) expect(out).not.toContain(secret)
    expect(out).toContain('page=2')
    expect([...hit].sort()).toEqual(['password', 'token'])
  })

  it('leaves clean URLs byte-identical', () => {
    expect(redactUrl('https://api.test/v1/me?page=2', new Set())).toBe('https://api.test/v1/me?page=2')
  })
})

describe('requestKey', () => {
  it('normalises so a staging recording matches a localhost replay', () => {
    expect(requestKey('get', 'https://staging.acme.com/api/users?page=1')).toBe('GET /api/users?page=1')
    expect(requestKey('GET', '/api/users?page=1', 'http://localhost:5173/')).toBe('GET /api/users?page=1')
  })
})

describe('describeElement', () => {
  it('prefers test ids, then id, then a readable label', () => {
    expect(describeElement(element('button', { 'data-testid': 'submit' }))).toBe('[submit]')
    expect(describeElement(element('div', { id: 'cart' }))).toBe('#cart')
    expect(describeElement(element('button', {}, '  Pay   now '))).toBe('button "Pay now"')
    expect(describeElement(null)).toBe('(unknown)')
  })
})

const capsule = capsuleSchema.parse({
  id: 'abc123',
  createdAt: 1_700_000_000_000,
  title: 'Checkout fails',
  environment: {
    url: 'https://staging.acme.com/checkout',
    route: '/checkout',
    viewport: { w: 1440, h: 900, dpr: 2 },
    userAgent: 'test',
  },
  exchanges: [
    {
      id: 'e1',
      t: 120,
      method: 'POST',
      url: 'https://staging.acme.com/api/checkout',
      status: 500,
      reqHeaders: { 'content-type': 'application/json' },
      resHeaders: { 'content-type': 'application/json' },
      reqBody: '{"items":[1]}',
      resBody: '{"error":"boom"}',
      duration: 40,
    },
  ],
})

describe('exports the frontend already has tools for', () => {
  it('produces a runnable curl', () => {
    const curl = toCurl(capsule.exchanges[0]!)
    expect(curl).toContain('curl -i -X POST')
    expect(curl).toContain('--data-raw')
  })
})
