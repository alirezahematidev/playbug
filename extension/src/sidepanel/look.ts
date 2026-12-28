export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' ')

const VARIANTS = {
  // A disabled primary drops to a plain chip: half an accent reads as a different colour.
  primary:
    'border-transparent bg-fill bg-[image:var(--sheen)] text-on-accent shadow-lift hover:bg-fill-hover disabled:border-line disabled:bg-sunken disabled:bg-none disabled:text-subtle disabled:shadow-none',
  plain: 'border-line-strong bg-surface hover:bg-hover disabled:opacity-50',
  ghost: 'border-transparent hover:bg-hover disabled:opacity-50',
  accent: 'border-transparent text-accent hover:bg-hover disabled:opacity-50',
  danger: 'border-line-strong bg-surface text-danger hover:bg-danger-wash disabled:opacity-50',
  leaf: 'border-line-strong bg-surface text-leaf hover:bg-leaf-wash disabled:opacity-50',
  mark: 'border-mark bg-mark-wash text-mark-ink hover:bg-hover disabled:opacity-50',
} as const

const SIZES = {
  sm: 'h-8 px-3',
  md: 'h-8.5 px-3',
  big: 'h-11 px-3.5 text-base',
  hero: 'h-13 px-3.5 text-base',
  icon: 'size-8.5',
  iconSm: 'size-7',
  iconBig: 'size-11',
} as const

/**
 * A button's look, for links as well. Sizes and colours are chosen here and never
 * overridden with another class: two utilities for one property are settled by the order
 * Tailwind wrote them, not the order they are listed.
 */
export const button = (variant: keyof typeof VARIANTS = 'plain', size: keyof typeof SIZES = 'md'): string =>
  cx(
    'inline-flex shrink-0 items-center justify-center gap-1.75 rounded-control border font-medium whitespace-nowrap',
    'transition-[background-color,border-color,color,opacity] duration-150 active:opacity-80 disabled:pointer-events-none',
    VARIANTS[variant],
    SIZES[size],
  )

export const field = cx(
  'w-full min-w-0 rounded-control border border-line-strong bg-(--field) px-2.5 py-2 transition-colors',
  'placeholder:text-subtle hover:border-subtle focus:border-accent focus:outline-none disabled:opacity-50',
)
export const quiet =
  'text-xs font-medium text-accent underline-offset-2 hover:underline focus-visible:underline disabled:opacity-50'
export const problem = 'rounded-control bg-danger-wash px-2.5 py-2 text-xs text-danger'
export const caution = 'rounded-control bg-warning-wash px-2.5 py-2 text-xs text-warning'
/** One line of a list with rules between its lines. */
export const row = 'flex w-full items-center gap-2 border-t border-line px-0.5 py-2.5 text-start'
export const card = 'rounded-card border border-line bg-surface shadow-lift'
