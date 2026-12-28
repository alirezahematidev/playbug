import { Check, ChevronDown, Plus, Search, X } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { cn } from '../../lib/cn'

export interface PickerOption {
  value: string
  label: string
  hint?: string
}

/** Jira refuses a label with whitespace in it, so the space becomes a dash here, visibly. */
const normalise = (raw: string): string => raw.trim().replace(/\s+/g, '-')

/**
 * A dropdown that holds several values and can be given a new one.
 *
 * `Select` is Radix and holds exactly one value, so labels were the odd control
 * out: a text input with a `<datalist>` and comma-separated values, in a dialog
 * where everything else was a dropdown. Comma separation is also a rule nobody is
 * told — "checkout regression" is one label with a space in it, and Jira rejects
 * the whole create.
 *
 * The same shape as the extension's picker, restyled onto this palette. Not
 * Radix: its `Select` cannot do multiple, and a combobox from `cmdk` is two
 * dependencies for a listbox that has to be restyled anyway.
 */
export function Picker({
  options,
  value,
  onChange,
  placeholder,
  label,
  onCreate,
  empty = 'Nothing to choose from',
  className,
  multiple = true,
  onSearch,
  loading = false,
  chosenLabel,
}: {
  options: PickerOption[]
  value: string[]
  onChange: (value: string[]) => void
  placeholder: string
  /** Names the control for screen readers; the visible label is the caller's `Field`. */
  label: string
  /** Offered as "Add …" when the query matches nothing. */
  onCreate?: (raw: string) => void
  empty?: string
  className?: string
  multiple?: boolean
  /**
   * The caller searches for the options itself, so the rows are whatever came back
   * and are not filtered again here. Must be stable across renders.
   */
  onSearch?: (query: string) => void
  loading?: boolean
  /** What to call the chosen value once a search has moved on and no longer lists it. */
  chosenLabel?: string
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
    return options.filter(option => option.label.toLowerCase().includes(needle))
  }, [options, query, onSearch])

  // Only for a value nobody has yet: offering "Add checkout" under an existing
  // `checkout` is how a project ends up with two of them.
  const creating = Boolean(onCreate && query.trim() && !options.some(option => option.value === normalise(query)))

  useEffect(() => {
    if (open) onSearch?.(query)
  }, [open, query, onSearch])

  useEffect(() => {
    if (!open) return
    search.current?.focus()
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [open])

  const take = (option: string) => {
    setQuery('')
    if (!multiple) {
      onChange([option])
      return setOpen(false)
    }
    onChange(value.includes(option) ? value.filter(entry => entry !== option) : [...value, option])
  }

  const create = () => {
    const next = normalise(query)
    setQuery('')
    if (next && onCreate) onCreate(next)
    if (!multiple) setOpen(false)
  }

  return (
    <div ref={root} className={cn('relative grid gap-1.5', className)}>
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen(!open)}
        className={cn(
          'flex h-9 w-full items-center gap-2 rounded-[var(--radius-control)] border bg-[var(--field)]',
          'px-3 text-left text-sm transition-colors focus:outline-none',
          open ? 'border-[var(--accent)]' : 'border-line-strong',
          value.length ? '' : 'text-[var(--text-subtle)]',
        )}
      >
        <span className="flex-1 truncate">
          {!value.length
            ? placeholder
            : multiple
              ? `${value.length} selected`
              : (options.find(option => option.value === value[0])?.label ?? chosenLabel ?? value[0])}
        </span>
        <ChevronDown className={cn('size-3.5 shrink-0 opacity-60 transition-transform', open && 'rotate-180')} />
      </button>

      {/* Chips under the trigger, not inside it: a trigger that grows with its
          selection reflows the dialog on every pick. */}
      {multiple && value.length ? (
        <ul className="flex flex-wrap gap-1">
          {value.map(entry => (
            <li
              key={entry}
              className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-sunken)] py-0.5 pr-1 pl-2 text-2xs"
            >
              <span className="max-w-40 truncate">{options.find(o => o.value === entry)?.label ?? entry}</span>
              <button
                type="button"
                onClick={() => onChange(value.filter(v => v !== entry))}
                aria-label={`Remove ${entry}`}
                className="rounded-full p-0.5 muted hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"
              >
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {open ? (
        <div className="absolute top-10 z-50 w-full overflow-hidden rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface-raised)] shadow-[var(--shadow-pop)]">
          <div className="flex items-center gap-2 border-b border-[var(--border)] px-3 py-2">
            <Search className="size-3.5 shrink-0 muted" />
            <input
              ref={search}
              value={query}
              onChange={event => {
                setQuery(event.target.value)
                setActive(0)
              }}
              onKeyDown={event => {
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  setActive(index => Math.min(index + 1, shown.length - 1))
                }
                if (event.key === 'ArrowUp') {
                  event.preventDefault()
                  setActive(index => Math.max(index - 1, 0))
                }
                if (event.key === 'Escape') setOpen(false)
                if (event.key === 'Enter') {
                  // Inside a dialog with a submit button, so this would otherwise
                  // create the issue.
                  event.preventDefault()
                  const option = shown[active]
                  if (option) take(option.value)
                  else if (creating) create()
                }
              }}
              placeholder={onCreate ? 'Search, or type a new one' : 'Search…'}
              className="w-full bg-transparent text-xs placeholder:text-[var(--text-subtle)] focus:outline-none"
              spellCheck={false}
              aria-label={`Search ${label}`}
            />
          </div>

          <div id={listId} role="listbox" aria-multiselectable={multiple} className="max-h-56 overflow-y-auto p-1">
            {creating ? (
              <button
                type="button"
                onClick={create}
                className="flex w-full items-center gap-1.5 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-xs text-[var(--accent)] hover:bg-[var(--surface-hover)]"
              >
                <Plus className="size-3 shrink-0" /> Add “{normalise(query)}”
              </button>
            ) : null}

            {shown.map((option, index) => (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={value.includes(option.value)}
                onClick={() => take(option.value)}
                onPointerEnter={() => setActive(index)}
                className={cn(
                  'flex w-full items-start gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-xs',
                  index === active && 'bg-[var(--surface-hover)]',
                )}
              >
                <span className="min-w-0 flex-1">
                  <span className="block break-all">{option.label}</span>
                  {option.hint ? <span className="block text-2xs muted">{option.hint}</span> : null}
                </span>
                {value.includes(option.value) ? (
                  <Check className="mt-0.5 size-3.5 shrink-0 text-[var(--accent)]" />
                ) : null}
              </button>
            ))}

            {!shown.length && !creating ? (
              <p className="px-2 py-2 text-2xs muted">
                {loading ? 'Loading…' : query ? 'Nothing matches that' : empty}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}
