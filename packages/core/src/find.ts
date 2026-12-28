import { describeElement } from './redact.js'

/**
 * The way back from the words `describeElement` writes to the element they were written for.
 * Runs inside somebody's app, so it looks at no more than it has to.
 */

/** A page with more than this many of one tag is a page where looking costs a frame. */
const MAX_LOOK = 1_500
const NAMED = /^(\S+) "(.*)"$/s

const attribute = (name: string, value: string) => `[${name}=${JSON.stringify(value)}]`

const onScreen = (element: Element): boolean => element.getClientRects().length > 0

/** Everything on the page that reads the same, in the order it is on the page. */
export function describedAs(target: string, root: ParentNode = document): Element[] {
  const testid = /^\[(.+)\]$/s.exec(target)?.[1]
  const tag = NAMED.exec(target)?.[1] ?? target
  const selector = testid
    ? ['data-testid', 'data-test', 'data-cy'].map(name => attribute(name, testid)).join(',')
    : target.startsWith('#')
      ? attribute('id', target.slice(1))
      : /^[a-z][\w-]*$/.test(tag)
        ? tag
        : null
  if (!selector) return []
  return [...root.querySelectorAll(selector)]
    .slice(0, MAX_LOOK)
    .filter(element => onScreen(element) && describeElement(element) === target)
}

/** Which one of the elements that read like it this is. Undefined for the first, which is nearly always. */
export function nthOf(element: Element | null): number | undefined {
  if (!element?.tagName) return undefined
  const at = describedAs(describeElement(element)).indexOf(element)
  return at > 0 ? at : undefined
}

const plain = (text: string) => text.replace(/\d+/g, '0').toLowerCase()

/**
 * The element a recorded step was done to, on a page whose code may have changed since. The
 * exact words first, then the same words with another number in them ("Cart (2)"), then the
 * same words on another kind of element: a `div` that became a `button` is usually the fix.
 */
export function findDescribed(target: string, nth = 0, root: ParentNode = document): Element | null {
  const exact = describedAs(target, root)
  if (exact.length) return exact[nth] ?? exact.at(-1) ?? null
  const [, tag, label] = NAMED.exec(target) ?? []
  if (!tag || !label) return null
  const reads = (selector: string) =>
    [...root.querySelectorAll(selector)]
      .slice(0, MAX_LOOK)
      .find(element => onScreen(element) && plain(NAMED.exec(describeElement(element))?.[2] ?? '') === plain(label))
  return reads(tag) ?? reads('button, a, input, [role=button], [role=link], [role=tab], [role=option]') ?? null
}
