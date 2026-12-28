import { fetchReplaySync, replayTokenIn } from './client.js'
import { showNotice } from './notice.js'
import type { Recorder } from './recorder.js'
import { startWalk, walking } from './walker.js'

/**
 * Opens the recording this page's address asks for, or the one a walk is in the middle of,
 * and has it answer the app from now on. Says so on the page when it will not open.
 *
 * Both entries come through here, before the app's first request.
 */
export function replayInto(recorder: Recorder, server: string, arm: () => void = () => {}): void {
  const run = new URLSearchParams(location.search).get('playbug-run')
  const asked = walking(replayTokenIn(location.search), run === null ? null : Number(run) || 0)
  const loaded = asked && fetchReplaySync(server, asked.token, asked.run)
  arm()
  if (!asked || !loaded) return
  if ('error' in loaded) return showNotice(loaded.error)
  recorder.loadReplay(loaded.replay)
  const { walk: orders } = loaded.replay
  if (orders) startWalk(recorder, { server, ...asked, replay: loaded.replay, orders })
}
