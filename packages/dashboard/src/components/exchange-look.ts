import type { Exchange } from '@playbug/core'

/** Every method has a hue of its own, so a write is seen among reads without reading. */
const methods: Record<string, string> = {
  GET: 'text-info',
  HEAD: 'text-info',
  OPTIONS: 'muted',
  POST: 'text-leaf',
  PUT: 'text-warning',
  PATCH: 'text-warning',
  DELETE: 'text-danger',
}
export const methodTone = (method: string): string => methods[method.toUpperCase()] ?? 'muted'

export const statusTone = (exchange: Pick<Exchange, 'failed' | 'status'>): string => {
  if (exchange.failed || exchange.status === 0 || exchange.status >= 500) return 'text-danger'
  if (exchange.status >= 400) return 'text-warning'
  if (exchange.status >= 300) return 'text-info'
  return 'text-leaf'
}

export const barTone = (exchange: Pick<Exchange, 'failed' | 'status'>): string => {
  if (exchange.failed || exchange.status === 0 || exchange.status >= 500) return 'danger'
  if (exchange.status >= 400) return 'warning'
  if (exchange.status >= 300) return 'info'
  return 'leaf'
}

/**
 * The reason phrase, when the recorder did not keep one. HTTP/2 does not send one
 * at all, so on most modern stacks `statusText` is empty and "500" alone is what a
 * developer would otherwise be reading.
 */
const reasons: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
  301: 'Moved Permanently',
  302: 'Found',
  304: 'Not Modified',
  307: 'Temporary Redirect',
  308: 'Permanent Redirect',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  408: 'Request Timeout',
  409: 'Conflict',
  410: 'Gone',
  413: 'Content Too Large',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Content',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
}

export const statusLine = (exchange: Pick<Exchange, 'failed' | 'status' | 'statusText'>): string =>
  exchange.failed ? 'No answer' : `${exchange.status} ${exchange.statusText || reasons[exchange.status] || ''}`.trim()

export const headerOf = (headers: Record<string, string>, name: string): string | undefined =>
  Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1]
