/**
 * Choosing an element on the page: the one that is wrong, or the one whose text must not
 * leave. Everything here runs inside somebody's app, so the click that chooses never
 * reaches it, and nothing of ours is left behind.
 */

export interface Picked {
  selector: string
  /** What it says, for a person to recognise it by. */
  text: string
  box: { x: number; y: number; w: number; h: number }
  /** Each piece of text in it, which is how the recording holds them. */
  texts: string[]
}

/** The agent leaves clicks in here out of the recording, and rrweb leaves the overlay out of the replay. */
export const markOverlay = (element: HTMLElement): void => {
  element.dataset.playbugOverlay = ''
  element.classList.add('rr-block')
}

const only = (selector: string, element: Element): boolean => {
  const found = element.ownerDocument.querySelectorAll(selector)
  return found.length === 1 && found[0] === element
}

/** The shortest selector that finds this element and nothing else, preferring names somebody chose. */
export function selectorOf(element: Element): string {
  const steps: string[] = []
  for (let at: Element | null = element; at; at = at.parentElement) {
    const tag = at.tagName.toLowerCase()
    const testId = ['data-testid', 'data-test', 'data-cy'].find(name => at?.getAttribute(name))
    const own = testId
      ? `[${testId}="${CSS.escape(at.getAttribute(testId) as string)}"]`
      : at.id
        ? `#${CSS.escape(at.id)}`
        : ''
    if (own) {
      const selector = [own, ...steps].join(' > ')
      if (only(selector, element)) return selector
    }
    const twins = [...(at.parentElement?.children ?? [])].filter(({ tagName }) => tagName === at?.tagName)
    steps.unshift(twins.length > 1 ? `${tag}:nth-of-type(${twins.indexOf(at) + 1})` : tag)
  }
  return steps.join(' > ')
}

const squash = (text: string): string => text.replace(/\s+/g, ' ').trim()

export function describe(element: Element): Picked {
  const { x, y, width, height } = element.getBoundingClientRect()
  const texts: string[] = []
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  while (walker.nextNode() && texts.length < 200) {
    const parent = walker.currentNode.parentElement?.tagName
    const text = squash(walker.currentNode.nodeValue ?? '')
    if (text && parent !== 'SCRIPT' && parent !== 'STYLE') texts.push(text)
  }
  for (const field of [element, ...element.querySelectorAll('input, textarea')]) {
    const value = 'value' in field && typeof field.value === 'string' ? squash(field.value) : ''
    if (value && field.getAttribute('type') !== 'password') texts.push(value)
  }
  // A field is known by its label. What somebody typed in it is theirs.
  const typed = element.matches('input, textarea, select')
  return {
    selector: selectorOf(element).slice(0, 1000),
    text: squash(
      element.getAttribute('aria-label') ??
        (typed ? (element.getAttribute('placeholder') ?? element.getAttribute('name') ?? '') : texts.join(' ')),
    ).slice(0, 200),
    box: { x: Math.round(x), y: Math.round(y), w: Math.round(width), h: Math.round(height) },
    texts,
  }
}

let open: (() => void) | null = null

/** Resolves with nothing when somebody pressed Esc, or opened another one over it. */
export function pick(hint: string): Promise<Element | null> {
  open?.()
  return new Promise(resolve => {
    const root = document.createElement('div')
    markOverlay(root)
    root.style.cssText = 'position:fixed;inset:0;z-index:2147483647;cursor:crosshair;touch-action:none'
    const box = document.createElement('div')
    // Two rings, so it reads on a light page and on a dark one.
    box.style.cssText =
      'position:fixed;display:none;pointer-events:none;border:2px solid #ffe066;border-radius:4px;background:rgba(255,224,102,.16);box-shadow:0 0 0 1px rgba(20,18,16,.6)'
    const label = document.createElement('div')
    label.textContent = hint
    label.style.cssText =
      'position:fixed;top:12px;left:50%;transform:translateX(-50%);padding:6px 12px;border-radius:8px;background:#10121d;color:#eceefb;font:500 13px/1.4 system-ui,sans-serif;pointer-events:none;white-space:nowrap'
    root.append(box, label)
    document.documentElement.append(root)

    const under = (event: PointerEvent | MouseEvent): Element | null =>
      document
        .elementsFromPoint(event.clientX, event.clientY)
        .find(element => !element.closest('[data-playbug-overlay]')) ?? null

    const close = (element: Element | null) => {
      document.removeEventListener('keydown', onKey, true)
      root.remove()
      open = null
      resolve(element)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      close(null)
    }
    open = () => close(null)

    root.addEventListener('pointermove', event => {
      const rect = under(event)?.getBoundingClientRect()
      box.style.display = rect ? 'block' : 'none'
      if (!rect) return
      box.style.left = `${rect.x - 2}px`
      box.style.top = `${rect.y - 2}px`
      box.style.width = `${rect.width}px`
      box.style.height = `${rect.height}px`
    })
    root.addEventListener('click', event => {
      event.preventDefault()
      event.stopPropagation()
      close(under(event))
    })
    // The keys go to whatever has the focus, and that is the side panel until the page is
    // clicked. The panel sends the page a cancel of its own for that.
    document.addEventListener('keydown', onKey, true)
  })
}

export const cancelPick = (): void => open?.()
