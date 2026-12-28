/** Entry for the plain <script> install: recorder + fallback widget + replay. */
import { ApiClient } from './client.js'
import { Recorder } from './recorder.js'
import { replayInto } from './replay.js'
import { mountWidget } from './widget.js'

declare global {
  interface Window {
    /** `key` is the project's upload key. `data-key` on the script tag says the same. */
    __PLAYBUG__?: { server?: string; build?: string; key?: string }
    __playbug?: Recorder
  }
}

const script = document.currentScript as HTMLScriptElement | null
const config = window.__PLAYBUG__ ?? {}
// The folder b.js came from, not its origin: a proxy may serve Playbug under a path.
const server = config.server ?? (script?.src ? new URL('.', script.src).href.replace(/\/$/, '') : location.origin)

const api = new ApiClient(server, config.key ?? script?.dataset.key)
const recorder = new Recorder({ serverOrigin: server, build: config.build ?? script?.dataset.build })
window.__playbug = recorder

// Load the recording before patching the network, then arm replay immediately
// after — the app's first request must already be covered.
// `install()` only observes — console, errors, clicks. The page's `fetch` and
// `XMLHttpRequest` stay untouched until a recording starts or a replay arms (see
// `Recorder.patch`): the interceptor's XHR proxy broke Snowplow on the dev deploy
// for everybody, recording or not.
replayInto(recorder, server, () => recorder.install())

// The project's capture and redaction settings, applied as soon as they arrive.
void api.getAgentConfig().then(remote => remote && recorder.configure(remote))

const mount = () => mountWidget(recorder, api)
if (document.body) mount()
else addEventListener('DOMContentLoaded', mount)
