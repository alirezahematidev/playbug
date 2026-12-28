import { describe, expect, it } from 'vitest'
import { asCapsules, builtIn, readInbox, writeInbox } from './inbox-query'

const round = (text: string) => writeInbox(readInbox(new URLSearchParams(text)))

describe('the inbox in its address', () => {
  it('says the same list the same way, whatever order it was written in', () => {
    expect(round('severity=major&q=%2Fcheckout+500&status=open')).toBe('q=%2Fcheckout+500&status=open&severity=major')
    for (const view of builtIn) expect(round(view.query)).toBe(view.query)
  })
  it('drops what it does not know, rather than asking the server for it', () => {
    expect(round('status=open,nonsense&severity=worst&ticket=maybe&env=moon')).toBe('status=open')
  })
  it('keeps "me" as a word until it asks, so a shared view is the reader’s own', () => {
    const query = readInbox(new URLSearchParams('assignee=me&ticket=no'))
    expect(asCapsules(query, 'u1', 'p1')).toMatchObject({ assignee: 'u1', hasJira: false, project: 'p1' })
    expect(writeInbox(query)).toBe('assignee=me&ticket=no')
  })
})
