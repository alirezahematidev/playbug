import { Check as CheckIcon, ChevronRight, Minus, Plus, Search, X } from 'lucide-react'
import { type ComponentProps, type KeyboardEvent, type ReactNode, type Ref, useId, useState } from 'react'
import { cn } from '../../lib/cn'

/** The square itself, for a row that is already the thing somebody presses. */
export const Box = ({ checked, mixed, className }: { checked: boolean; mixed?: boolean; className?: string }) => (
  <span
    aria-hidden
    className={cn(
      'grid size-4 shrink-0 place-items-center rounded-[5px] border transition-[background-color,border-color] duration-150',
      checked || mixed ? 'border-fill bg-fill text-on-accent' : 'border-line-strong bg-[var(--field)]',
      className,
    )}
  >
    {mixed ? (
      <Minus className="size-3" strokeWidth={3.5} />
    ) : (
      <CheckIcon
        strokeWidth={3.5}
        className={cn('size-3 transition-transform duration-150 ease-out', checked ? 'scale-100' : 'scale-0')}
      />
    )}
  </span>
)

/** A checkbox. With words in it they are part of what is pressed, and its name. */
export function Check({
  checked,
  mixed,
  onChange,
  children,
  className,
  ...props
}: Omit<ComponentProps<'button'>, 'onChange'> & {
  checked: boolean
  /** Some of the things it stands for are, and some are not. */
  mixed?: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <button
      type="button"
      {...props}
      role="checkbox"
      aria-checked={mixed ? 'mixed' : checked}
      onClick={event => {
        // Inside a row that opens on a click, ticking it is not opening it.
        event.stopPropagation()
        onChange(!checked)
      }}
      className={cn(
        'group inline-flex items-center gap-2 rounded-[5px] text-left active:opacity-80 disabled:opacity-50',
        className,
      )}
    >
      <Box checked={checked} mixed={mixed} className="group-enabled:group-hover:border-accent" />
      {children}
    </button>
  )
}

const step = cn(
  'grid h-full w-8 shrink-0 place-items-center muted transition-colors hover:bg-hover hover:text-fg',
  'active:opacity-70 disabled:pointer-events-none disabled:opacity-40',
)

/**
 * A number with its unit beside it. `scale` is how many of what is stored make one of what is
 * shown: nobody should have to know that 4 MB is written 4194304.
 */
export function NumberInput({
  value,
  onChange,
  min = 0,
  max,
  scale = 1,
  by = 1,
  unit,
  className,
  ...props
}: Omit<ComponentProps<'input'>, 'value' | 'onChange' | 'min' | 'max'> & {
  value: number
  onChange: (value: number) => void
  min?: number
  max: number
  scale?: number
  /** How much one press adds, in what is shown. */
  by?: number
  unit: string
}) {
  const shown = Math.round((value / scale) * 100) / 100
  // What is being typed. "1." and nothing at all are both on the way to a number.
  const [typed, setTyped] = useState<string | null>(null)
  const put = (next: number) => onChange(Math.round(Math.max(min, Math.min(max, next * scale))))
  const nudge = (way: 1 | -1) => {
    setTyped(null)
    put(shown + by * way)
  }
  return (
    <span
      className={cn(
        'flex h-9 items-center overflow-hidden rounded-[var(--radius-control)] border border-line-strong bg-[var(--field)] transition-colors',
        'focus-within:border-accent hover:border-subtle focus-within:hover:border-accent',
        className,
      )}
    >
      <input
        {...props}
        inputMode="decimal"
        value={typed ?? String(shown)}
        onChange={event => {
          const text = event.target.value.replace(',', '.').replace(/[^\d.]/g, '')
          setTyped(text)
          const next = Number.parseFloat(text)
          if (Number.isFinite(next)) put(next)
        }}
        onBlur={() => setTyped(null)}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
          event.preventDefault()
          nudge(event.key === 'ArrowUp' ? 1 : -1)
        }}
        className="h-full min-w-0 flex-1 bg-transparent pl-3 text-sm tabular-nums outline-none"
      />
      <span className="px-2 text-xs subtle">{unit}</span>
      <span className="flex h-full border-l border-line">
        <button
          type="button"
          tabIndex={-1}
          aria-label="Less"
          disabled={value <= min}
          onClick={() => nudge(-1)}
          className={step}
        >
          <Minus className="size-3.5" />
        </button>
        <button
          type="button"
          tabIndex={-1}
          aria-label="More"
          disabled={value >= max}
          onClick={() => nudge(1)}
          className={cn(step, 'border-l border-line')}
        >
          <Plus className="size-3.5" />
        </button>
      </span>
    </span>
  )
}

/** Where somebody looks for something, with a way to stop looking. */
export function SearchField({
  value,
  onChange,
  label,
  placeholder = label,
  size = 'md',
  after,
  className,
  ref,
}: {
  value: string
  onChange: (value: string) => void
  /** What it searches, for somebody who hears the page. */
  label: string
  placeholder?: string
  size?: 'sm' | 'md'
  /** Sits at the end, inside. */
  after?: ReactNode
  className?: string
  ref?: Ref<HTMLInputElement>
}) {
  return (
    <span
      className={cn(
        'flex min-w-0 items-center gap-2 rounded-[var(--radius-control)] border border-line-strong bg-[var(--field)] pr-1 pl-2.5 transition-colors',
        'focus-within:border-accent hover:border-subtle focus-within:hover:border-accent',
        size === 'sm' ? 'h-7 text-xs' : 'h-9 text-sm',
        className,
      )}
    >
      <Search className="size-3.5 shrink-0 subtle" aria-hidden />
      <input
        ref={ref}
        value={value}
        onChange={event => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={label}
        spellCheck={false}
        dir="auto"
        className="h-full min-w-0 flex-1 bg-transparent outline-none placeholder:text-subtle"
      />
      {value ? (
        <button
          type="button"
          aria-label="Clear the search"
          onClick={() => onChange('')}
          className="grid size-6 shrink-0 place-items-center rounded-md subtle transition-colors hover:bg-hover hover:text-fg active:opacity-70"
        >
          <X className="size-3.5" />
        </button>
      ) : null}
      {after}
    </span>
  )
}

/** Something that is there, and is not read until somebody asks. */
export function Disclosure({
  summary,
  open: first = false,
  children,
  className,
  summaryClass,
}: {
  summary: ReactNode
  /** Whether it starts open. */
  open?: boolean
  children: ReactNode
  className?: string
  summaryClass?: string
}) {
  const [open, setOpen] = useState(first)
  const id = useId()
  return (
    <div className={className}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className={cn(
          'flex w-full items-center gap-1.5 text-left transition-colors hover:text-fg active:opacity-80',
          summaryClass,
        )}
      >
        <ChevronRight
          aria-hidden
          className={cn('size-3 shrink-0 transition-transform duration-150', open && 'rotate-90')}
        />
        {summary}
      </button>
      <div id={id} hidden={!open}>
        {open ? children : null}
      </div>
    </div>
  )
}
