import { placeOf, readConnection, readWorkspace } from './config'
import { read } from './store'
import { ask } from './tabs'

/**
 * What the toolbar says about a tab with the panel closed: that a recording is running,
 * that something here failed, or why pressing Playbug would not help.
 */

/** Chrome paints a badge itself and knows nothing about our theme. */
const RED = '#c11f45'
const AMBER = '#96500a'
const GREY = '#51577a'

const show = (tabId: number, text: string, color: string, title: string): Promise<unknown> =>
  Promise.all([
    chrome.action.setBadgeText({ tabId, text }),
    chrome.action.setBadgeBackgroundColor({ tabId, color }),
    chrome.action.setBadgeTextColor({ tabId, color: '#ffffff' }),
    chrome.action.setTitle({ tabId, title }),
  ])

export async function paint(tabId: number): Promise<void> {
  try {
    const { url = '' } = await chrome.tabs.get(tabId)
    const [workspace, connection, session] = await Promise.all([
      readWorkspace(),
      readConnection(),
      read<{ id: string } | null>('session', null),
    ])
    if (!/^https?:/.test(url)) return void (await show(tabId, '', GREY, 'Playbug'))
    if (!workspace) return void (await show(tabId, '!', AMBER, 'Playbug is not connected. Press to connect it'))
    if (!placeOf(workspace, url)) return void (await show(tabId, 'off', GREY, 'Playbug is off on this site'))
    if (session) return void (await show(tabId, '●', RED, 'Playbug is recording'))
    if (connection.state !== 'ok') {
      return void (await show(tabId, '!', AMBER, `Playbug: ${connection.error ?? 'the server is not answering'}`))
    }
    const failures = (await ask<number>(tabId, { type: 'playbug:failures' })) ?? 0
    await show(
      tabId,
      failures ? String(Math.min(failures, 99)) : '',
      RED,
      failures ? `Playbug: ${failures} failed on this page` : 'Playbug',
    )
  } catch (error) {
    // Usually a tab that closed while this was being worked out.
    console.warn('[playbug] could not update the toolbar badge:', error)
  }
}

/** The tab in front of every window, after something that is true for all of them changed. */
export async function paintAll(): Promise<void> {
  const tabs = await chrome.tabs.query({ active: true })
  await Promise.all(tabs.map(({ id }) => (id === undefined ? undefined : paint(id))))
}

/** Says a shortcut worked, for somebody who has no panel open to see it in. */
export async function flash(tabId: number, text: string): Promise<void> {
  await show(tabId, text, '#5b3df0', 'Playbug').catch((error: unknown) =>
    console.warn('[playbug] could not flash the toolbar badge:', error),
  )
  setTimeout(() => void paint(tabId), 1500)
}
