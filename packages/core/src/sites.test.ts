import { describe, expect, it } from 'vitest'
import { findPlace, findSite, normaliseSite, siteMatches } from './sites.js'

describe('reading a site', () => {
  it('takes what people paste', () => {
    expect(normaliseSite('https://Staging.Shop.ir/cart?x=1')).toBe('staging.shop.ir')
    expect(normaliseSite(' localhost:5173 ')).toBe('localhost:5173')
    expect(normaliseSite('*://*.shop.ir/*')).toBe('*.shop.ir')
  })

  it('refuses anything that would list the whole web', () => {
    for (const bad of [
      '*',
      '*://*/*',
      '*.ir',
      '',
      'https://',
      'shop.*',
      'a b.com',
      '-x.com',
      'chrome://settings',
      'file:///etc',
    ]) {
      expect(normaliseSite(bad), bad).toBeNull()
    }
  })
})

describe('matching a page', () => {
  it('covers subdomains and the apex, and nothing that only ends the same way', () => {
    expect(siteMatches('*.shop.ir', 'https://staging.shop.ir/cart')).toBe(true)
    expect(siteMatches('*.shop.ir', 'https://shop.ir/')).toBe(true)
    expect(siteMatches('*.shop.ir', 'https://evilshop.ir/')).toBe(false)
    expect(siteMatches('shop.ir', 'https://shop.ir.evil.com/')).toBe(false)
  })

  it('reads the host, not the rest of the address', () => {
    expect(siteMatches('shop.ir', 'https://evil.com/?next=shop.ir')).toBe(false)
    expect(siteMatches('shop.ir', 'https://shop.ir@evil.com/')).toBe(false)
    expect(siteMatches('shop.ir', 'file://shop.ir/x')).toBe(false)
  })

  it('pins a port only when one is written', () => {
    expect(siteMatches('localhost:5173', 'http://localhost:5173/')).toBe(true)
    expect(siteMatches('localhost:5173', 'http://localhost:3000/')).toBe(false)
    expect(siteMatches('localhost', 'http://localhost:3000/')).toBe(true)
    expect(siteMatches('shop.ir:443', 'https://shop.ir/')).toBe(true)
  })

  it('prefers the most specific pattern, so staging is not read as production', () => {
    const sites = [
      { pattern: '*.shop.ir', environment: 'production' },
      { pattern: '*.staging.shop.ir', environment: 'dev' },
      { pattern: 'staging.shop.ir', environment: 'staging' },
    ]
    expect(findSite(sites, 'https://staging.shop.ir/')?.environment).toBe('staging')
    expect(findSite(sites, 'https://a.staging.shop.ir/')?.environment).toBe('dev')
    expect(findSite(sites, 'https://www.shop.ir/')?.environment).toBe('production')
    expect(findSite(sites, 'https://other.ir/')).toBeNull()
  })

  it('finds the project by the same rule across all of them', () => {
    const projects = [
      { key: 'ALL', sites: [{ pattern: '*.shop.ir', environment: 'production' }] },
      { key: 'PAY', sites: [{ pattern: 'pay.shop.ir', environment: 'staging' }] },
    ]
    expect(findPlace(projects, 'https://pay.shop.ir/x')?.project.key).toBe('PAY')
    expect(findPlace(projects, 'https://www.shop.ir/x')?.project.key).toBe('ALL')
    expect(findPlace(projects, 'https://bank.ir/')).toBeNull()
  })
})
