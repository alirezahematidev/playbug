/**
 * Runs `work` once per key, however many callers ask at the same time: the rest wait on the
 * first one's promise and get its answer. The entry is dropped once it settles, so a failure
 * can be retried.
 */
export function once<T>(inflight: Map<string, Promise<T>>, key: string, work: () => Promise<T>): Promise<T> {
  const running = inflight.get(key)
  if (running) return running
  const started = work().finally(() => inflight.delete(key))
  inflight.set(key, started)
  return started
}
