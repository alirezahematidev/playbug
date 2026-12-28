import { describe, expect, it } from 'vitest'
import { readReplay, seal, signReplay, unseal } from './crypto.js'
import { mentionsIn } from './people.js'
import { testServer } from './testing.js'

const as = (name: string) => ({ 'x-playbug-name': encodeURIComponent(name) })

describe('somebody on another machine', () => {
  it('reads without a name, and gives one to say anything', async () => {
    const { ask } = await testServer()
    expect((await ask('GET', '/me')).json).toMatchObject({ user: null, alone: false })
    expect((await ask('GET', '/capsules')).status).toBe(200)
    expect((await ask('GET', '/notifications')).json).toEqual({ unread: 0, items: [] })
    expect((await ask('POST', '/views', { name: 'Mine', query: '' })).json.reason).toBe('name')
    expect((await ask('GET', '/me', undefined, as('  '))).json.user).toBeNull()
  })

  it('is one person however their name is typed, and however many requests a page sends', async () => {
    const { ask, services } = await testServer()
    const names = ['سارا احمدی', 'سارا  احمدی ', 'سارا احمدی']
    const found = await Promise.all(names.map(name => ask('PATCH', '/me', {}, as(name))))
    expect(new Set(found.map(({ json }) => json.user.id)).size).toBe(1)
    expect(found[0]?.json.user).toMatchObject({ name: 'سارا احمدی', username: 'سارا.احمدی', owner: false })
    expect(await services.people.list()).toHaveLength(2)
  })

  it('is made by the first thing they do, and not by reading', async () => {
    const { ask, services } = await testServer()
    expect((await ask('GET', '/me', undefined, as('Sara'))).json.user).toBeNull()
    expect(await services.people.list()).toHaveLength(1)
    expect((await ask('PATCH', '/me', {}, as('Sara'))).json.user.name).toBe('Sara')
    expect((await ask('GET', '/me', undefined, as('sara'))).json.user.name).toBe('Sara')
  })

  it('cannot take the name of the owner, or of somebody else', async () => {
    const { ask, owner, person } = await testServer()
    await owner.ask('PATCH', '/me', { name: 'Reza' })
    expect(await ask('GET', '/me', undefined, as('reza'))).toMatchObject({ status: 400, json: { reason: 'name' } })
    const [sara] = [await person('Sara'), await person('Tom')]
    expect((await sara.ask('PATCH', '/me', { name: ' tom ' })).status).toBe(400)
    expect((await sara.ask('PATCH', '/me', { name: 'Sara A' })).json.user).toMatchObject({ name: 'Sara A' })
  })

  it('keeps apart two names that would be mentioned the same way', async () => {
    const { person } = await testServer()
    const people = [await person('Sara A'), await person('Sara-A')]
    expect(people.map(({ user }) => user.username)).toEqual(['sara.a', 'sara.a2'])
  })
})

describe('mentions', () => {
  it('are names after an @, in any alphabet, and not addresses', () => {
    expect(mentionsIn('cc @QA and @sara.ahmadi. Or @سارا.احمدی؟ mail a@admin.test')).toEqual([
      'QA',
      'sara.ahmadi',
      'سارا.احمدی',
    ])
  })
})

describe('what is signed and sealed', () => {
  it('opens a sealed value only with its key, in its place', () => {
    const sealed = seal('key one', 'workspace/jira', 'سری ✓')
    expect(sealed).not.toContain('سری')
    expect(unseal('key one', 'workspace/jira', sealed)).toBe('سری ✓')
    expect(() => unseal('key two', 'workspace/jira', sealed)).toThrow('authenticate')
    expect(() => unseal('key one', 'project:x/jira', sealed)).toThrow('authenticate')
    expect(() => unseal('key one', 'workspace/jira', `${sealed.slice(0, -2)}AA`)).toThrow('authenticate')
    expect(seal('key one', 'a', 'same')).not.toBe(seal('key one', 'a', 'same'))
  })

  it('reads a replay link back only untouched, in date and signed here', () => {
    const grant = { capsuleId: 'abc_-1', linkId: 'l1', expiresAt: 2_000_000_000_000 }
    const token = signReplay('key', grant)
    const now = 1_900_000_000_000
    expect(readReplay('key', token, now)).toEqual(grant)
    expect(readReplay('other', token, now)).toBeNull()
    expect(readReplay('key', token.replace('abc', 'abd'), now)).toBeNull()
    expect(readReplay('key', token, 2_000_000_000_001)).toBeNull()
    for (const junk of ['', '.', 'a.b', 'a.b.c.d', 'x'.repeat(5000)]) expect(readReplay('key', junk, now)).toBeNull()
  })
})
