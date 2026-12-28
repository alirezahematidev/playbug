/**
 * Tooltips for the dashboard and the panel, drawn by us and not by the browser.
 *
 * One element and one set of listeners for the whole page: a list of a thousand requests
 * wants a tooltip on every row, and a component on each would be paid for a thousand times to
 * show one. An element asks for it with an attribute:
 *
 *   data-tip="Show this moment"      always
 *   data-cut={the whole address}     only while the text on the screen is cut short
 *
 * It is never the only way to learn something: a touch screen has no hover, so a control still
 * needs a name of its own.
 */
const WAIT_MS = 350
/** Moving along a row of icons, the second one is not waited for. */
const WARM_MS = 400
const GAP = 8

const wants = (from: EventTarget | null): HTMLElement | null =>
  from instanceof Element ? from.closest<HTMLElement>('[data-tip], [data-cut]') : null

const cutShort = (el: HTMLElement): boolean =>
  el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 4

/** What to say about this element now, or nothing. */
export function tipOf(el: HTMLElement): string {
  return el.dataset.tip || (el.dataset.cut && cutShort(el) ? el.dataset.cut : '')
}

export function installTips(): () => void {
  const tip = document.createElement('div')
  tip.setAttribute('role', 'tooltip')
  // In the top layer, or a dialog would cover the tooltips of its own buttons.
  tip.popover = 'manual'
  tip.className = 'playbug-tip'
  document.body.append(tip)

  let on: HTMLElement | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let hiddenAt = 0

  const hide = () => {
    clearTimeout(timer)
    if (tip.matches(':popover-open')) {
      tip.hidePopover()
      hiddenAt = Date.now()
    }
    on = null
  }
  const show = (el: HTMLElement) => {
    const text = el.isConnected ? tipOf(el) : ''
    if (!text) return
    tip.textContent = text
    tip.showPopover()
    const target = el.getBoundingClientRect()
    const { width, height } = tip.getBoundingClientRect()
    const above = target.top - height - GAP
    const left = target.left + target.width / 2 - width / 2
    tip.style.top = `${above > 4 ? above : target.bottom + GAP}px`
    tip.style.left = `${Math.max(6, Math.min(innerWidth - width - 6, left))}px`
  }
  const over = (event: Event) => {
    const el = wants(event.target)
    if (el === on) return
    hide()
    if (!el) return
    on = el
    timer = setTimeout(() => show(el), Date.now() - hiddenAt < WARM_MS ? 0 : WAIT_MS)
  }
  const focus = (event: Event) => {
    // A click focuses too, and nobody clicking a button wants it explained.
    if (event.target instanceof Element && event.target.matches(':focus-visible')) over(event)
  }
  const key = (event: KeyboardEvent) => event.key === 'Escape' && hide()

  const listeners: [string, (event: never) => void][] = [
    ['pointerover', over],
    ['focusin', focus],
    ['pointerdown', hide],
    ['focusout', hide],
    ['scroll', hide],
    ['keydown', key],
  ]
  for (const [name, run] of listeners) addEventListener(name, run as EventListener, { capture: true, passive: true })
  return () => {
    clearTimeout(timer)
    for (const [name, run] of listeners) removeEventListener(name, run as EventListener, { capture: true })
    tip.remove()
  }
}
