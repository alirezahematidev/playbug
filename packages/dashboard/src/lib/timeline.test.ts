import type { ActionEntry, Exchange, LogEntry } from '@playbug/core'
import { describe, expect, it } from 'vitest'
import { buildTimeline, describeSteps, findProblems, stepBefore, stepsToText } from './timeline'

const exchange = (patch: Partial<Exchange> & Pick<Exchange, 't' | 'url'>): Exchange => ({
  id: `x${patch.t}`,
  method: 'GET',
  status: 200,
  reqHeaders: {},
  resHeaders: {},
  duration: 12,
  initiator: 'fetch',
  ...patch,
})

/** SHOP-1115, as recorded: the page, one click, the save that answered 500. */
const actions: ActionEntry[] = [
  {
    t: 0,
    kind: 'route',
    target: 'https://staging.shop.example/checkout/shipping/',
    detail: 'recording started',
  },
  { t: 1881, kind: 'click', target: 'div "ادامه فرایند خرید"' },
]
const exchanges = [
  exchange({ t: 40, url: 'https://api.shop.example/api/cart/' }),
  exchange({ t: 45, url: 'https://cdn.example/app.js' }),
  exchange({ t: 1887, method: 'POST', status: 500, url: 'https://api.shop.example/api/v4/shipment/save/' }),
]
const logs: LogEntry[] = [
  { t: -8000, level: 'log', text: '[[InTrack]] Session extended' },
  { t: 1900, level: 'error', text: 'TypeError: cannot read properties of undefined' },
]

describe('steps, as sentences', () => {
  it('leads with the label QA saw, not the element it was on', () => {
    expect(describeSteps(actions)[1]).toMatchObject({ verb: 'Clicked', subject: '“ادامه فرایند خرید”', element: 'div' })
  })

  it('says how QA reached a page, and names its host once', () => {
    const steps = describeSteps([
      ...actions,
      { t: 3000, kind: 'route', target: 'https://staging.shop.example/checkout/payment/' },
      { t: 4000, kind: 'route', target: 'https://pay.example/gateway?id=1', detail: 'moved here' },
    ])
    expect(steps[0]).toMatchObject({
      verb: 'Started recording on',
      subject: 'https://staging.shop.example/checkout/shipping/',
    })
    expect(steps[2]).toMatchObject({ verb: 'Went to', subject: '/checkout/payment/', moved: false })
    expect(steps[3]).toMatchObject({ verb: 'Switched to', subject: 'https://pay.example/gateway?id=1', moved: true })
  })

  it('reads what the agent wrote about an input back into words', () => {
    const [typed, ticked, secret] = describeSteps([
      { t: 1, kind: 'input', target: 'input "Search"', detail: 'kurta' },
      { t: 2, kind: 'input', target: '#terms', detail: 'true' },
      { t: 3, kind: 'input', target: '[email]', detail: '«redacted»' },
    ])
    expect(typed).toMatchObject({ verb: 'Typed “kurta” into', subject: '“Search”' })
    expect(ticked).toMatchObject({ verb: 'Checked', subject: '#terms' })
    expect(secret).toMatchObject({ verb: 'Typed into', subject: '[email]', detail: '(value redacted)' })
  })

  it('orders by time even when the capsule does not', () => {
    expect(describeSteps([...actions].reverse()).map(step => step.n)).toEqual([1, 2])
    expect(describeSteps([...actions].reverse())[0]?.kind).toBe('route')
  })
})

describe('the timeline', () => {
  const groups = buildTimeline({ actions, exchanges, logs })

  it('puts each request under the step it followed', () => {
    expect(groups.map(group => group.step?.verb)).toEqual(['Started recording on', 'Clicked'])
    expect(groups[1]?.items.map(item => item.type === 'request' && item.exchange.method)).toEqual(['POST', false])
  })

  it('leaves assets out unless asked, and never a failing one', () => {
    const urls = (list: typeof groups) =>
      list.flatMap(group => group.items.flatMap(item => (item.type === 'request' ? [item.exchange.url] : [])))
    expect(urls(groups)).not.toContain('https://cdn.example/app.js')
    expect(urls(buildTimeline({ actions, exchanges, logs }, { assets: true }))).toContain('https://cdn.example/app.js')
    const broken = [exchange({ t: 50, url: 'https://cdn.example/missing.png', status: 404 })]
    expect(urls(buildTimeline({ actions, exchanges: broken, logs: [] }))).toEqual(['https://cdn.example/missing.png'])
  })

  it('keeps what happened before the first step in a group of its own', () => {
    const early = buildTimeline({ actions, exchanges: [], logs }, { levels: ['log', 'error'] })
    expect(early[0]?.step).toBeUndefined()
    expect(early[0]?.items).toMatchObject([{ type: 'log', index: 0 }])
  })

  it('finds the step an event followed, and nothing for one before them all', () => {
    const steps = describeSteps(actions)
    expect(stepBefore(steps, 1881)?.verb).toBe('Clicked')
    expect(stepBefore(steps, 1880)?.verb).toBe('Started recording on')
    expect(stepBefore(steps, -1)).toBeUndefined()
  })
})

describe('what went wrong', () => {
  it('is the failed calls and the errors, in order, each with its step', () => {
    const problems = findProblems({ actions, exchanges, logs, observed: [] })
    expect(problems.map(problem => problem.type)).toEqual(['request', 'error'])
    expect(problems[0]?.after?.verb).toBe('Clicked')
  })

  it('counts a failure only the browser saw, on a session with no recording', () => {
    const problems = findProblems({
      actions: [],
      exchanges: [],
      logs: [],
      observed: [
        { t: 5, url: 'https://api.example/cart', status: 503, duration: 10, initiator: 'fetch' },
        { t: 6, url: 'https://api.example/user', status: 200, duration: 10, initiator: 'fetch' },
      ],
    })
    expect(problems).toMatchObject([{ type: 'observed', entry: { status: 503 } }])
  })
})

describe('steps as text', () => {
  it('numbers the steps and hangs the failures off them', () => {
    expect(stepsToText({ actions, exchanges, logs })).toBe(
      [
        '1. Started recording on https://staging.shop.example/checkout/shipping/',
        '2. Clicked “ادامه فرایند خرید” (div)',
        '   → POST /api/v4/shipment/save/ → 500 (12ms)',
        '   → console error: TypeError: cannot read properties of undefined',
      ].join('\n'),
    )
  })
})
