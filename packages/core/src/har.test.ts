import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import type { Exchange } from './capsule.js'
import { toCurl, toFetch, toHar } from './har.js'

const exchange: Exchange = {
  id: 'a',
  t: 5,
  method: 'POST',
  url: 'https://shop.test/api/pay?x=$HOME',
  status: 500,
  reqHeaders: { 'content-type': 'application/json', 'sec-fetch-mode': 'cors' },
  resHeaders: { 'Content-Type': 'text/plain' },
  reqBody: `{"note":"it's $(echo pwned) \`echo pwned\`"}`,
  resBody: 'no',
  duration: 12,
  initiator: 'fetch',
}

describe('copy as curl', () => {
  it('hands the shell what was recorded, and nothing for it to run', () => {
    // A real shell, with curl swapped for something that prints its arguments.
    const script = `curl() { printf '%s\\0' "$@"; }; ${toCurl(exchange)}`
    const args = execFileSync('sh', ['-c', script], { encoding: 'utf8' }).split('\0')
    expect(args).toContain(exchange.url)
    expect(args).toContain(exchange.reqBody)
    expect(args.join(' ')).not.toContain('sec-fetch-mode')
  })
})

describe('copy as fetch', () => {
  it('is JavaScript that sends the same request', () => {
    const sent: unknown[] = []
    const run = new Function('fetch', `return (async () => { ${toFetch(exchange)} })()`)
    run((...args: unknown[]) => sent.push(...args))
    expect(sent[0]).toBe(exchange.url)
    expect(sent[1]).toMatchObject({ method: 'POST', body: exchange.reqBody })
  })
})

describe('HAR', () => {
  it('carries both bodies, and writes a dead request as status 0', () => {
    const { log } = toHar({
      id: 'abc123',
      title: 't',
      createdAt: 1000,
      exchanges: [exchange, { ...exchange, failed: true }],
    })
    expect(log.entries[0]?.request.postData?.text).toBe(exchange.reqBody)
    expect(log.entries[0]?.response.content).toMatchObject({ text: 'no', mimeType: 'text/plain' })
    expect(log.entries[0]?.startedDateTime).toBe('1970-01-01T00:00:01.005Z')
    expect(log.entries[1]?.response.status).toBe(0)
  })
})
