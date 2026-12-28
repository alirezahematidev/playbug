import type { Severity, Status } from '@playbug/core'
import { Check, Copy, Loader2 } from 'lucide-react'
import { motion } from 'motion/react'
import { type ComponentProps, type ReactNode, useEffect, useId, useState } from 'react'
import { copyText } from '../lib/clipboard'
import { cn } from '../lib/cn'

export { cn }
/** @deprecated use `cn` — kept so existing call sites keep compiling. */
export const cx = cn

export { Box, Check, Disclosure, NumberInput, SearchField } from './ui/controls'
export { Dialog } from './ui/dialog'
export { DropdownMenu, type MenuItem } from './ui/dropdown-menu'
export { Select, type SelectOption } from './ui/select'
export { Tooltip, TooltipProvider } from './ui/tooltip'

const buttonStyles = {
  // A disabled primary drops to a neutral chip: half an accent reads as a different colour.
  primary: cn(
    'border-transparent bg-fill bg-[image:var(--sheen)] font-medium text-on-accent shadow-lift hover:bg-fill-hover',
    'disabled:border-line disabled:bg-sunken disabled:bg-none disabled:text-subtle disabled:shadow-none',
  ),
  default: 'border-line-strong bg-surface hover:bg-hover disabled:opacity-50',
  ghost: 'border-transparent bg-transparent hover:bg-hover disabled:opacity-50',
  danger: 'border-danger/40 bg-danger-wash text-danger hover:border-danger disabled:opacity-50',
} as const

const buttonSizes = {
  icon: 'size-8 p-0',
  xs: 'h-5 gap-1 px-1.5 text-2xs',
  sm: 'h-7 gap-1.5 px-2.5 text-xs',
  md: 'h-9 gap-2 px-3.5 text-sm',
} as const

/**
 * A button's look, without the `<button>`.
 *
 * Exported because a download has to be an `<a href download>` — a real link the
 * browser saves, not a click handler, and it should not look like a different control.
 */
export function buttonClass({
  variant = 'default',
  size = 'md',
  className,
}: {
  variant?: keyof typeof buttonStyles
  size?: keyof typeof buttonSizes
  className?: string
} = {}): string {
  return cn(
    'inline-flex shrink-0 items-center justify-center rounded-[var(--radius-control)] border whitespace-nowrap',
    'transition-[background-color,border-color,opacity] duration-150 active:opacity-80',
    'disabled:pointer-events-none',
    buttonSizes[size],
    buttonStyles[variant],
    className,
  )
}

export function Button({
  variant = 'default',
  size = 'md',
  loading,
  className,
  children,
  ...props
}: ComponentProps<'button'> & {
  variant?: keyof typeof buttonStyles
  size?: keyof typeof buttonSizes
  loading?: boolean
}) {
  return (
    <button
      type="button"
      {...props}
      disabled={props.disabled || loading}
      className={buttonClass({ variant, size, className })}
    >
      {loading ? <Loader2 className="size-3.5 animate-spin" /> : null}
      {children}
    </button>
  )
}

export function Card({ className, children, ...props }: ComponentProps<'section'>) {
  return (
    // min-w-0: a Card is nearly always a grid item, and a scrolling code block
    // inside one would otherwise stretch the whole column to the code's width.
    <section
      {...props}
      className={cn('min-w-0 rounded-[var(--radius-card)] border border-line bg-surface shadow-lift', className)}
    >
      {children}
    </section>
  )
}

export function CardHeader({
  title,
  icon,
  action,
  description,
}: {
  title: string
  icon?: ReactNode
  action?: ReactNode
  description?: string
}) {
  return (
    <header className="flex items-center justify-between gap-4 border-b border-line px-5 py-3">
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 eyebrow">
          {icon}
          {title}
        </h2>
        {description ? <p className="mt-1 text-xs muted">{description}</p> : null}
      </div>
      {action}
    </header>
  )
}

const statusTone: Record<Status, string> = {
  open: 'border-transparent bg-accent-wash text-accent',
  triaged: 'border-line muted',
  in_progress: 'border-transparent bg-info-wash text-info',
  fixed: 'border-transparent bg-leaf-wash text-leaf',
  verified: 'border-leaf/40 bg-leaf-wash text-leaf',
  reopened: 'border-transparent bg-danger-wash text-danger',
  wont_fix: 'border-line muted',
  cannot_reproduce: 'border-line muted',
}

const severityTone: Record<Severity, string> = {
  blocker: 'border-transparent bg-danger-wash text-danger',
  major: 'border-transparent bg-warning-wash text-warning',
  minor: 'border-line muted',
  trivial: 'border-line muted',
}

/** Width floor for badges read as a column down a list, so rows line up. */
export const badgeColumn = 'min-w-[4.75rem] justify-center'

export function Badge({
  children,
  tone = 'neutral',
  className,
}: {
  children: ReactNode
  tone?: Status | Severity | 'neutral' | 'error' | 'accent'
  className?: string
}) {
  const tones: Record<string, string> = {
    ...statusTone,
    ...severityTone,
    neutral: 'border-[var(--border)] muted',
    accent: 'border-transparent bg-accent-wash text-accent',
    error: 'bg-danger-wash text-danger border-danger/30',
  }
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-2xs font-medium whitespace-nowrap',
        tones[tone] ?? tones.neutral,
        className,
      )}
    >
      {children}
    </span>
  )
}

export function Field({
  label,
  hint,
  children,
  className,
}: {
  label: string
  hint?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    // content-start matters: side by side in a grid, a field with no hint would
    // otherwise stretch its control to match a neighbour that has one, and the
    // two inputs stop lining up.
    // oxlint-disable-next-line jsx-a11y/label-has-associated-control -- the caller passes the control as children, a valid implicit association.
    <label className={cn('grid content-start gap-1.5', className)}>
      <span className="text-xs font-medium text-[var(--text)]">{label}</span>
      {children}
      {hint ? <span className="text-2xs muted">{hint}</span> : null}
    </label>
  )
}

