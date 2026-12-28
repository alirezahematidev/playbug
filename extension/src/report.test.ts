import type { Capsule, Exchange, Failure } from '@playbug/core'
import { failureSignature } from '@playbug/core'
import { describe, expect, it } from 'vitest'
import {
  applyHides,
  capsuleFailures,
  culpritOf,
  finish,
  type Form,
  hiddenCounts,
  settled,
  stepsFrom,
  suggestSeverity,
  suggestWords,
  warningsFor,
  withNotes,
} from './report'

const exchange = (over: Partial<Exchange> = {}): Exchange => ({
  id: 'e1',
  t: 100,
  method: 'POST',
  url: 'https://shop.test/api/checkout?who=Sara%20Ahmadi',
  status: 500,
  statusText: '',
  reqHeaders: { Authorization: '«redacted»', 'x-name': 'Sara Ahmadi' },
  resHeaders: {},
  reqBody: '{"card_number":"«redacted»","name":"Sara Ahmadi"}',
  resBody: '{"error":"boom"}',
  duration: 12,
  failed: false,
  initiator: 'fetch',
  ...over,
})

const capsule = (over: Partial<Capsule> = {}): Capsule => ({
  id: 'abc123',
  createdAt: 1,
  title: '',
  note: '',
  steps: '',
  expected: '',
  actual: '',
  area: '',
  pointed: [],
  reporter: '',
  severity: 'major',
  status: 'open',
  tags: [],
  environment: {
    url: 'https://shop.test/cart/Sara%20Ahmadi',
    route: '/cart',
    viewport: { w: 1, h: 1, dpr: 1 },
    userAgent: 'x',
  },
  exchanges: [],
  logs: [],
  actions: [],
  domEvents: [],
  shots: [],
  untracked: [],
  observed: [],
  frames: [],
  redacted: [],
  errorCount: 0,
  durationMs: 5000,
  ...over,
})

const form: Form = {
  title: ' Pay now does nothing ',
  steps: '',
  expected: '',
  actual: '',
  note: '',
  severity: 'major',
  area: '',
  assigneeId: '',
  culprit: null,
  jira: false,
  labels: [],
  epic: '',
  sprint: '',
  jiraAssignee: '',
  tester: '',
  announce: true,
  addTo: null,
  isNew: false,
  hides: [],
}

describe('steps', () => {
  it('reads like something a person wrote', () => {
    expect(
      stepsFrom([
        { t: 0, kind: 'route', target: '/cart', detail: 'recording started' },
        { t: 1, kind: 'click', target: 'button "Checkout"' },
        { t: 2, kind: 'click', target: '#card-number' },
        { t: 3, kind: 'input', target: '#card-number', detail: '••••' },
        { t: 4, kind: 'click', target: 'button "Pay now"' },
        { t: 5, kind: 'click', target: 'button "Pay now"' },
        { t: 6, kind: 'click', target: 'button "Pay now"' },
        { t: 7, kind: 'note', target: 'Marked by QA' },
      ]),
    ).toBe('1. Open /cart\n2. Press “Checkout”\n3. Fill in “card number”\n4. Press “Pay now” three times')
  })

  it('uses the words on the button, and leaves out an address that never changes', () => {
    const pay = { t: 2, kind: 'click' as const, target: '#pay', detail: 'Pay now' }
    const open = (target: string) => ({ t: 1, kind: 'route' as const, target })
    expect(stepsFrom([open('https://shop.test/cart?a=1'), pay])).toBe('1. Open /cart?a=1\n2. Press “Pay now”')
    expect(stepsFrom([open('https://shop.test/cart'), open('https://bank.test/3ds')])).toBe(
      '1. Open https://shop.test/cart\n2. Open https://bank.test/3ds',
    )
  })
})

