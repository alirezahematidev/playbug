import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createApp } from './app.js'
import { testServer } from './testing.js'

const dir = mkdtempSync(path.join(tmpdir(), 'playbug-dash-'))
mkdirSync(path.join(dir, 'public/assets'), { recursive: true })
writeFileSync(path.join(dir, 'secret.txt'), 'outside')
writeFileSync(path.join(dir, 'public/index.html'), '<html><head></head></html>')
writeFileSync(path.join(dir, 'public/assets/index-abc.js'), 'export {}')
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const { services } = await testServer()
const appAt = (publicUrl: string) =>
  createApp({
    services: { ...services, publicUrl },
    agentPath: path.join(dir, 'public/assets/index-abc.js'),
    dashboardDir: path.join(dir, 'public'),
  })

describe('serving the dashboard', () => {
  it('tells it which path it is mounted on', async () => {
    const page = async (publicUrl: string, host: string) =>
      (await appAt(publicUrl).request('/c/abc', { headers: { host } })).text()
    expect(await page('https://tools.example/playbug', 'tools.example')).toContain('<head><base href="/playbug/">')
    expect(await page('https://playbug.example', 'playbug.example')).toContain('<head><base href="/">')
    // The owner, straight to it, with no proxy to add the path.
    expect(await page('https://tools.example/playbug', 'localhost:4477')).toContain('<head><base href="/">')
  })

  it('keeps hashed files for ever, and answers a missing one with a 404', async () => {
    const app = appAt('https://playbug.example')
    expect((await app.request('/assets/index-abc.js')).headers.get('cache-control')).toContain('immutable')
    // HTML here would be a script that fails to parse and names nothing.
    expect((await app.request('/assets/index-old.js')).status).toBe(404)
    expect((await app.request('/')).headers.get('cache-control') ?? '').not.toContain('immutable')
  })

  it('serves nothing from outside its folder', async () => {
    const app = appAt('https://playbug.example')
    for (const url of ['/%2e%2e%2fsecret.txt', '/..%2fsecret.txt', '/assets/%2e%2e/%2e%2e/%2e%2e/secret.txt']) {
      expect(await (await app.request(url)).text(), url).not.toContain('outside')
    }
    expect((await app.request('/%zz')).status).toBe(404)
  })

  it('serves the recorder to any site, never from a cache', async () => {
    const answer = await appAt('https://playbug.example').request('/b.js', {
      headers: { origin: 'https://shop.example' },
    })
    expect(answer.headers.get('access-control-allow-origin')).toBe('*')
    expect(answer.headers.get('cache-control')).toBe('no-store')
  })

  it('says whether it can take a session', async () => {
    const app = appAt('https://playbug.example')
    expect(await (await app.request('/health')).json()).toMatchObject({ ok: true })
    expect((await app.request('/health/ready')).status).toBe(200)
  })
})
