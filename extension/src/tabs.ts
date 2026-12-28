/** Asks the content script in a tab. Null when there is none, or it did not answer. */
export const ask = <T>(tabId: number, message: Record<string, unknown>): Promise<T | null> =>
  new Promise(resolve => {
    chrome.tabs.sendMessage(tabId, message, response => {
      void chrome.runtime.lastError
      resolve((response as T) ?? null)
    })
  })

/** The tab somebody is looking at. */
export async function activeTab(): Promise<chrome.tabs.Tab | null> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => [])
  return tab ?? null
}
