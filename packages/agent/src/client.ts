import type { Capsule, CaptureSettings, RedactionOptions, WalkOrders, WalkSeen } from '@playbug/core'

/** Only what the recorder needs, which is all `/api/agent-config` answers with. */
export interface AgentConfig {
  capture: CaptureSettings
  redaction: RedactionOptions
}

/** What a replay link opens: the recorded answers, and none of the report. */
export type Replay = Pick<Capsule, 'id' | 'title' | 'createdAt' | 'environment' | 'exchanges' | 'frames'> & {
  /** Set when the link does the steps by itself. */
  walk?: WalkOrders
}

/**
 * Captured at module load, before the recorder patches anything. Replay is armed
 * with this, so it must not travel through our own interceptor.
 */
const NativeXHR = XMLHttpRequest

/**
 * A capsule is JSON full of repeated markup and response bodies, so gzip takes a
 * typical one to well under a tenth. Worth it for the upload alone, and it is also
 * what keeps a session inside the request-body limit of whatever proxy fronts the
 * server — a limit the tool does not own. The server accepts both encodings.
 */
async function gzip(payload: string): Promise<string | ArrayBuffer> {
  if (typeof CompressionStream === 'undefined') return payload
  try {
    const compressed = new Response(payload).body?.pipeThrough(new CompressionStream('gzip'))
    return compressed ? await new Response(compressed).arrayBuffer() : payload
  } catch {
    // Sending it uncompressed always beats not sending the session.
    return payload
  }
}

/** What the server said, or the best guess at who answered instead of it. */
async function refusal(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: string } | null
  if (response.status === 401) {
    return 'Playbug does not know this app. Put its upload key on the script tag: data-key="playbug_ingest_…", from Settings → Projects.'
  }
  if (response.status === 413) {
    // Not the server's own limit: a proxy in front of it answers before Playbug
    // sees a byte, so nothing here can raise it or report what it is.
    return 'Upload rejected as too large by a proxy in front of the Playbug server — its body limit is too low.'
  }
  return body?.error ?? `Upload failed (${response.status})`
}

/** Thin fetch wrapper around the Playbug API, for a page that embeds the recorder itself. */
export class ApiClient {
  private headers: Record<string, string>

  constructor(
    readonly baseUrl: string,
    /**
     * The project's upload key. It is in the page, so it is not a secret: it can send
     * recordings from that project's own sites and read nothing back.
     */
    key?: string,
  ) {
    this.baseUrl = baseUrl.replace(/\/$/, '')
    this.headers = key ? { authorization: `Bearer ${key}` } : {}
  }

  async postCapsule(payload: string): Promise<{ id: string; url: string }> {
    const body = await gzip(payload)
    const response = await fetch(`${this.baseUrl}/api/capsules`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(typeof body === 'string' ? {} : { 'content-encoding': 'gzip' }),
        ...this.headers,
      },
      body,
    })
    if (!response.ok) throw new Error(await refusal(response))
    return (await response.json()) as { id: string; url: string }
  }

  /** Null leaves the recorder on its defaults, which mask and redact the most. */
  async getAgentConfig(): Promise<AgentConfig | null> {
    try {
      const response = await fetch(`${this.baseUrl}/api/agent-config`, { headers: this.headers })
      if (response.ok) return (await response.json()) as AgentConfig
      console.warn(`[playbug] this project's recording settings were not read: ${await refusal(response)}`)
    } catch (error) {
      console.warn('[playbug] the Playbug server did not answer, so the default recording settings are in use:', error)
    }
    return null
  }
}

/**
 * The replay token in this page's address. `?baton=` is the pre-rename spelling; it
 * no longer opens anything, and is still read so that the page says so.
 */
export function replayTokenIn(search: string): string | null {
  const params = new URLSearchParams(search)
  return params.get('playbug') ?? params.get('baton')
}

/**
 * Replay must be armed before the app's first request, and a blocking script
 * has no async escape hatch — so the recording is fetched synchronously. The token
 * is the whole credential: a cookie could not follow it onto a dev server.
 * ponytail: sync XHR on purpose; move to a service worker if it ever stalls.
 */
export function fetchReplaySync(baseUrl: string, token: string, run = 0): { replay: Replay } | { error: string } {
  try {
    const xhr = new NativeXHR()
    xhr.open(
      'GET',
      `${baseUrl.replace(/\/$/, '')}/api/replay/${encodeURIComponent(token)}${run ? `?run=${run}` : ''}`,
      false,
    )
    xhr.send()
    const body = JSON.parse(xhr.responseText) as Replay & { error?: string }
    return xhr.status === 200 ? { replay: body } : { error: body.error ?? `The server answered ${xhr.status}.` }
  } catch {
    return { error: `The Playbug server at ${baseUrl} did not answer.` }
  }
}

/** What a walk saw, sent past our own interceptor. Says why when it did not arrive. */
export function postResult(baseUrl: string, token: string, run: number, seen: WalkSeen): Promise<string | null> {
  return new Promise(resolve => {
    const xhr = new NativeXHR()
    xhr.open('POST', `${baseUrl.replace(/\/$/, '')}/api/replay/${encodeURIComponent(token)}/result`)
    xhr.setRequestHeader('content-type', 'application/json')
    xhr.timeout = 15_000
    xhr.onload = () => resolve(xhr.status === 200 ? null : `the server answered ${xhr.status}.`)
    xhr.onerror = xhr.ontimeout = () => resolve('the Playbug server did not answer.')
    xhr.send(JSON.stringify({ run, seen }))
  })
}
