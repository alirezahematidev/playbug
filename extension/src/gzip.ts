/**
 * Capsules are JSON full of repeated markup and response bodies, so gzip takes a
 * typical one to well under a tenth. That is what keeps a session inside the
 * request-body limit of whatever proxy fronts the Playbug server — ingress-nginx
 * defaults to 1 MiB, which almost no real session fits in. Servers accept plain
 * JSON too, so an older one still takes an upload from this extension.
 */
export async function gzip(payload: string): Promise<string | ArrayBuffer> {
  if (typeof CompressionStream === 'undefined') return payload
  try {
    const compressed = new Response(payload).body?.pipeThrough(new CompressionStream('gzip'))
    return compressed ? await new Response(compressed).arrayBuffer() : payload
  } catch {
    // Sending it uncompressed always beats losing QA's session.
    return payload
  }
}
