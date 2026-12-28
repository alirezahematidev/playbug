import { ChevronLeft, Check as Tick, Loader2, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { button, cx } from './look'

/** The scrolling middle of a screen. */
export const Body = ({ children, className }: { children: ReactNode; className?: string }) => (
  <main className={cx('flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3.5 *:shrink-0', className)}>
    {children}
  </main>
)

/** What a screen is for, always in reach. */
export const Foot = ({ children }: { children: ReactNode }) => (
  <div className="flex shrink-0 items-center gap-2 border-t border-line bg-raised px-3.5 py-3">{children}</div>
)

/** The top of a screen somebody goes back from. */
export function Back({ title, step, onBack }: { title: string; step?: string; onBack: () => void }) {
  return (
    <header className="flex shrink-0 items-center gap-2 border-b border-line py-2 ps-1.5 pe-3.5">
      <button type="button" onClick={onBack} className={button('ghost', 'icon')} aria-label="Back">
        <ChevronLeft className="size-4" />
      </button>
      <h1 className="min-w-0 flex-1 truncate text-lg font-semibold">{title}</h1>
      {step ? <span className="text-xs muted">{step}</span> : null}
    </header>
  )
}

const TONES = {
  info: 'bg-info-wash text-info',
  leaf: 'bg-leaf-wash text-leaf',
  danger: 'bg-danger-wash text-danger',
  warning: 'bg-warning-wash text-warning',
  plain: 'border border-line text-muted',
} as const
export type Tone = keyof typeof TONES

export const Tag = ({ tone, children }: { tone: Tone; children: ReactNode }) => (
  <span className={cx('inline-flex h-5.5 shrink-0 items-center rounded-md px-2 text-xs font-medium', TONES[tone])}>
    {children}
  </span>
)

/** Something to know before going on, in the colour of how much it matters. */
export function Notice({
  tone,
  icon: Icon,
  title,
  children,
}: {
  tone: 'warning' | 'danger' | 'accent'
  icon?: LucideIcon
  title?: string
  children: ReactNode
}) {
  const look = {
    warning: { box: 'border-warning bg-warning-wash', title: 'text-warning' },
    danger: { box: 'border-danger bg-danger-wash', title: 'text-danger' },
    accent: { box: 'border-accent bg-accent-wash', title: 'text-fg' },
  }[tone]
  return (
    <div className={cx('flex flex-col gap-1 rounded-card border p-2.75', look.box)} role="status">
      {title ? (
        <p className={cx('flex items-center gap-2 font-semibold', look.title)}>
          {Icon ? <Icon className="size-4 shrink-0" /> : null}
          {title}
        </p>
      ) : null}
      {children}
    </div>
  )
}

export function Labelled({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.25">
      <span className="text-xs font-medium muted">{label}</span>
      {children}
      {hint ? <span className="text-xs muted">{hint}</span> : null}
    </label>
  )
}

/** The same look for a control that is not one input, which a label cannot be put around. */
export function Captioned({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.25">
      <span className="text-xs font-medium muted">{label}</span>
      {children}
      {hint ? <span className="text-xs muted">{hint}</span> : null}
    </div>
  )
}

export const Check = ({
  checked,
  onChange,
  children,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  children: ReactNode
}) => (
  <button
    type="button"
    role="checkbox"
    aria-checked={checked}
    onClick={() => onChange(!checked)}
    className="group flex w-full items-center gap-2 rounded-md text-start active:opacity-80"
  >
    <span
      aria-hidden="true"
      className={cx(
        'grid size-4 shrink-0 place-items-center rounded-[5px] border transition-colors',
        checked ? 'border-fill bg-fill text-on-accent' : 'border-line-strong bg-(--field) group-hover:border-accent',
      )}
    >
      <Tick strokeWidth={3.5} className={cx('size-3 transition-transform', checked ? 'scale-100' : 'scale-0')} />
    </span>
    <span className="min-w-0 flex-1">{children}</span>
  </button>
)

/** The mark of one choice among several. What it sits in is what is pressed. */
export const Dot = ({ on, tone = 'accent' }: { on: boolean; tone?: 'accent' | 'danger' }) => (
  <span
    aria-hidden="true"
    className={cx(
      'grid size-4 shrink-0 place-items-center rounded-full border transition-colors',
      on ? (tone === 'danger' ? 'border-danger' : 'border-accent') : 'border-line-strong bg-(--field)',
    )}
  >
    <span
      className={cx(
        'size-2 rounded-full transition-transform',
        tone === 'danger' ? 'bg-danger' : 'bg-accent',
        on ? 'scale-100' : 'scale-0',
      )}
    />
  </span>
)

export const Spinner = ({ className = 'size-4' }: { className?: string }) => (
  <Loader2 className={cx('shrink-0 animate-spin', className)} aria-hidden="true" />
)

export const Waiting = ({ children }: { children: ReactNode }) => (
  <p className="flex items-center gap-2 muted" role="status">
    <Spinner /> {children}
  </p>
)

export const clock = (ms: number): string => {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export const size = (bytes: number): string =>
  bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

export function ago(at: number): string {
  const minutes = Math.floor((Date.now() - at) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${plural(minutes, 'minute')} ago`
  const hours = Math.floor(minutes / 60)
  return hours < 24 ? `${plural(hours, 'hour')} ago` : `${plural(Math.floor(hours / 24), 'day')} ago`
}
