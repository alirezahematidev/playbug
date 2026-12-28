import { Fragment, type ReactNode, useMemo } from 'react'
import { cn } from '../lib/cn'

/**
 * QA's note, readable whatever shape it arrived in.
 *
 * A note is typed as plain text in the panel, but it does not stay that way: the
 * link sync and restore both copy the ticket's description back onto the session,
 * and the Jira this runs against stores descriptions as HTML. So one note in six
 * came back as `<p dir="auto">…<br>` and rendered as markup — the developer reading
 * the bug was handed tags to read around, and the product link QA pasted was dead
 * text in the middle of them. Jira's own wiki markup (`{{code}}`, `[label|url]`)
 * turns up the same way from tickets written in Jira.
 *
 * The HTML is parsed by `DOMParser` and never inserted: an inert document runs no
 * scripts and loads nothing, and only its text, its line structure and its http(s)
 * links are read back out into React. Nothing in a note can put markup on this page.
 *
 * `dir="auto"` per block rather than `rtl` for the whole note: the team files in
 * Persian, but a note in English with a trailing period used to render with the
 * period at the front.
 */
export function NoteBody({ note, className }: { note: string; className?: string }) {
  const blocks = useMemo(() => (looksLikeHtml(note) ? fromHtml(note) : fromText(note)), [note])
  return <div className={cn('grid gap-1.5 text-sm leading-relaxed break-words', className)}>{blocks}</div>
}

const HTML_TAG = /<\/?(?:p|br|a|div|span|ul|ol|li|strong|b|em|i|u|code|pre|img|h[1-6]|table|tr|td)\b[^>]*>/i

export const looksLikeHtml = (text: string): boolean => HTML_TAG.test(text)

const safeHref = (href: string | null): string | null => {
  if (!href) return null
  try {
    const url = new URL(href)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null
  } catch {
    return null
  }
}

function Anchor({ href, children }: { href: string; children: ReactNode }) {
  return (
    // `dir="ltr"` isolates the link: a URL with Persian words in it, inside a
    // right-to-left paragraph, otherwise renders with its segments reordered.
    <a
      href={href}
      dir="ltr"
      target="_blank"
      rel="noreferrer noopener"
      className="break-all text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-2 hover:decoration-[var(--accent)]"
    >
      {children}
    </a>
  )
}

/** Text with Jira wiki's inline bits and bare URLs turned into what they mean. */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = []
  // `[label|https://…]`, `{{code}}`, or a bare http(s) URL — whichever comes first.
  const pattern = /\[([^\]|]+)\|(https?:\/\/[^\]\s]+)\]|\{\{(.+?)\}\}|(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)])/g
  let last = 0
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0
    if (at > last) out.push(text.slice(last, at))
    const [whole, label, labelled, code, bare] = match
    const href = safeHref(labelled ?? bare ?? null)
    if (code !== undefined) {
      out.push(
        <code key={at} className="rounded bg-[var(--surface-sunken)] px-1 font-mono text-[0.9em]">
          {code}
        </code>,
      )
    } else if (href) {
      out.push(
        <Anchor key={at} href={href}>
          {label ?? decodeForDisplay(href)}
        </Anchor>,
      )
    } else {
      out.push(whole)
    }
    last = at + whole.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

/**
 * A pasted product link is percent-encoded Persian — sixty characters of `%D8%AA`
 * that tell the reader nothing. The href keeps the encoding; the text shows the
 * words.
 */
function decodeForDisplay(href: string): string {
  try {
    return decodeURI(href)
  } catch {
    return href
  }
}

function fromText(note: string): ReactNode[] {
  return note
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((paragraph, index) => (
      // oxlint-disable-next-line react/no-array-index-key -- paragraphs of an immutable string; they never reorder.
      <p key={index} dir="auto" className="whitespace-pre-wrap">
        {inline(paragraph)}
      </p>
    ))
}

