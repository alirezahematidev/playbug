import * as Radix from '@radix-ui/react-dropdown-menu'
import type { ReactNode } from 'react'
import { cn } from '../../lib/cn'

export interface MenuItem {
  label: string
  /**
   * A second line, for an action whose name cannot carry what it does. The same
   * affordance `Select` already has, and the reason it exists here: a menu item
   * that has to be tried to be understood gets tried once and avoided after.
   */
  hint?: string
  icon?: ReactNode
  onSelect: () => void
  destructive?: boolean
  disabled?: boolean
}

/** Overflow actions, so a row is not a wall of icon buttons. */
export function DropdownMenu({
  trigger,
  items,
  align = 'end',
  onOpen,
}: {
  /** Its own `onClick` never runs: the menu opens on the way down and covers the page. */
  trigger: ReactNode
  /** For items that are fetched when somebody asks for them. */
  onOpen?: () => void
  items: (MenuItem | 'separator')[]
  align?: 'start' | 'end'
}) {
  return (
    <Radix.Root onOpenChange={open => open && onOpen?.()}>
      <Radix.Trigger asChild>{trigger}</Radix.Trigger>
      <Radix.Portal>
        <Radix.Content
          align={align}
          sideOffset={6}
          className={cn(
            'z-50 min-w-44 overflow-hidden rounded-[var(--radius-control)] border border-[var(--border)]',
            'bg-[var(--surface-raised)] p-1 shadow-[var(--shadow-pop)]',
            'data-[state=open]:animate-[playbug-in_120ms_var(--ease-out-quint)]',
          )}
        >
          {items.map((item, index) =>
            item === 'separator' ? (
              // oxlint-disable-next-line react/no-array-index-key -- a static menu definition never reorders.
              <Radix.Separator key={index} className="my-1 h-px bg-[var(--border)]" />
            ) : (
              <Radix.Item
                key={item.label}
                disabled={item.disabled}
                onSelect={item.onSelect}
                className={cn(
                  'flex cursor-pointer gap-2 rounded-md px-2.5 py-1.5 text-sm outline-none',
                  item.hint ? 'items-start' : 'items-center',
                  'data-[highlighted]:bg-[var(--surface-hover)]',
                  'data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
                  item.destructive && 'text-danger data-[highlighted]:bg-danger-wash',
                )}
              >
                <span className={cn('shrink-0', item.hint && 'pt-0.5')}>{item.icon}</span>
                <span className="grid gap-0.5">
                  <span>{item.label}</span>
                  {item.hint ? <span className="max-w-64 text-2xs leading-snug muted">{item.hint}</span> : null}
                </span>
              </Radix.Item>
            ),
          )}
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  )
}
