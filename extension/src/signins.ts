import type { Preset } from './config'

/**
 * Being signed in is cookies and localStorage. Read and put back from here, so a tester can
 * keep an account by pressing a button instead of copying a session cookie out of DevTools.
 *
 * What is read stays in this browser. It is never part of a report and never goes to Playbug.
 */

async function storageOf(tabId: number): Promise<Record<string, string>> {
  const [ran] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => Object.fromEntries(Object.entries(localStorage)) as Record<string, string>,
  })
  if (!ran?.result) throw new Error('The page did not let Playbug read what it has saved. Reload it and try again.')
  return ran.result
}

/** Who the page in front is signed in as, right now. */
export async function currentSignIn(tab: { id: number; url: string }, name: string): Promise<Preset> {
  const [cookies, storage] = await Promise.all([chrome.cookies.getAll({ url: tab.url }), storageOf(tab.id)])
  if (!cookies.length && !Object.keys(storage).length) {
    throw new Error('This site has saved nothing in the browser, so there is no sign-in to keep. Sign in first.')
  }
  return {
    name,
    site: new URL(tab.url).host,
    storage,
    cookies: cookies.map(cookie => ({
      name: cookie.name,
      value: cookie.value,
      path: cookie.path,
      secure: cookie.secure,
      httpOnly: cookie.httpOnly,
      sameSite: cookie.sameSite,
      // One that belongs to a single host says so by naming no domain.
      ...(cookie.hostOnly ? {} : { domain: cookie.domain }),
      ...(cookie.expirationDate === undefined ? {} : { expirationDate: cookie.expirationDate }),
    })),
  }
}

/**
 * Writes what the page has saved, and is waited for. As a message it raced the reload that
 * comes next, and when the reload won, the page came back as whoever it was before.
 * `null` removes: signing out is as much an account as signing in.
 */
async function writeStorage(tabId: number, storage: Record<string, string | null>): Promise<string[]> {
  const [ran] = await chrome.scripting.executeScript({
    target: { tabId },
    // Chrome drops every `null` on the way into a page, so what goes has a list of its own.
    args: [
      Object.entries(storage).filter((entry): entry is [string, string] => entry[1] !== null),
      Object.keys(storage).filter(key => storage[key] === null),
    ],
    func: (kept: [string, string][], gone: string[]) => {
      const refused: string[] = []
      const attempt = (key: string, work: () => void) => {
        try {
          work()
        } catch {
          // Storage can be off or full. Named to whoever pressed the button, and the rest still lands.
          refused.push(key)
        }
      }
      // What goes, first: the page may be close to what it is allowed to keep.
      for (const key of gone) attempt(key, () => localStorage.removeItem(key))
      for (const [key, value] of kept) attempt(key, () => localStorage.setItem(key, value))
      return refused
    },
  })
  if (!ran?.result) throw new Error('The page did not let Playbug sign it in. Reload it and try again.')
  return ran.result
}

/** Puts the browser into an account. The page has to be reloaded after, because it read these at boot. */
export async function signInAs(
  tab: { id: number; url: string },
  { site, cookies = [], storage }: Omit<Preset, 'name'>,
): Promise<void> {
  let changes = storage ?? {}
  // One kept from here is the whole sign-in, so whatever the account before it left has to go.
  if (site) {
    const [before, now] = await Promise.all([chrome.cookies.getAll({ url: tab.url }), storageOf(tab.id)])
    const kept = new Set(cookies.map(cookie => cookie.name))
    await Promise.all(
      before.filter(({ name }) => !kept.has(name)).map(({ name }) => chrome.cookies.remove({ url: tab.url, name })),
    )
    changes = { ...Object.fromEntries(Object.keys(now).map(key => [key, null])), ...storage }
  }
  const refused: string[] = []
  for (const { name, value, path = '/', secure, ...rest } of cookies) {
    // Chrome answers with nothing, rather than throwing, when it will not keep one.
    const set = await chrome.cookies.set({
      url: tab.url,
      name,
      value,
      path,
      secure: secure ?? tab.url.startsWith('https:'),
      ...rest,
    })
    if (!set) refused.push(name)
  }
  refused.push(...(await writeStorage(tab.id, changes)))
  if (refused.length) {
    throw new Error(`The browser would not keep ${refused.join(', ')}, so this account may not be signed in.`)
  }
}