describe('the culprit', () => {
  const recorded = capsule({
    exchanges: [exchange()],
    logs: [
      { t: 50, level: 'warn', text: 'careful' },
      { t: 220, level: 'error', text: 'TypeError: total is undefined' },
    ],
  })

  it('finds what was ticked while recording, and names a console line by its place', () => {
    const live: Failure = { kind: 'console', ref: '219:TypeError', t: 219, label: 'TypeError: total is undefined' }
    const found = settled(live, capsuleFailures(recorded))
    expect(culpritOf(found)).toEqual({ kind: 'console', ref: '1', label: 'TypeError: total is undefined' })
    expect(failureSignature({ ...recorded, culprit: culpritOf(found) })).toBe('TypeError: total is undefined')
  })

  it('suggests how bad it is, and why', () => {
    expect(suggestSeverity(capsuleFailures(recorded), null)).toEqual({
      severity: 'blocker',
      why: 'because the server failed',
    })
    expect(suggestSeverity([], null).severity).toBe('minor')
  })
})

describe('what a developer will find missing', () => {
  const ids = (over: Partial<Capsule>, live = true, ignored = 0, shots = 0, bytes = 0) =>
    warningsFor({ capsule: capsule(over), live, ignored }, shots, 1000, bytes).map(({ id }) => id)
  const observed = [{ t: 1, url: 'https://shop.test/api/a', duration: 1, initiator: 'fetch' as const }]

  it('says so when there is nothing, or nothing but a picture', () => {
    expect(ids({})).toEqual(['empty'])
    expect(ids({}, true, 0, 1)).toEqual(['shot-only'])
  })
  it('says when the page, the answers or every request is missing', () => {
    expect(ids({ exchanges: [exchange()] })).toEqual(['page'])
    expect(ids({ domEvents: [{}], observed })).toEqual(['requests'])
    expect(ids({ domEvents: [{}] }, true, 3)).toEqual(['ignored'])
    expect(ids({ domEvents: [{}], exchanges: [exchange()] }, true, 0, 0, 900)).toEqual(['size'])
  })
  it('is quiet when there is nothing to say', () => {
    expect(ids({ domEvents: [{}], exchanges: [exchange()] })).toEqual([])
    const before = observed.map(call => ({ ...call, t: -400 }))
    expect(ids({ domEvents: [{}], exchanges: [exchange()], observed: before })).toEqual([])
  })
})

describe('hiding', () => {
  const recorded = capsule({
    exchanges: [exchange(), exchange({ id: 'e2', url: 'https://shop.test/api/other?token=%C2%ABredacted%C2%BB' })],
    redacted: ['authorization', 'card_number', 'token'],
    logs: [{ t: 1, level: 'log', text: 'hello Sara Ahmadi' }],
    domEvents: [
      {
        type: 2,
        data: {
          node: {
            tagName: 'p',
            attributes: { class: 'Sara Ahmadi', title: 'Sara Ahmadi' },
            childNodes: [
              { type: 3, textContent: ' Sara  Ahmadi ' },
              { type: 3, textContent: '12' },
              { type: 3, textContent: 'Total 12' },
              { type: 3, isStyle: true, textContent: '.a{content:"Sara Ahmadi"}' },
            ],
          },
        },
      },
    ],
  })

  it('counts what the recorder took out', () => {
    expect(hiddenCounts(recorded)).toEqual([
      { name: 'authorization', times: 2, header: true },
      { name: 'card_number', times: 2, header: false },
      { name: 'token', times: 1, header: false },
    ])
  })

  it('takes a piece of text out of everywhere, however it was spelled', () => {
    const out = applyHides(recorded, [{ id: '1', kind: 'text', label: 'Sara', texts: ['Sara Ahmadi', '12'] }])
    const rest = JSON.stringify({ ...out, domEvents: [] })
    expect(rest).not.toContain('Sara')
    expect(out.environment.url).toBe('https://shop.test/cart/«redacted»')
    const flagged = { ...recorded, environment: { ...recorded.environment, flags: { plan: 'for Sara Ahmadi' } } }
    const hidden = applyHides(flagged, [{ id: '1', kind: 'text', label: 'Sara', texts: ['Sara Ahmadi'] }])
    expect(hidden.environment.flags).toEqual({ plan: 'for «redacted»' })
    expect(JSON.stringify(out.domEvents)).toBe(
      JSON.stringify([
        {
          type: 2,
          data: {
            node: {
              tagName: 'p',
              attributes: { class: 'Sara Ahmadi', title: '«redacted»' },
              childNodes: [
                { type: 3, textContent: '«redacted»' },
                { type: 3, textContent: '«redacted»' },
                { type: 3, textContent: 'Total 12' },
                { type: 3, isStyle: true, textContent: '.a{content:"Sara Ahmadi"}' },
              ],
            },
          },
        },
      ]),
    )
    expect(recorded.exchanges[0]?.reqBody).toContain('Sara')
  })

  it('drops both bodies of a request, and only that one', () => {
    const out = applyHides(recorded, [{ id: '1', kind: 'request', label: 'POST /api/checkout', exchangeId: 'e1' }])
    expect(out.exchanges[0]).toMatchObject({ reqBody: undefined, resBody: undefined, truncated: true })
    expect(out.exchanges[1]?.reqBody).toBeDefined()
    expect(out.redacted).toContain('POST /api/checkout (hidden by the reporter)')
  })
})

