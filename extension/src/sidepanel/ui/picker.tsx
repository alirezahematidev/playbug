import { clsx } from 'clsx'
import { Check, ChevronDown, Plus, Search, X } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'

export interface PickerOption {
  value: string
  label: string
  /** Second line: a sprint's board, an endpoint's call count, an epic's key. */
  hint?: string
}

/** Jira refuses a label with whitespace in it, so the space becomes a dash here, visibly. */
const normalise = (raw: string): string => raw.trim().replace(/\s+/g, '-')

/**
 * The panel's one picker: single or multiple, searchable, and able to add a value
 * that is not in the list.
 *
 * Not a Radix `Select`, which holds exactly one value and has no search — with a
 * hundred epics or four hundred labels that control is a scroll bar. Not a
 * portalled popover either: this is 360px of someone's browser, so the list opens
 * against the trigger and cannot be clipped by the panel or land off-screen.
 * shadcn's combobox is Popover plus cmdk, two dependencies for a listbox that
 * would have to be restyled to this width anyway.
 *
 * Keyboard: type to filter, up and down to move, Enter to take the active row,
 * Escape to close. The trigger is styled as `Select`'s is, so a form of both
 * reads as one set of controls.
 */
export function Picker({
  options,
  value,
  onChange,
  multiple = false,
  placeholder,
  label,
  onCreate,
  onSearch,
  loading = false,
  empty = 'Nothing to choose from',
  chosenLabel,
  align = 'start',
}: {
  options: PickerOption[]
  value: string[]
  onChange: (value: string[]) => void
  multiple?: boolean
  placeholder: string
  /** Names the control for screen readers; the visible label is the caller's. */
  label: string
  /** Offered as "Add …" for a query that matches nothing. Labels use it. */
  onCreate?: (raw: string) => void
  /**
   * The caller owns the options and searches for them itself — labels, which
   * live in a Jira too big to hand over in one list. Given this, the rows are
   * whatever came back: filtering them again here would drop a fuzzy match the
   * search made on purpose. Must be stable across renders.
   */
  onSearch?: (query: string) => void
  loading?: boolean
  empty?: string
  /** What to call the chosen value once a search has moved on and no longer lists it. */
  chosenLabel?: string
  /** Which edge a list wider than its control lines up with. */
  align?: 'start' | 'end'
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const listId = useId()

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle || onSearch) return options
    return options.filter(
      option => option.label.toLowerCase().includes(needle) || option.value.toLowerCase().includes(needle),
    )
  }, [options, query, onSearch])

  // Only for a value nobody has yet: offering "Add checkout" under an existing
  // `checkout` is how a project ends up with two of them.
  const creating = Boolean(onCreate && query.trim() && !options.some(option => option.value === normalise(query)))

  // Closed, the query is not what the caller should be searching for — and the
  // one keystroke that closes this must not leave a request in flight against a
  // list nobody is looking at.
  useEffect(() => {
    if (open) onSearch?.(query)
  }, [open, query, onSearch])

  useEffect(() => {
    if (!open) return
    search.current?.focus()
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    // Capture, so an app's own handler cannot swallow the click that closes this.
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [open])

  const take = (option: string) => {
    setQuery('')
    if (!multiple) {
      // Pressing the one that is chosen lets go of it. There is no other way back to none.
      onChange(value.includes(option) ? [] : [option])
      return setOpen(false)
    }
    onChange(value.includes(option) ? value.filter(entry => entry !== option) : [...value, option])
  }

  const create = () => {
    const next = normalise(query)
    setQuery('')
    if (next && onCreate) onCreate(next)
  }

  return (
    <div ref={root} className="relative grid gap-1.5">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen(!open)}
        className={clsx(
          'flex h-8.5 min-w-0 items-center gap-1.5 rounded-control border bg-(--field) px-2.5 text-start transition-colors',
          open ? 'border-accent' : 'border-line-strong hover:border-subtle',
          value.length ? 'text-fg' : 'text-muted',
        )}
      >
        <span className="flex-1 truncate">{summarise(options, value, multiple, placeholder, chosenLabel)}</span>
        <ChevronDown className={clsx('size-3.5 shrink-0 opacity-60 transition-transform', open && 'rotate-180')} />
      </button>

      {/* Chips below the trigger rather than inside it: at this width a trigger
          that grows with its selection reflows the form on every pick. */}
      {multiple && value.length ? (
        <ul className="flex flex-wrap gap-1">
          {value.map(entry => (
            <li
              key={entry}
              className="flex items-center gap-1 rounded-full border border-line bg-surface py-0.5 pr-1 pl-2 text-xs"
            >
              <span className="max-w-40 truncate">{options.find(o => o.value === entry)?.label ?? entry}</span>
              <button
                type="button"
                onClick={() => onChange(value.filter(v => v !== entry))}
                aria-label={`Remove ${entry}`}
                className="rounded-full p-0.5 text-muted hover:bg-hover hover:text-fg"
              >
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {open ? (
        // Absolute: opening must not push the rest of the form down and move the
        // trigger out from under the cursor.
        <div
          className={clsx(
            align === 'end' && 'end-0',
            'absolute top-9.5 z-50 w-full min-w-56 overflow-hidden rounded-control border border-line-strong bg-raised shadow-(--shadow-pop)',
          )}
        >
          <div className="flex items-center gap-1.5 border-b border-line px-2.5 py-1.5">
            <Search className="size-3 shrink-0 text-muted" />
            <input
              ref={search}
              value={query}
              onChange={event => {
                setQuery(event.target.value)
                setActive(0)
              }}
              onKeyDown={event => {
                const next = keyed(event.key, active, shown.length)
                if (next === null) return
                // Enter inside a form would otherwise submit the report, and the
                // arrows would otherwise move the caret.
                event.preventDefault()
                if (typeof next === 'number') return setActive(next)
                if (next === 'close') return setOpen(false)
                const option = shown[active]
                if (option) take(option.value)
                else if (creating) create()
              }}
              placeholder={onCreate ? 'Search, or type a new one' : 'Search…'}
              className="w-full bg-transparent placeholder:text-subtle focus:outline-none"
              spellCheck={false}
              aria-label={`Search ${label}`}
            />
          </div>

          <Rows
            id={listId}
            options={shown}
            value={value}
            multiple={multiple}
            active={active}
            onActive={setActive}
            onTake={take}
            onCreate={creating ? create : undefined}
            creatingLabel={normalise(query)}
            note={shown.length ? undefined : loading ? 'Loading…' : query ? 'Nothing matches that' : empty}
          />
        </div>
      ) : null}
    </div>
  )
}

/** What the trigger says. A chosen value the options do not contain is still a choice. */
function summarise(
  options: PickerOption[],
  value: string[],
  multiple: boolean,
  placeholder: string,
  chosenLabel?: string,
): string {
  if (!value.length) return placeholder
  if (multiple) return `${value.length} selected`
  const first = value[0] as string
  return options.find(option => option.value === first)?.label ?? chosenLabel ?? first
}

/** The keyboard, as data: an index to move to, `close`, `take`, or nothing to do. */
function keyed(key: string, active: number, count: number): number | 'close' | 'take' | null {
  if (key === 'ArrowDown') return Math.min(active + 1, Math.max(count - 1, 0))
  if (key === 'ArrowUp') return Math.max(active - 1, 0)
  if (key === 'Escape') return 'close'
  if (key === 'Enter') return 'take'
  return null
}

/**
 * The options. A `<div role="listbox">` of buttons rather than a `<ul>` of
 * `<li role="option">`: a list item is not interactive, and giving one an
 * interactive role means hand-rolling focus for it. The button already has both.
 */
function Rows({
  id,
  options,
  value,
  multiple,
  active,
  onActive,
  onTake,
  onCreate,
  creatingLabel,
  note,
}: {
  id: string
  options: PickerOption[]
  value: string[]
  multiple: boolean
  active: number
  onActive: (index: number) => void
  onTake: (value: string) => void
  /** Present when the query is a new value: offered as the first row. */
  onCreate?: () => void
  creatingLabel: string
  /**
   * Loading, empty and no-match are three different answers, and QA acts
   * differently on each: wait, give up, or clear the search.
   */
  note?: string
}) {
  return (
    <div id={id} role="listbox" aria-multiselectable={multiple} className="max-h-56 overflow-y-auto p-1">
      {onCreate ? (
        <button
          type="button"
          onClick={onCreate}
          className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-sm text-accent hover:bg-hover"
        >
          <Plus className="size-3 shrink-0" /> Add “{creatingLabel}”
        </button>
      ) : null}

      {options.map((option, index) => (
        <button
          key={option.value}
          type="button"
          role="option"
          aria-selected={value.includes(option.value)}
          onClick={() => onTake(option.value)}
          onPointerEnter={() => onActive(index)}
          className={clsx(
            'flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm',
            index === active && 'bg-hover',
          )}
        >
          <span className="min-w-0 flex-1">
            <span className="block break-all">{option.label}</span>
            {option.hint ? <span className="block text-xs text-muted">{option.hint}</span> : null}
          </span>
          {value.includes(option.value) ? <Check className="mt-0.5 size-3.5 shrink-0 text-accent" /> : null}
        </button>
      ))}

      {note && !onCreate ? <p className="px-2 py-2 text-xs text-muted">{note}</p> : null}
    </div>
  )
}