const controlClass = cn(
  'rounded-[var(--radius-control)] border border-line-strong bg-[var(--field)]',
  'px-3 py-2 text-sm transition-colors placeholder:text-[var(--text-subtle)]',
  'hover:border-subtle focus:border-accent focus:outline-none',
)

export const Input = ({ className, ...props }: ComponentProps<'input'>) => (
  <input {...props} className={cn(controlClass, 'h-9 w-full py-0', className)} />
)

export const Textarea = ({ className, ...props }: ComponentProps<'textarea'>) => (
  <textarea {...props} className={cn(controlClass, 'max-h-[60dvh] min-h-20 w-full', className)} />
)

export function Toggle({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean
  onChange: (value: boolean) => void
  label: string
  hint?: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="group flex w-full items-start justify-between gap-6 rounded-[var(--radius-control)] py-2.5 text-left"
    >
      <span className="grid gap-0.5">
        <span className="text-sm">{label}</span>
        {hint ? <span className="text-2xs muted">{hint}</span> : null}
      </span>
      <span
        aria-hidden
        className={cn(
          'relative mt-0.5 h-5 w-9 shrink-0 rounded-full border transition-colors',
          checked
            ? 'border-transparent bg-fill group-hover:bg-fill-hover'
            : 'border-line-strong bg-sunken group-hover:border-subtle',
        )}
      >
        <motion.span
          layout
          transition={{ type: 'spring', stiffness: 520, damping: 34 }}
          className={cn(
            'absolute top-1/2 size-3.5 -translate-y-1/2 rounded-full',
            checked ? 'right-[0.15rem] bg-on-accent' : 'left-[0.15rem] bg-subtle',
          )}
        />
      </span>
    </button>
  )
}

export function CopyButton({
  value,
  label = 'Copy',
  size = 'sm',
  variant = 'ghost',
}: {
  value: string
  label?: string
  size?: 'xs' | 'sm' | 'md'
  variant?: 'ghost' | 'default'
}) {
  const [copied, setCopied] = useState<'done' | 'refused' | null>(null)
  const icon = size === 'xs' ? 'size-3' : 'size-3.5'
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(null), copied === 'done' ? 1600 : 4000)
    return () => clearTimeout(timer)
  }, [copied])

  return (
    <Button
      size={size}
      variant={variant}
      onClick={async () => {
        // The browser may refuse, such as without focus. Saying "Copied" then
        // sends somebody off to paste whatever was on the clipboard before.
        await copyText(value).then(
          () => setCopied('done'),
          (error: unknown) => {
            console.warn('[playbug] the browser refused the copy:', error)
            setCopied('refused')
          },
        )
      }}
    >
      {copied === 'done' ? <Check className={cn(icon, 'text-leaf')} /> : <Copy className={icon} />}
      {copied === 'done' ? 'Copied' : copied === 'refused' ? 'Could not copy' : label}
    </Button>
  )
}

export function Empty({
  icon,
  title,
  body,
  action,
}: {
  icon: ReactNode
  title: string
  body?: ReactNode
  action?: ReactNode
}) {
  return (
    <div className="grid place-items-center gap-3 px-6 py-16 text-center">
      <div className="grid size-11 place-items-center rounded-xl border border-line bg-accent-wash text-accent shadow-lift">
        {icon}
      </div>
      <p className="text-base font-semibold">{title}</p>
      {body ? <div className="max-w-md text-xs leading-relaxed muted">{body}</div> : null}
      {action}
    </div>
  )
}

export const Spinner = ({ className }: { className?: string }) => (
  <div className={cn('grid place-items-center py-16', className)}>
    <Loader2 className="size-5 animate-spin subtle" />
  </div>
)

/** Sideways only, and only within the strip: `scrollIntoView` would move the page too. */
const intoView = (tab: HTMLElement | null) => {
  const strip = tab?.parentElement
  if (!tab || !strip) return
  const left = tab.offsetLeft - strip.offsetLeft
  if (left < strip.scrollLeft || left + tab.offsetWidth > strip.scrollLeft + strip.clientWidth) {
    strip.scrollLeft = left - 32
  }
}

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  className,
}: {
  tabs: { id: T; label: string; icon?: ReactNode; count?: number }[]
  value: T
  onChange: (id: T) => void
  className?: string
}) {
  // Its own, or the line under a dialog's tabs flies in from the tabs of the page behind it.
  const underline = useId()
  return (
    <div
      role="tablist"
      className={cn('no-scrollbar flex shrink-0 gap-3.5 overflow-x-auto border-b border-line px-4', className)}
    >
      {tabs.map(tab => {
        const active = value === tab.id
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            ref={active ? intoView : undefined}
            onClick={() => onChange(tab.id)}
            className={cn(
              'relative flex items-center gap-1.5 py-2.5 text-sm font-medium whitespace-nowrap',
              'transition-colors duration-150 ease-out',
              active ? 'text-[var(--text)]' : 'muted hover:text-fg',
            )}
          >
            {tab.icon}
            {tab.label}
            {tab.count !== undefined ? (
              <span className="text-2xs font-normal tabular-nums subtle">{tab.count}</span>
            ) : null}
            {active ? (
              <motion.span
                layoutId={underline}
                transition={{ type: 'spring', stiffness: 420, damping: 36 }}
                className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-gradient-to-r from-accent to-glow"
              />
            ) : null}
          </button>
        )
      })}
    </div>
  )
}
