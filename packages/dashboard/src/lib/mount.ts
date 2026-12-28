/**
 * The path this dashboard is served under, with no trailing slash. `''` at the
 * root.
 *
 * A Playbug can be mounted anywhere: `playbug` puts it at `/`, and a
 * reverse proxy may front it at a path such as `/playbug/`. Three
 * things break under a prefix if nobody accounts for it, and all three fail as
 * something other than an error — which is why they went unnoticed until a
 * session link was opened:
 *
 *   · assets — `/assets/index.js` resolves against the *host* root, hits the app
 *     that lives there, and comes back as its index.html. The browser reports a
 *     MIME type error about a module script, which names none of this.
 *   · the API — `/api/capsules` reaches the app's API, not Playbug's.
 *   · routing — `/playbug/c/abc` does not match the route `/c/:id`, so the session
 *     you asked for renders as the inbox.
 *
 * The server injects `<base href="…/">` into index.html from the address it was opened at, so
 * that tag is the single place the prefix is known, and this reads it back. In
 * dev there is no tag and no prefix, which is the same answer.
 */
export const MOUNT = (document.querySelector('base')?.getAttribute('href') ?? '/').replace(/\/+$/, '')

/** An absolute path within this deploy: `path` must start with a slash. */
export const mounted = (path: string): string => `${MOUNT}${path}`

/** By the address in this browser: for something else on this same computer. */
export const here = (path: string): string => `${location.origin}${mounted(path)}`

let shared: string | null = null
/** The server knows the address other people open. The owner's own browser is on `localhost`. */
export const openedAt = (url: string): void => {
  shared = url
}

/** What to hand someone else: a session in a chat, a tag in an app. */
export const publicUrl = (path: string): string => (shared === null ? here(path) : `${shared}${path}`)
