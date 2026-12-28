import type { ApiClient } from './client.js'
import { escapeHtml, LOOK } from './look.js'
import type { Recorder, RecorderState } from './recorder.js'

/**
 * Fallback UI for the plain <script> install. Vanilla and shadow-DOM isolated
 * on purpose — this runs inside someone else's app, so it cannot ship React or
 * leak a stylesheet. QA using the Chrome extension gets the React side panel
 * instead and never sees this.
 */
const CSS = `${LOOK}
.wrap { position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; color: var(--text); font-size: 13px; line-height: 1.45; }
.pill { display: flex; align-items: center; gap: 8px; background: var(--raised); border: 1px solid var(--line); border-radius: 999px; padding: 5px 5px 5px 14px; box-shadow: var(--pop); font-variant-numeric: tabular-nums; }
.pill button { border-radius: 999px; padding: 4px 12px; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--strong); }
.dot.on { background: var(--danger); animation: pulse 1.4s infinite; }
.dot.replay { background: var(--glow); }
@keyframes pulse { 50% { opacity: .3 } }
@media (prefers-reduced-motion: reduce) { .dot.on { animation: none; } }
.panel { width: min(340px, calc(100vw - 32px)); background: var(--raised); border: 1px solid var(--line); border-radius: 12px; box-shadow: var(--pop); overflow: hidden; }
.hd { display: flex; align-items: center; justify-content: space-between; padding: 8px 8px 8px 14px; border-bottom: 1px solid var(--line); }
.hd b { font-size: 14px; font-weight: 600; }
.bd { padding: 14px; display: grid; gap: 12px; max-height: 64vh; overflow: auto; }
.bd::-webkit-scrollbar { width: 10px; }
.bd::-webkit-scrollbar-thumb { border: 3px solid transparent; border-radius: 99px; background: var(--strong) content-box; }
.stats { display: flex; flex-wrap: wrap; gap: 4px 14px; font-variant-numeric: tabular-nums; color: var(--muted); }
.stats b { color: var(--text); font-weight: 600; }
input, textarea { width: 100%; font: inherit; background: var(--field); border: 1px solid var(--strong); color: var(--text); border-radius: 9px; padding: 7px 10px; }
textarea { resize: none; field-sizing: content; min-height: 60px; max-height: 30vh; }
label, .label { display: grid; gap: 5px; font-weight: 500; }
.picks { display: flex; flex-wrap: wrap; gap: 4px; }
.picks button { flex: 1 1 auto; padding: 5px 8px; font-size: 12px; border-color: var(--line); color: var(--muted); }
.picks button[aria-checked=true] { border-color: var(--accent); background: var(--accent-wash); color: var(--accent); }
.ep { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: center; }
.ep code { overflow-wrap: anywhere; font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; }
.ep > button { padding: 4px 9px; font-size: 12px; }
.ep > button.forced { border-color: var(--warning); color: var(--warning); }
.ep .picks { grid-column: 1 / -1; }
.warn { background: var(--warning-wash); border: 1px solid var(--warning); padding: 8px 10px; border-radius: 9px; font-size: 12px; }
.ok { background: var(--leaf-wash); border: 1px solid var(--leaf); padding: 8px 10px; border-radius: 9px; font-size: 12px; word-break: break-word; }
h4 { margin: 0; font-size: 13px; font-weight: 600; }
`

/** The same words the extension's panel uses for the same thing. */
const MODES = { live: 'Normal', slow: 'Slow', fail: 'Failing', empty: 'Empty', offline: 'Offline' } as const

const SEVERITIES = { blocker: 'Blocker', major: 'Major', minor: 'Minor', trivial: 'Trivial' } as const

/** One of a few, all of them in sight. The page's own `<select>` styles never reach it. */
const picks = (attribute: string, label: string, options: Record<string, string>, chosen: string): string =>
  `<div class="picks" role="radiogroup" aria-label="${escapeHtml(label)}">${Object.entries(options)
    .map(
      ([value, text]) =>
        `<button type="button" role="radio" aria-checked="${value === chosen}" data-${attribute}="${value}">${text}</button>`,
    )
    .join('')}</div>`

const count = (n: number, what: string): string => `<span><b>${n}</b> ${what}${n === 1 ? '' : 's'}</span>`

/** Why a replay is suspect, in the words a developer needs at that moment. */
function staleReason(replay: NonNullable<RecorderState['replay']>): string {
  if (replay.recordedBuild && replay.currentBuild && replay.recordedBuild !== replay.currentBuild) {
    return `Recorded on build ${replay.recordedBuild}, you are running ${replay.currentBuild}. The bug may already be fixed.`
  }
  const days = Math.floor((Date.now() - replay.recordedAt) / 86_400_000)
  return `Recorded ${days} days ago. The app may have moved on since.`
}

