import { brief, type Json, jsonType } from '@playbug/core'
import { ChevronDown, ChevronRight, ChevronUp, ScanSearch, Search } from 'lucide-react'
import { type KeyboardEvent, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { type JsonRow, openAtFirst, openTo, PAGE, rowsOf, searchJson } from '../lib/json-rows'
import { Highlighted } from './highlighted'
import { Button, CopyButton, cn } from './ui'

const tones = {
  string: 'text-leaf',
  number: 'text-info',
  boolean: 'text-warning',
  null: 'text-danger',
  array: 'muted',
  object: 'muted',
} as const

/**
 * A JSON body somebody can find their way around: fold, search, and copy one value or the
 * path to it. `reveal` opens the tree at a field and marks it, which is how "cart.total is
 * null" elsewhere on the page becomes a thing to look at.
 */
export function JsonTree({
  value,
  reveal,
  onFind,
  className,
}: {
  value: Json
  reveal?: string
  /** Shows where the page says a value. Offered on the ones a page can say. */
  onFind?: (value: Json) => void
  className?: string
}) {
  const [open, setOpen] = useState(() => openAtFirst(value))
  const [shown, setShown] = useState<ReadonlyMap<string, number>>(new Map())
  const [text, setText] = useState('')
  const [hit, setHit] = useState(0)
  const [active, setActive] = useState('')
  const list = useRef<HTMLDivElement>(null)

  const hits = useMemo(() => (text.trim() ? searchJson(value, text.trim()) : []), [value, text])
  const found = useMemo(() => new Set(hits), [hits])
  const rows = useMemo(() => rowsOf(value, open, shown), [value, open, shown])

  const show = useCallback(
    (path: string) => {
      const way = openTo(value, path)
      if (!way) return
      setOpen(current => new Set([...current, ...way.open]))
      setShown(current => new Map([...current, ...way.shown]))
      setActive(path)
      // After the rows for it exist.
      requestAnimationFrame(() => {
        const row = list.current?.querySelector(`[data-path="${CSS.escape(path)}"]`)
        row?.scrollIntoView({ block: 'center' })
      })
    },
    [value],
  )
  useEffect(() => {
    if (reveal !== undefined) show(reveal)
  }, [reveal, show])

  const goTo = (index: number) => {
    const next = (index + hits.length) % hits.length
    setHit(next)
    show(hits[next] as string)
  }
  const toggle = useCallback((path: string) => {
    setOpen(current => {
      const next = new Set(current)
      if (!next.delete(path)) next.add(path)
      return next
    })
    setActive(path)
  }, [])
  const more = useCallback((path: string) => {
    setShown(current => new Map(current).set(path, (current.get(path) ?? PAGE) + PAGE * 5))
  }, [])

  const onKeyDown = (event: KeyboardEvent) => {
    const at = rows.findIndex(row => row.path === active)
    const row = rows[at]
    const move = (to: number) => {
      const next = rows[Math.max(0, Math.min(rows.length - 1, to))]
      if (!next) return
      setActive(next.path)
      list.current?.querySelector(`[data-path="${CSS.escape(next.path)}"]`)?.scrollIntoView({ block: 'nearest' })
    }
    if (event.key === 'ArrowDown') move(at + 1)
    else if (event.key === 'ArrowUp') move(at - 1)
    else if (event.key === 'ArrowRight' && row?.children && !row.open) toggle(row.path)
    else if (event.key === 'ArrowLeft' && row?.open) toggle(row.path)
    else if (event.key === 'Enter' && row?.children) toggle(row.path)
    else return
    // The list of requests and the player listen for arrows too.
    event.preventDefault()
    event.stopPropagation()
  }

  return (
    <div className={cn('min-w-0 overflow-hidden rounded-[var(--radius-control)] border border-line', className)}>
      <div className="flex items-center gap-1 border-b border-line bg-surface px-2">
        <Search className="size-3.5 shrink-0 subtle" />
        <input
          value={text}
          onChange={event => {
            setText(event.target.value)
            setHit(0)
          }}
          onKeyDown={event => {
            if (event.key === 'Enter' && hits.length) goTo(event.shiftKey ? hit - 1 : text && active ? hit + 1 : 0)
            if (event.key === 'Escape' && text) {
              event.stopPropagation()
              setText('')
            }
          }}
          placeholder="Find a name or a value"
          aria-label="Find in this body"
          className="h-8 min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-subtle"
        />
        {text.trim() ? (
          <span className="shrink-0 text-2xs tabular-nums muted" aria-live="polite">
            {hits.length ? `${Math.min(hit + 1, hits.length)} of ${hits.length}` : 'Not in here'}
          </span>
        ) : null}
        {hits.length ? (
          <>
            <Button
              size="icon"
              variant="ghost"
              className="size-6"
              aria-label="Previous match"
              onClick={() => goTo(hit - 1)}
            >
              <ChevronUp className="size-3.5" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="size-6"
              aria-label="Next match"
              onClick={() => goTo(hit + 1)}
            >
              <ChevronDown className="size-3.5" />
            </Button>
          </>
        ) : null}
      </div>
      <div
        ref={list}
        role="tree"
        aria-label="Body"
        tabIndex={0}
        onKeyDown={onKeyDown}
        className="max-h-[min(34rem,60dvh)] overflow-auto bg-sunken py-1.5 font-mono text-xs"
      >
        {rows.map(row => (
          <Row
            key={row.path}
            row={row}
            active={row.path === active}
            pointed={reveal === row.path}
            find={found.has(row.path) ? text.trim() : undefined}
            onToggle={toggle}
            onPick={setActive}
            onMore={more}
            onFind={onFind}
          />
        ))}
      </div>
    </div>
  )
}

const Row = memo(function Row({
  row,
  active,
  pointed,
  find,
  onToggle,
  onPick,
  onMore,
  onFind,
}: {
  row: JsonRow
  active: boolean
  /** The field somebody was sent here to see. */
  pointed: boolean
  find?: string
  onToggle: (path: string) => void
  onPick: (path: string) => void
  onMore: (path: string) => void
  onFind?: (value: Json) => void
}) {
  const [whole, setWhole] = useState(false)
  const indent = { paddingLeft: `${row.depth * 0.875 + 0.5}rem` }
  if (row.hidden) {
    return (
      <div style={indent} className="py-0.5">
        <button type="button" onClick={() => onMore(row.path.slice(0, -1))} className="text-accent hover:underline">
          Show more of {row.hidden.toLocaleString()} left
        </button>
      </div>
    )
  }
  const kind = jsonType(row.value)
  const branch = row.children !== undefined
  const long = typeof row.value === 'string' && row.value.length > 90
  const printed = branch
    ? kind === 'array'
      ? `[${row.children}]`
      : `{${row.children}}`
    : kind === 'object'
      ? '{}'
      : kind === 'array'
        ? '[]'
        : whole
          ? JSON.stringify(row.value)
          : brief(row.value, 100)
  return (
    <div
      role="treeitem"
      aria-expanded={branch ? row.open : undefined}
      aria-selected={active}
      aria-level={row.depth + 1}
      tabIndex={-1}
      data-path={row.path}
      style={indent}
      onClick={() => {
        if (branch) return onToggle(row.path)
        onPick(row.path)
        if (long) setWhole(current => !current)
      }}
      onKeyDown={undefined}
      className={cn(
        'group relative flex items-start gap-1 py-px pr-2 leading-5 [content-visibility:auto] [contain-intrinsic-size:auto_1.375rem]',
        (branch || long) && 'cursor-pointer',
        active ? 'bg-hover no-hover:flex-wrap' : 'hover:bg-hover/60',
        pointed && 'bg-danger-wash outline outline-1 -outline-offset-1 outline-danger/50 hover:bg-danger-wash',
      )}
    >
      {branch ? (
        <ChevronRight
          className={cn('mt-1 size-3 shrink-0 subtle transition-transform', row.open && 'rotate-90')}
          aria-hidden
        />
      ) : (
        <span className="w-3 shrink-0" />
      )}
      {row.name === undefined ? null : (
        <span className={cn('shrink-0', typeof row.name === 'number' ? 'subtle' : 'text-fg')}>
          <Highlighted text={String(row.name)} find={find} />
          <span className="subtle">:</span>
        </span>
      )}
      <span className={cn('min-w-0', tones[kind], whole ? 'break-all whitespace-pre-wrap' : 'truncate')} dir="auto">
        {branch ? printed : <Highlighted text={printed} find={find} />}
      </span>
      {/* Over the end of the row: beside it, every row would shorten when the mouse passed.
          The row somebody picked keeps them, because a finger and a keyboard pass over nothing. */}
      <span
        className={cn(
          'absolute top-0 right-1 gap-0.5 rounded-md bg-raised font-sans group-hover:flex',
          // The whole body is the row picked before anybody has picked one.
          active && row.path ? 'flex' : 'hidden',
          // Under the value there: over it, a tap would hide what was tapped.
          active && 'no-hover:static no-hover:flex no-hover:w-full no-hover:bg-transparent no-hover:pl-3',
        )}
        onClick={event => event.stopPropagation()}
        onKeyDown={undefined}
        role="presentation"
      >
        {onFind && (kind === 'string' || kind === 'number') && row.value !== '' ? (
          <Button
            size="xs"
            variant="ghost"
            data-tip="Mark every place on the page that says this"
            onClick={() => onFind(row.value)}
          >
            <ScanSearch className="size-3" />
            On the page
          </Button>
        ) : null}
        {row.path ? <CopyButton value={row.path} label="Path" size="xs" /> : null}
        <CopyButton
          value={typeof row.value === 'string' ? row.value : JSON.stringify(row.value, null, 2)}
          label="Value"
          size="xs"
        />
      </span>
    </div>
  )
})
