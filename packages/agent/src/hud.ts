import type { WalkOrders, WalkStep, WalkVerdict } from '@playbug/core/browser'
import { escapeHtml, LOOK } from './look.js'

/**
 * What somebody watching a walk sees: a pointer that is not theirs, what it is about to do,
 * and how to stop it. In a shadow root, so the app's styles and its own do not meet, and
 * nothing in here counts as something the page says.
 */
export interface Hud {
  /** Waits while it is paused. */
  ready: () => Promise<void>
  step: (at: number, words: string) => void
  /** Moves the pointer there and shows what is about to be pressed. */
  point: (element: HTMLElement, kind: WalkStep['kind']) => Promise<void>
  done: (
    result: { verdict: WalkVerdict['verdict'] | 'done'; why: string },
    next: { session: string; problem: string | null; again?: () => void },
  ) => void
}

const STYLE = `${LOOK}
.bar { position: fixed; left: 50%; bottom: 20px; transform: translateX(-50%); z-index: 2147483647; width: min(460px, calc(100vw - 24px)); padding: 12px 14px; border-radius: 16px; background: var(--raised); color: var(--text); border: 1px solid var(--line); box-shadow: var(--pop); font-size: 13px; line-height: 1.45; }
.top { display: flex; align-items: center; gap: 10px; }
.words { flex: 1; min-width: 0; }
.words b { display: block; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.words span { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
.track { height: 3px; margin-top: 10px; border-radius: 3px; background: var(--line); overflow: hidden; }
.track i { display: block; height: 100%; width: 0; border-radius: 3px; background: linear-gradient(90deg, var(--fill), var(--glow)); transition: width .3s ease; }
.live { width: 9px; height: 9px; flex: none; border-radius: 50%; background: var(--glow); box-shadow: 0 0 0 4px var(--accent-wash); }
.mark { width: 28px; height: 28px; flex: none; display: grid; place-items: center; border-radius: 50%; font-weight: 700; font-size: 15px; }
.fixed { background: var(--leaf-wash); color: var(--leaf); } .broken { background: var(--danger-wash); color: var(--danger); }
.unsure { background: var(--warning-wash); color: var(--warning); } .finished { background: var(--accent-wash); color: var(--accent); }
.end { align-items: flex-start; } .end b { white-space: normal; font-size: 14px; } .end span { display: block; margin-top: 2px; font-size: 13px; }
.row { margin-top: 12px; } a.primary { display: inline-block; text-decoration: none; font-weight: 500; border-radius: 9px; padding: 7px 12px; background: var(--fill); color: var(--on-accent); }
a.primary:hover { background: var(--fill-hover); } a.primary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.hand { position: fixed; left: 0; top: 0; z-index: 2147483646; pointer-events: none; opacity: 0; transition: transform .32s cubic-bezier(.3,.8,.3,1), opacity .2s; filter: drop-shadow(0 3px 6px rgb(0 0 0 / .35)); }
.ring { position: fixed; z-index: 2147483645; pointer-events: none; border: 2px solid var(--accent); border-radius: 8px; box-shadow: 0 0 0 4px var(--accent-wash); opacity: 0; transition: opacity .15s; }
/* Beside the widget's button there is no room for both. */
@media (max-width: 900px) { .bar { bottom: 72px; } }
@media (prefers-reduced-motion: reduce) { .hand, .ring, .track i { transition: none; } }
`

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

