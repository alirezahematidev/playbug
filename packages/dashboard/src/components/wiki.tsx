import { Fragment, type ReactNode, useMemo } from 'react'
import { cn } from '../lib/cn'

/**
 * Jira's wiki markup, as much of it as Playbug writes into a ticket. It becomes React
 * nodes and never HTML, so nothing somebody typed into a report is markup on this page.
 */
export function Wiki({ text, className }: { text: string; className?: string }) {
  const blocks = useMemo(() => blocksOf(text), [text])
  return <div className={cn('grid grid-shrink gap-2 text-sm leading-relaxed break-words', className)}>{blocks}</div>
}

const INLINE =
  /\{\{(.+?)\}\}|\[([^\]|]+)\|(https?:[^\]\s]+)\]|(https?:\/\/[^\s|]+)|(?<![\p{L}\p{N}])_(.+?)_(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])\*(\S.*?)\*(?![\p{L}\p{N}])|\(!\)/gu

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = []
  let from = 0
  for (const match of text.matchAll(INLINE)) {
    const [all, code, label, href, bare, italic, bold] = match
    if (match.index > from) out.push(text.slice(from, match.index))
    const key = match.index
    const url = href ?? bare
    if (code) {
      out.push(
        <code key={key} className="rounded bg-sunken px-1 font-mono text-[0.9em]">
          {code}
        </code>,
      )
    } else if (url) {
      out.push(
        <a key={key} href={url} target="_blank" rel="noreferrer" className="text-accent underline underline-offset-2">
          {label ?? url}
        </a>,
      )
    } else if (italic) out.push(<em key={key}>{italic}</em>)
    else if (bold) out.push(<strong key={key}>{bold}</strong>)
    else out.push(<Fragment key={key}>⚠️</Fragment>)
    from = match.index + all.length
  }
  out.push(text.slice(from))
  return out
}

const cells = (line: string): string[] => line.replace(/^\|+|\|+$/g, '').split(/\|+/)

function blocksOf(text: string): ReactNode[] {
  const lines = text.split('\n')
  const out: ReactNode[] = []
  /** The lines from here on that are one of these, taken together. */
  const run = (at: number, is: (line: string) => boolean): string[] => {
    const end = lines.findIndex((line, index) => index >= at && !is(line))
    return lines.slice(at, end === -1 ? undefined : end)
  }
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? ''
    const heading = /^h[1-6]\. (.*)/.exec(line)
    if (!line.trim()) continue
    if (heading) {
      out.push(
        <h4 key={at} className="mt-2 text-sm font-semibold">
          {inline(heading[1] ?? '')}
        </h4>,
      )
    } else if (line.trim() === '{code}') {
      const body = run(at + 1, entry => entry.trim() !== '{code}')
      out.push(
        <pre key={at} className="overflow-x-auto rounded-[var(--radius-control)] bg-sunken p-3 font-mono text-xs">
          {body.join('\n')}
        </pre>,
      )
      at += body.length + 1
    } else if (line.startsWith('|')) {
      const rows = run(at, entry => entry.startsWith('|'))
      out.push(
        <div key={at} className="overflow-x-auto">
          <table className="w-full border-collapse text-xs">
            <tbody>
              {rows.map((row, index) => {
                const Cell = row.startsWith('||') ? 'th' : 'td'
                return (
                  // oxlint-disable-next-line react/no-array-index-key -- lines of one text, which never move.
                  <tr key={index}>
                    {cells(row).map((cell, column) => (
                      <Cell
                        // oxlint-disable-next-line react/no-array-index-key -- the same.
                        key={column}
                        className={cn('border border-line px-2 py-1 text-left align-top', Cell === 'th' && 'bg-sunken')}
                      >
                        {inline(cell)}
                      </Cell>
                    ))}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>,
      )
      at += rows.length - 1
    } else if (/^[#*] /.test(line)) {
      const mark = line.slice(0, 2)
      const items = run(at, entry => entry.startsWith(mark))
      const List = mark === '# ' ? 'ol' : 'ul'
      out.push(
        <List key={at} className={cn('grid gap-0.5 pl-5', mark === '# ' ? 'list-decimal' : 'list-disc')}>
          {items.map((item, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- lines of one text, which never move.
            <li key={index} dir="auto">
              {inline(item.slice(2))}
            </li>
          ))}
        </List>,
      )
      at += items.length - 1
    } else {
      out.push(
        <p key={at} dir="auto">
          {inline(line)}
        </p>,
      )
    }
  }
  return out
}
