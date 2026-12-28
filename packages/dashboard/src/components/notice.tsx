import type { ReactNode } from 'react'
import { messageOf } from '../lib/api'
import { cn } from './ui'

const tones = {
  plain: 'border-[var(--border)] bg-[var(--surface-sunken)]',
  good: 'border-leaf/30 bg-leaf-wash',
  warning: 'border-warning/30 bg-warning-wash',
  error: 'border-danger/30 bg-danger-wash',
}

export function Notice({
  tone = 'plain',
  className,
  children,
}: {
  tone?: keyof typeof tones
  className?: string
  children: ReactNode
}) {
  return (
    <div
      className={cn(
        'rounded-[var(--radius-control)] border px-3 py-2.5 text-xs leading-relaxed break-words',
        tones[tone],
        className,
      )}
    >
      {children}
    </div>
  )
}

/** What went wrong, where it went wrong. Renders nothing while nothing has. */
export function Problem({ error, className }: { error: unknown; className?: string }) {
  if (!error) return null
  return (
    <p role="alert" className={cn('text-xs leading-relaxed text-danger', className)}>
      {messageOf(error)}
    </p>
  )
}