export function openHud({ steps, storm, stop }: { steps: number; storm: WalkOrders['storm']; stop: () => void }): Hud {
  const host = document.createElement('div')
  host.id = 'playbug-walk'
  host.dataset.playbugOverlay = ''
  const root = host.attachShadow({ mode: 'open' })
  root.innerHTML = `<style>${STYLE}</style>
    <div class="ring"></div>
    <svg class="hand" width="26" height="26" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 2.5 19.5 12l-6.6 1.3-3.6 6.2z" fill="var(--fill)" stroke="var(--on-accent)" stroke-width="1.6" stroke-linejoin="round"/></svg>
    <div class="bar" role="status" aria-live="polite">
      <div class="top"><i class="live"></i><div class="words"><b></b><span></span></div>
        ${storm ? '' : '<button class="quiet" data-a="pause">Pause</button>'}<button class="quiet" data-a="stop">Stop</button></div>
      <div class="track"><i></i></div>
    </div>`
  const find = <T extends Element>(selector: string) => root.querySelector(selector) as T
  const bar = find<HTMLElement>('.bar')
  const hand = find<HTMLElement>('.hand')
  const ring = find<HTMLElement>('.ring')
  let paused: { promise: Promise<void>; go: () => void } | null = null

  bar.addEventListener('click', event => {
    const action = (event.target as Element).closest<HTMLElement>('[data-a]')?.dataset.a
    if (action === 'stop' || action === 'close') {
      if (action === 'stop') stop()
      paused?.go()
      host.remove()
    }
    if (action === 'pause') {
      const button = find<HTMLButtonElement>('[data-a="pause"]')
      if (paused) {
        paused.go()
        paused = null
        button.textContent = 'Pause'
        return
      }
      let go = () => {}
      const promise = new Promise<void>(resolve => {
        go = resolve
      })
      paused = { promise, go }
      button.textContent = 'Go on'
    }
  })

  const say = (words: string, small: string, part: number) => {
    find('.words b').textContent = words
    find('.words span').textContent = small
    find<HTMLElement>('.track i').style.width = `${Math.round(part * 100)}%`
  }
  if (storm) say(storm.label, `Run ${storm.run + 1} of ${storm.runs}`, storm.run / storm.runs)
  else say('Waiting for the page', `${steps} step${steps === 1 ? '' : 's'} to the bug`, 0)
  document.body.append(host)

  return {
    ready: () => paused?.promise ?? Promise.resolve(),
    step(at, words) {
      if (storm)
        say(storm.label, `Run ${storm.run + 1} of ${storm.runs} · ${words}`, (storm.run + at / steps) / storm.runs)
      else say(words, `Step ${at + 1} of ${steps}`, (at + 1) / steps)
    },
    async point(element, kind) {
      element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      const box = element.getBoundingClientRect()
      const x = box.x + Math.min(box.width / 2, kind === 'input' ? 24 : box.width)
      hand.style.transform = `translate(${x}px, ${box.y + box.height / 2}px)`
      hand.style.opacity = '1'
      ring.style.cssText = `left:${box.x - 4}px;top:${box.y - 4}px;width:${box.width + 8}px;height:${box.height + 8}px;opacity:1`
      // Long enough to see what is about to happen. Nobody watches a storm.
      if (!storm) await wait(420)
      ring.style.opacity = '0'
    },
    done({ verdict, why }, { session, problem, again }) {
      const look = {
        fixed: ['fixed', '✓', 'The bug is gone'],
        broken: ['broken', '✕', 'It still happens'],
        unsure: ['unsure', '?', 'Not sure'],
        done: ['finished', '✓', 'Done'],
      }[verdict]
      hand.remove()
      ring.remove()
      bar.innerHTML = `<div class="top end"><i class="mark ${look[0]}" style="font-style:normal">${look[1]}</i>
          <div class="words"><b>${look[2]}</b><span>${escapeHtml(why)}</span>${
            problem ? `<span>This was not saved on the session: ${escapeHtml(problem)}</span>` : ''
          }</div></div>
        <div class="row"><a class="primary" href="${escapeHtml(session)}" target="_blank" rel="noopener">Open the session</a>
          ${again ? '<button data-a="again">Run it again</button>' : ''}<button class="quiet" data-a="close">Close</button></div>`
      bar.querySelector('[data-a="again"]')?.addEventListener('click', () => again?.())
      if (!host.isConnected) document.body.append(host)
    },
  }
}
