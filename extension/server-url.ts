/**
 * The address baked into this build, for both bundlers. Refuses a bad one here,
 * because an extension that ships with it looks fine until the first upload fails.
 */
export function serverUrl(): string {
  const url = (process.env.PLAYBUG_SERVER_URL || 'http://localhost:4477').replace(/\/+$/, '')
  if (!/^https?:\/\//.test(url) || !URL.canParse(url)) {
    throw new Error(`PLAYBUG_SERVER_URL is not an http(s) URL: ${url}`)
  }
  return url
}
