import * as Radix from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '../../lib/cn'
import { Button } from '../ui'

/** Modal for the create and edit forms. Radix handles focus trap and escape. */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  wide,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: string
  children: ReactNode
  footer?: ReactNode
  wide?: boolean
}) {
  return (
    <Radix.Root open={open} onOpenChange={onOpenChange}>
      <Radix.Portal>
        <Radix.Overlay className="fixed inset-0 z-50 bg-[var(--overlay)] backdrop-blur-[2px]" />
        <Radix.Content
          className={cn(
            'fixed top-1/2 left-1/2 z-50 grid max-h-[88dvh] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2',
            'grid-rows-[auto_1fr_auto] overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)]',
            'bg-[var(--surface-raised)] shadow-[var(--shadow-pop)] focus:outline-none',
            wide ? 'max-w-2xl' : 'max-w-lg',
          )}
        >
          <header className="flex items-start justify-between gap-4 border-b border-[var(--border)] px-5 py-4">
            <div className="grid gap-1">
              <Radix.Title className="text-base font-semibold">{title}</Radix.Title>
              {description ? (
                <Radix.Description className="text-xs leading-relaxed muted">{description}</Radix.Description>
              ) : null}
            </div>
            <Radix.Close asChild>
              <Button size="icon" variant="ghost" aria-label="Close">
                <X className="size-4" />
              </Button>
            </Radix.Close>
          </header>

          <div className="min-h-0 overflow-y-auto px-5 py-4">{children}</div>

          {footer ? (
            <footer className="flex items-center justify-end gap-2 border-t border-[var(--border)] px-5 py-3.5">
              {footer}
            </footer>
          ) : null}
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  )
}
