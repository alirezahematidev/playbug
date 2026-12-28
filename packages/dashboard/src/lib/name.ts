/**
 * What somebody on another machine is called. There is no account to keep it in, so this browser
 * does, and sends it with every request. The person at Playbug's own machine needs none.
 */
const KEY = 'playbug.name'

/** Storage can be blocked, and then the name lasts as long as the page. */
let name = ((): string => {
  try {
    return localStorage.getItem(KEY) ?? ''
  } catch {
    return ''
  }
})()

export const myName = (): string => name

export function saveMyName(next: string): void {
  name = next.trim()
  try {
    localStorage.setItem(KEY, name)
  } catch (error) {
    console.warn('[playbug] this browser will not remember your name:', error)
  }
}

/** Encoded, because a header holds no Persian. */
export const nameHeader = (): Record<string, string> => (name ? { 'x-playbug-name': encodeURIComponent(name) } : {})
