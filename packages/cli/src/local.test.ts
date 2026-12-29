import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claim, localName, lockFile, networkAddress, placeExtension, secretKeyIn } from './local.js'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'playbug-local-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('the key', () => {
  it('is made once', () => {
    const key = secretKeyIn(dir)
    expect(key.length).toBeGreaterThanOrEqual(32)
    expect(secretKeyIn(dir)).toBe(key)
  })

  it.skipIf(process.platform === 'win32')('can be read by its owner and nobody else', () => {
    secretKeyIn(dir)
    expect(statSync(path.join(dir, 'secret.key')).mode & 0o777).toBe(0o600)
  })

  it('is never replaced because it looks wrong', () => {
    writeFileSync(path.join(dir, 'secret.key'), 'half-a-key')
    expect(() => secretKeyIn(dir)).toThrow('too short')
    expect(readFileSync(path.join(dir, 'secret.key'), 'utf8')).toBe('half-a-key')
  })
})

describe('one Playbug to a folder', () => {
  const me = { url: 'http://localhost:4477', shared: null }
  const left = (other: object) => writeFileSync(lockFile(dir), JSON.stringify(other))
  const boot = () => (JSON.parse(readFileSync(lockFile(dir), 'utf8')) as { boot: number }).boot

  it('answers with who has it, while they are running', () => {
    expect(claim(dir, me)).toBeNull()
    const other = { pid: process.ppid, url: 'http://localhost:9', shared: null, boot: boot() }
    left(other)
    expect(claim(dir, me)).toEqual(other)
  })

  it('takes over from one that died, was restarted in its place, or left half a file', () => {
    expect(claim(dir, me)).toBeNull()
    const now = boot()
    for (const other of [
      { pid: 2 ** 30, url: 'x', boot: now },
      { pid: process.pid, url: 'x', boot: now },
      // The pid is in use, by something that started after the machine did.
      { pid: process.ppid, url: 'x', boot: now - 86_400 },
    ]) {
      left(other)
      expect(claim(dir, me)).toBeNull()
    }
    writeFileSync(lockFile(dir), '{"pid":')
    expect(claim(dir, me)).toBeNull()
  })
})

describe('the extension', () => {
  it('is copied beside the data, and says when Chrome has to reload it', () => {
    const from = path.join(dir, 'package')
    const to = path.join(dir, 'extension')
    expect(placeExtension(from, to)).toBeNull()

    mkdirSync(from)
    const ship = (version: string) => writeFileSync(path.join(from, 'manifest.json'), JSON.stringify({ version }))
    ship('1.0.0')
    expect(placeExtension(from, to)).toEqual({ updated: null })
    expect(placeExtension(from, to)).toEqual({ updated: null })
    ship('1.1.0')
    expect(placeExtension(from, to)).toEqual({ updated: '1.1.0' })
  })
})

describe('the name to share', () => {
  it('is what the machine calls itself, with nothing of an office domain in it', () => {
    expect(localName('alireza-macbook\n')).toBe('alireza-macbook.local')
    expect(localName('Mac.office.example')).toBe('mac.local')
    expect(localName('DESKTOP-4F2')).toBe('desktop-4f2.local')
  })

  it('is nothing when no browser could open it', () => {
    for (const called of ['', 'localhost', 'my_pc', '-mac', 'رایانه', 'a b']) expect(localName(called)).toBeNull()
  })
})

describe('the address to share', () => {
  const at = (address: string, more = {}) =>
    [{ address, family: 'IPv4', internal: false, netmask: '', mac: '', cidr: null, ...more }] as never

  it('is the one on the real network', () => {
    expect(
      networkAddress({
        lo0: at('127.0.0.1', { internal: true }),
        docker0: at('172.17.0.1'),
        utun3: at('10.8.0.2'),
        en5: at('169.254.10.1'),
        en0: at('192.168.1.20'),
      }),
    ).toBe('192.168.1.20')
  })

  it('is nothing without a network', () => {
    expect(networkAddress({ lo0: at('127.0.0.1', { internal: true }) })).toBeNull()
  })
})
