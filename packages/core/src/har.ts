import type { Capsule, Exchange } from './capsule.js'

/**
 * Single quotes, because what is inside came off a recorded page. In double quotes a
 * body holding `$(…)` or a backtick runs on the machine of whoever pastes it.
 */
const quote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`

const sendable = (exchange: Exchange): [name: string, value: string][] =>
  Object.entries(exchange.reqHeaders).filter(([name]) => !/^(sec-|host$|content-length$|:)/i.test(name))

/** A runnable curl for one request — the fastest possible handoff for a failing call. */
export function toCurl(exchange: Exchange): string {
  const method = /^[a-z]+$/i.test(exchange.method) ? exchange.method : quote(exchange.method)
  const parts = [`curl -i -X ${method} ${quote(exchange.url)}`]
  for (const [name, value] of sendable(exchange)) parts.push(`  -H ${quote(`${name}: ${value}`)}`)
  if (exchange.reqBody) parts.push(`  --data-raw ${quote(exchange.reqBody)}`)
  return parts.join(' \\\n')
}

/** The same request for a browser console, where it carries the reader's own cookies. */
export function toFetch(exchange: Exchange): string {
  const init = {
    method: exchange.method,
    headers: Object.fromEntries(sendable(exchange)),
    ...(exchange.reqBody ? { body: exchange.reqBody } : {}),
    credentials: 'include',
  }
  return `await fetch(${JSON.stringify(exchange.url)}, ${JSON.stringify(init, null, 2)})`
}

const headerList = (headers: Record<string, string>) =>
  Object.entries(headers).map(([name, value]) => ({ name, value }))

const queryOf = (url: string) => {
  try {
    return [...new URL(url).searchParams].map(([name, value]) => ({ name, value }))
  } catch {
    return []
  }
}

const typeOf = (headers: Record<string, string>): string =>
  Object.entries(headers).find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? 'application/octet-stream'

/** HAR 1.2, which every browser's network panel and most proxies open. Secrets were stripped at capture. */
export function toHar(capsule: Pick<Capsule, 'id' | 'title' | 'createdAt' | 'exchanges'>) {
  return {
    log: {
      version: '1.2',
      creator: { name: 'Playbug', version: '2' },
      pages: [
        {
          startedDateTime: new Date(capsule.createdAt).toISOString(),
          id: capsule.id,
          title: capsule.title,
          pageTimings: {},
        },
      ],
      entries: capsule.exchanges.map(exchange => ({
        pageref: capsule.id,
        startedDateTime: new Date(capsule.createdAt + exchange.t).toISOString(),
        time: exchange.duration,
        request: {
          method: exchange.method,
          url: exchange.url,
          httpVersion: 'HTTP/1.1',
          cookies: [],
          headers: headerList(exchange.reqHeaders),
          queryString: queryOf(exchange.url),
          headersSize: -1,
          bodySize: exchange.reqBody?.length ?? 0,
          ...(exchange.reqBody ? { postData: { mimeType: typeOf(exchange.reqHeaders), text: exchange.reqBody } } : {}),
        },
        response: {
          // 0 is how a browser writes a request that never got an answer.
          status: exchange.failed ? 0 : exchange.status,
          statusText: exchange.statusText ?? '',
          httpVersion: 'HTTP/1.1',
          cookies: [],
          headers: headerList(exchange.resHeaders),
          content: {
            size: exchange.resBody?.length ?? 0,
            mimeType: typeOf(exchange.resHeaders),
            text: exchange.resBody ?? '',
          },
          redirectURL: '',
          headersSize: -1,
          bodySize: -1,
        },
        cache: {},
        timings: { send: 0, wait: exchange.duration, receive: 0 },
        ...(exchange.truncated ? { comment: 'A body was too large to record' } : {}),
      })),
    },
  }
}
