import { defaultSettings } from '@playbug/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { eventCard, ticketCard } from './teams.js'
import { testServer } from './testing.js'

/**
 * The mention is the only part of this that can be wrong in a way nobody sees:
 * Teams renders a mention when `<at>Name</at>` in the body matches an entity
 * exactly, and prints the tag as literal text when it does not. So both halves
 * are asserted together, and the no-id case is asserted to carry neither.
 */
const notice = {
  key: 'SHOP-1421',
  url: 'https://jira.internal/browse/SHOP-1421',
  summary: 'Cart empties itself on the address step',
  severity: 'blocker',
}

const card = (extra: object = {}) =>
  // oxlint-disable-next-line typescript/no-explicit-any -- reading into the card's own JSON shape is the point of the test.
  (ticketCard({ ...notice, ...extra }) as any).attachments[0].content

describe('ticketCard', () => {
  it('carries the ticket url in the body as well as on a button', () => {
    const content = card()
    const text = JSON.stringify(content.body)
    expect(text).toContain(notice.url)
    expect(content.actions[0]).toMatchObject({ type: 'Action.OpenUrl', url: notice.url })
  })

  it('pairs the <at> tag with an entity Teams can resolve', () => {
    const content = card({ assignee: { name: 'Sara Karimi', id: 'sara.karimi@example.com' } })
    expect(JSON.stringify(content.body)).toContain('<at>Sara Karimi</at>')
    expect(content.msteams.entities).toEqual([
      {
        type: 'mention',
        text: '<at>Sara Karimi</at>',
        mentioned: { id: 'sara.karimi@example.com', name: 'Sara Karimi' },
      },
    ])
  })

  it('falls back to a plain name rather than an <at> tag nothing backs', () => {
    const content = card({ assigneeName: 'sara.karimi' })
    expect(JSON.stringify(content.body)).not.toContain('<at>')
    expect(JSON.stringify(content.body)).toContain('sara.karimi')
    expect(content.msteams).toBeUndefined()
  })

  it('says so when there is nobody to mention', () => {
    const content = card()
    expect(JSON.stringify(content.body)).toContain('Unassigned')
    expect(content.msteams).toBeUndefined()
  })

  it('offers the session only when the ticket came from one', () => {
    expect(card().actions).toHaveLength(1)
    expect(card({ sessionUrl: 'https://playbug.internal/c/abc' }).actions).toHaveLength(2)
  })
})

/** The channel a project's news goes to, and that nothing it does can fail the work being announced. */
describe('announcing', () => {
  const WORKSPACE = 'https://flow.example.invalid/workspace?sig=workspace-secret'
  const PROJECT = 'https://flow.example.invalid/shop?sig=project-secret'
  const card = () => eventCard({ title: 'A', text: 'B' })

  afterEach(() => vi.restoreAllMocks())

  const setUp = async () => {
    const { services, project } = await testServer()
    const posted = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('ok'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    return { ...services, project, posted, warn }
  }

  it('posts to the project’s own channel, and to the workspace’s when it has none', async () => {
    const { teams, vault, project, posted } = await setUp()
    await vault.put('workspace', 'teams', WORKSPACE)
    await teams.announce(defaultSettings, 'blocker', project.id, card)
    await vault.put(`project:${project.id}`, 'teams', PROJECT)
    await teams.announce(defaultSettings, 'blocker', project.id, card)
    expect(posted.mock.calls.map(call => call[0])).toEqual([WORKSPACE, PROJECT])
  })

  it('stays quiet about an event nobody asked for, and when there is nowhere to post', async () => {
    const { teams, vault, posted } = await setUp()
    expect(await teams.configured(null)).toBe(false)
    await teams.announce(defaultSettings, 'blocker', null, card)
    await vault.put('workspace', 'teams', WORKSPACE)
    await teams.announce({ ...defaultSettings, teams: { events: ['filed'] } }, 'blocker', null, card)
    expect(posted).not.toHaveBeenCalled()
  })

  it('refuses a card over the 256 KB Teams accepts, and says so', async () => {
    const { teams, vault, posted, warn } = await setUp()
    await vault.put('workspace', 'teams', WORKSPACE)
    await teams.announce(defaultSettings, 'blocker', null, () => eventCard({ title: 'A', text: 'x'.repeat(300_000) }))
    expect(posted).not.toHaveBeenCalled()
    expect(warn.mock.calls[0]?.[0]).toContain('256 KB')
  })

  it('logs a refusal without failing, and never logs the address', async () => {
    const { teams, vault, posted, warn } = await setUp()
    await vault.put('workspace', 'teams', WORKSPACE)
    posted.mockResolvedValue(new Response('nope', { status: 403 }))
    await expect(teams.announce(defaultSettings, 'blocker', null, card)).resolves.toBeUndefined()
    expect(warn.mock.calls[0]?.[0]).toContain('403')
    expect(JSON.stringify(warn.mock.calls)).not.toContain('workspace-secret')
  })
})