const UNTRACKED_LABELS: Record<string, string> = {
  websocket: 'WebSocket traffic',
  eventsource: 'server-sent events',
  serviceworker: 'requests served by the service worker',
}

export function mountWidget(recorder: Recorder, api: ApiClient): void {
  const host = document.createElement('div')
  host.id = 'playbug-widget'
  const root = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = CSS
  const wrap = document.createElement('div')
  wrap.className = 'wrap'
  root.append(style, wrap)
  document.body.append(host)

  let open = false
  let link = ''
  let error = ''
  let sending = false
  /** The request whose behaviour somebody is changing. */
  let choosing = ''
  let state: RecorderState = recorder.state()
  /** What somebody typed, kept outside the markup: a redraw must never cost them the report. */
  const draft = new Map<string, string>()

  const pillView = (seconds: number): string => `<div class="pill">
      <span class="dot ${state.recording ? 'on' : state.replaying ? 'replay' : ''}"></span>
      <span>${state.replaying ? 'Replaying' : state.recording ? `Recording ${seconds}s` : 'Playbug'}</span>
      <button data-a="open">Open</button>
    </div>`

  const replayView = (): string => `<div class="ok">Replaying <b>${escapeHtml(state.replay?.title ?? '')}</b><br>
      ${state.replay?.served ?? 0} served · ${state.replay?.unmatched ?? 0} unmatched</div>
    ${state.replay?.stale ? `<div class="warn">${escapeHtml(staleReason(state.replay))}</div>` : ''}
    ${state.replay?.unmatched ? '<div class="warn">The recording has no answer for the unmatched requests, so they went to the real server. The code may have changed since.</div>' : ''}
    <button data-a="exit">Leave the replay</button>`

  const recordingView = (seconds: number, streams: string, untracked: string): string => `<div class="stats">
      <span><b>${seconds}</b> s</span>${count(state.exchanges, 'request')}${count(state.errors, 'error')}
      ${count(state.actions, 'step')}${streams}</div>
    ${untracked}
    <div class="row">
      <button class="primary" data-a="stop">Stop and report</button>
      <button data-a="mark" aria-keyshortcuts="Control+Shift+M Meta+Shift+M">Mark this moment</button>
    </div>`

  /** The form QA fills in after Stop, and the link it turns into. */
  const reportView = (streams: string, untracked: string): string => `<div class="stats">
      ${count(state.exchanges, 'request')}${count(state.errors, 'error')}${count(state.actions, 'step')}
      ${streams}</div>
    ${untracked}
    ${state.redacted.length ? `<div class="warn">Hidden, and never sent: ${escapeHtml(state.redacted.join(', '))}</div>` : ''}
    <label>Title<input data-f="title" placeholder="Checkout button does nothing"></label>
    <label>What happened<textarea data-f="note" placeholder="Only with an expired card. Third attempt."></textarea></label>
    <div class="label">Severity${picks('severity', 'Severity', SEVERITIES, draft.get('severity') ?? 'major')}</div>
    <label>Your name<input data-f="reporter" value="${escapeHtml(localStorage.getItem('playbug.reporter') ?? '')}"></label>
    ${error ? `<div class="warn">${escapeHtml(error)}</div>` : ''}
    ${
      link
        ? `<div class="ok">${escapeHtml(link)}</div>
           <div class="row"><button data-a="copy">Copy link</button><button data-a="reset">Report another</button></div>`
        : `<div class="row"><button class="primary" data-a="send" ${sending ? 'disabled' : ''}>${sending ? 'Sending…' : 'Send report'}</button><button data-a="reset" ${sending ? 'disabled' : ''}>Discard</button></div>`
    }`

  const idleView = (): string =>
    `<p class="muted">Record the bug once. The developer replays it on their own machine.</p>
     ${
       // The rolling buffer is only worth having if somebody knows it is there:
       // it is what turns "reproduce it again" into "press Record now".
       state.buffered
         ? '<p class="muted">Already saw it? Start and stop. The last seconds of this page go with it.</p>'
         : ''
     }
     <button class="primary" data-a="start">Start recording</button>`

  /** Every API call seen this session, each with a state it can be forced into. */
  const endpointsView = (): string =>
    state.endpoints
      .slice(0, 40)
      .map(
        ({ key, count: times, force }) => `<div class="ep">
          <code>${escapeHtml(key)} <span class="muted">×${times}</span></code>
          <button type="button" class="${force ? 'forced' : ''}" data-choose="${escapeHtml(key)}" aria-expanded="${choosing === key}"
            aria-label="What ${escapeHtml(key)} does: ${MODES[force ?? 'live']}">${MODES[force ?? 'live']}</button>
          ${choosing === key ? picks('mode', `What ${key} does`, MODES, force ?? 'live') : ''}
        </div>`,
      )
      .join('')

  let drawn = ''
  const draw = (html: string): void => {
    if (html === drawn) return
    drawn = html
    const typing = root.activeElement as HTMLInputElement | null
    const name = typing?.getAttribute('data-f')
    const caret = name && typing ? [typing.selectionStart, typing.selectionEnd] : null
    wrap.innerHTML = html
    for (const [key, value] of draft) {
      const input = wrap.querySelector(`[data-f="${key}"]`) as HTMLInputElement | null
      if (input) input.value = value
    }
    if (!name) return
    const again = wrap.querySelector(`[data-f="${name}"]`) as HTMLInputElement | null
    again?.focus()
    if (caret) again?.setSelectionRange(caret[0] ?? null, caret[1] ?? null)
  }

  const render = (): void => {
    const seconds = Math.round(state.elapsedMs / 1000)
    if (!open) {
      draw(pillView(seconds))
      return
    }

    // Said while QA is still here, rather than found by a developer three days
    // later staring at a replay with half the data missing.
    const untracked = state.untracked.length
      ? `<div class="warn">A replay will not have the ${escapeHtml(
          state.untracked.map(t => UNTRACKED_LABELS[t.kind]).join(', '),
        )} from this page, because Playbug cannot record it.</div>`
      : ''
    const streams = state.streams ? `${count(state.streams, 'stream')}` : ''
    const finished = !state.recording && state.exchanges + state.domEvents > 0

    const body = state.replaying
      ? replayView()
      : state.recording
        ? recordingView(seconds, streams, untracked)
        : finished
          ? reportView(streams, untracked)
          : idleView()

    const endpoints = endpointsView()
    draw(`<div class="panel">
      <div class="hd"><b>Playbug</b><button class="quiet" data-a="close" aria-label="Close">✕</button></div>
      <div class="bd">
        ${body}
        ${endpoints ? `<h4>Break something on purpose</h4>${endpoints}` : ''}
      </div>
    </div>`)
  }

  let queued = false
  recorder.subscribe(next => {
    state = next
    if (queued) return
    queued = true
    requestAnimationFrame(() => {
      queued = false
      render()
    })
  })

  const field = (name: string): string =>
    (root.querySelector(`[data-f="${name}"]`) as HTMLInputElement | null)?.value.trim() ?? ''

  wrap.addEventListener('click', event => {
    const pressed = (event.target as HTMLElement).closest('button')
    const { severity, choose, mode } = pressed?.dataset ?? {}
    if (severity) draft.set('severity', severity)
    else if (choose) choosing = choosing === choose ? '' : choose
    else if (mode) {
      recorder.setForce(choosing, mode === 'live' ? undefined : (mode as 'fail'))
      choosing = ''
    } else return
    render()
  })

  wrap.addEventListener('click', async event => {
    const action = (event.target as HTMLElement).closest('[data-a]')?.getAttribute('data-a')
    if (!action) return
    if (action === 'open') open = true
    if (action === 'close') open = false
    if (action === 'start') {
      draft.clear()
      link = ''
      error = ''
      recorder.start()
    }
    if (action === 'stop') recorder.stop()
    if (action === 'mark') recorder.mark()
    if (action === 'reset') {
      draft.clear()
      link = ''
      error = ''
      recorder.discard()
    }
    // Both spellings, or exiting a replay opened from a pre-rename link leaves the
    // param in place and the next load arms replay again.
    if (action === 'exit') location.href = location.href.replace(/[?&](?:playbug|baton)=[^&]*/g, '') || '/'
    if (action === 'copy') {
      // A page on plain http has no clipboard at all.
      error = await (navigator.clipboard?.writeText(link) ?? Promise.reject(new Error('no clipboard'))).then(
        () => '',
        () => 'The browser refused the copy. Select the link above instead.',
      )
    }
    if (action === 'send' && !sending) {
      const reporter = field('reporter')
      localStorage.setItem('playbug.reporter', reporter)
      const written = {
        title: field('title') || 'Untitled',
        note: field('note'),
        severity: draft.get('severity') ?? 'major',
      }
      error = ''
      sending = true
      render()
      try {
        await recorder.settle()
        const capsule = recorder.build({
          title: written.title,
          note: written.note,
          reporter,
          severity: written.severity as 'major',
          tags: [],
        })
        const result = await api.postCapsule(recorder.serialise(capsule))
        link = result.url
      } catch (err) {
        error = (err as Error).message
      } finally {
        sending = false
      }
    }
    render()
  })

  wrap.addEventListener('input', event => {
    const input = event.target as HTMLInputElement
    const name = input.getAttribute('data-f')
    if (name) draft.set(name, input.value)
  })

  render()
  setInterval(() => state.recording && render(), 1000)
}
