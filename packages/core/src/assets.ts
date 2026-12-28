/**
 * Whether an exchange is a static asset rather than a call to an API.
 *
 * The interceptor records every `fetch` and `XMLHttpRequest`, and that is right:
 * replay serves back whatever the app asked for, so an app that pulls a chunk, a
 * font or an image through `fetch` needs those back or it renders wrong. It is
 * wrong for the network *table*, where three hundred asset rows bury the four
 * calls the bug is actually in.
 *
 * So this decides what to *show*, never what to record. Nothing upstream of the
 * capsule may use it to drop an exchange.
 *
 * The content type is asked first because it is what the server actually said;
 * the extension is the fallback for an opaque or header-less response. A URL with
 * no extension at all is the ordinary shape of an API route, so it stays.
 */
const ASSET_TYPE =
  /^(image|video|audio|font)\/|^text\/(css|javascript)|^application\/(javascript|x-javascript|ecmascript|font-woff|octet-stream|pdf|zip|wasm)/i

const ASSET_EXTENSION =
  /\.(js|mjs|cjs|css|map|png|jpe?g|gif|webp|avif|svg|ico|bmp|woff2?|ttf|otf|eot|mp4|webm|ogg|mp3|wav|pdf|zip)(?:$|[?#])/i

export function isAsset(exchange: { url: string; resHeaders?: Record<string, string> }): boolean {
  for (const [name, value] of Object.entries(exchange.resHeaders ?? {})) {
    if (name.toLowerCase() !== 'content-type') continue
    return ASSET_TYPE.test(value)
  }
  return ASSET_EXTENSION.test(exchange.url)
}

/**
 * The observed calls with no recorded exchange against them — what the browser's
 * resource timeline saw and the interceptor did not.
 *
 * Two ways a call lands here. It happened before Record was pressed, which is
 * ordinary. Or it happened during the recording and missed the patch anyway: a
 * script holding its own reference to `fetch` or `XMLHttpRequest`, taken before
 * the interceptor was installed, goes on calling the native one, and a worker
 * never meets the patch at all. The second kind is the one somebody goes looking
 * for when a request they watched happen is not in the log, so it must never be
 * filtered out by the sign of `t`.
 *
 * Matched on URL alone: `Observed` carries no method, and a row shown twice is a
 * smaller lie than a row not shown at all.
 */
export function unrecordedCalls<T extends { url: string }>(observed: T[], exchanges: { url: string }[]): T[] {
  const recorded = new Set(exchanges.map(exchange => exchange.url))
  return observed.filter(entry => !recorded.has(entry.url))
}