const BLOCK = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'PRE', 'TABLE', 'TR', 'BLOCKQUOTE', 'UL', 'OL'])

const codeClass = 'rounded bg-[var(--surface-sunken)] px-1 font-mono text-[0.9em]'

/** What the walk below hands each tag's handler. */
interface Reader {
  push: (...nodes: ReactNode[]) => void
  /** Starts a new line, unless the current one is still empty. */
  newBlock: () => void
  key: () => number
  walk: (node: Node) => void
}

/**
 * The tags that mean something to a reader. Anything not listed contributes its
 * text and nothing more, and block elements (see `BLOCK`) start a new line.
 */
const tags: Record<string, (element: Element, reader: Reader) => void> = {
  SCRIPT: () => {},
  STYLE: () => {},
  BR: (_, { push, key }) => push(<br key={key()} />),
  IMG: (element, { push, key }) => {
    const alt = element.getAttribute('alt')
    push(<span key={key()} className="muted">{`[image${alt ? `: ${alt}` : ''}]`}</span>)
  },
  A: (element, { push, key }) => {
    const href = safeHref(element.getAttribute('href'))
    const own = element.textContent?.trim() ?? ''
    // A pasted link is its own text, and that text is the percent-encoded form.
    const text = !own || /^https?:\/\//i.test(own) ? decodeForDisplay(own || href || '') : own
    push(
      href ? (
        <Anchor key={key()} href={href}>
          {text}
        </Anchor>
      ) : (
        text
      ),
    )
  },
  LI: (element, reader) => {
    reader.newBlock()
    reader.push('• ')
    element.childNodes.forEach(reader.walk)
    reader.newBlock()
  },
  CODE: (element, { push, key, walk }) => {
    // Inside a <pre> the block is the code; the line structure matters more there.
    if (element.parentElement?.tagName === 'PRE') return element.childNodes.forEach(walk)
    push(
      <code key={key()} className={codeClass}>
        {element.textContent}
      </code>,
    )
  },
  STRONG: (element, { push, key }) => push(<strong key={key()}>{element.textContent}</strong>),
  B: (element, { push, key }) => push(<strong key={key()}>{element.textContent}</strong>),
}

/**
 * HTML, read into paragraphs. Block elements and `<br>` decide the lines; inline
 * formatting is kept where it means something to a reader (links, code, bold),
 * and everything else contributes its text and nothing more.
 */
function fromHtml(note: string): ReactNode[] {
  const doc = new DOMParser().parseFromString(note, 'text/html')
  const blocks: ReactNode[][] = [[]]
  let next = 0
  const reader: Reader = {
    push: (...nodes) => blocks[blocks.length - 1]?.push(...nodes),
    newBlock: () => {
      if (blocks[blocks.length - 1]?.length) blocks.push([])
    },
    key: () => next++,
    walk: node => {
      if (node.nodeType === Node.TEXT_NODE) {
        // HTML collapses the source's own line breaks, and so does this: a `\r\n`
        // between two tags is formatting, not a line QA wrote.
        const text = (node.textContent ?? '').replace(/\s+/g, ' ')
        if (text.trim() || text === ' ')
          reader.push(...inline(text).map(part => <Fragment key={next++}>{part}</Fragment>))
        return
      }
      if (!(node instanceof Element)) return
      const handler = tags[node.tagName]
      if (handler) return handler(node, reader)
      const block = BLOCK.has(node.tagName)
      if (block) reader.newBlock()
      node.childNodes.forEach(reader.walk)
      if (block) reader.newBlock()
    },
  }
  doc.body.childNodes.forEach(reader.walk)

  return blocks
    .filter(block => block.some(part => typeof part !== 'string' || part.trim()))
    .map((block, index) => (
      // oxlint-disable-next-line react/no-array-index-key -- lines of an immutable string; they never reorder.
      <p key={index} dir="auto" className="whitespace-pre-wrap">
        {block}
      </p>
    ))
}