describe('the finished report', () => {
  const startedAt = 1_800_000_000_000
  const note = { id: 'n', at: startedAt + 1200, origin: 'https://shop.test', label: 'Should say 12', near: '' }

  it('puts marks and pointed elements where they happened', () => {
    const pointed = { selector: '#total', nodeId: 7, text: 'NaN', box: { x: 1, y: 2, w: 3, h: 4 } }
    const out = withNotes(capsule(), [{ ...note, pointed }], startedAt)
    expect(out.pointed).toEqual([{ ...pointed, t: 1200, shouldBe: 'Should say 12' }])
    expect(out.actions).toEqual([{ t: 1200, kind: 'note', target: 'Should say 12', detail: 'NaN' }])
  })

  it('carries the words, and puts a screenshot at its moment', () => {
    const held = { id: 'abc123', at: 1, capsule: capsule(), startedAt, live: true, ignored: 0, shots: [] }
    const shot = { id: 's', t: startedAt + 900, image: 'data:', w: 1, h: 1 }
    const out = finish(held, form, [shot, { ...shot, t: startedAt + 99_000 }], 'Sara')
    expect(out).toMatchObject({ title: 'Pay now does nothing', reporter: 'Sara', culprit: null })
    expect(out.shots.map(({ t }) => t)).toEqual([900, 5000])
  })
})

describe('a title to start from', () => {
  const pay = { t: 100, kind: 'click' as const, target: 'button "Pay now"' }
  const refused: Failure = { kind: 'request', ref: 'e1', t: 140, method: 'POST', label: '/api/checkout', status: 500 }

  it('is what was pressed just before it failed', () => {
    expect(suggestWords([{ t: 5, kind: 'click', target: 'button "Menu"' }, pay], [refused], null)).toEqual({
      title: '“Pay now” does not work',
      actual: 'Sending checkout failed: server error.',
    })
  })
  it('is their own words when they wrote some', () => {
    const mark = { t: 90, kind: 'note' as const, target: 'The total is wrong' }
    expect(suggestWords([pay, mark], [], null)).toEqual({ title: 'The total is wrong', actual: '' })
  })
  it('does not blame a press from long before', () => {
    expect(suggestWords([pay], [{ ...refused, t: 60_000 }], null)?.title).toBe('Sending checkout does not work')
  })
  it('is nothing when nothing went wrong', () => {
    expect(suggestWords([pay, { t: 101, kind: 'note', target: 'Marked by QA' }], [], null)).toBeNull()
  })
})
