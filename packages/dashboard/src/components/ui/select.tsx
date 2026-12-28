import * as RadixSelect from '@radix-ui/react-select'
import { Check, ChevronDown } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '../../lib/cn'

export interface SelectOption<T extends string = string> {
  value: T
  label: string
  hint?: string
  icon?: ReactNode
}

const contentClass = cn(
  'z-50 overflow-hidden rounded-[var(--radius-control)] border border-[var(--border)]',
  'bg-[var(--surface-raised)] p-1 shadow-[var(--shadow-pop)]',
  'data-[state=open]:animate-[playbug-in_120ms_var(--ease-out-quint)]',
)

const itemClass = cn(
  'relative flex cursor-pointer select-none items-center gap-2 rounded-md py-1.5 pr-8 pl-2.5 text-sm outline-none',
  'data-[highlighted]:bg-[var(--surface-hover)] data-[state=checked]:text-[var(--accent)]',
  'data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
)

/**
 * Replaces the native <select>. Native cannot be themed to match the rest of the
 * app, cannot show an icon or a hint per row, and renders an OS popup that looks
 * pasted in from another decade.
 */
export function Select<T extends string>({
  value,
  onChange,
  options,
  placeholder = 'Select…',
  size = 'md',
  className,
  triggerLabel,
  'aria-label': ariaLabel,
}: {
  value: T
  onChange: (value: T) => void
  options: SelectOption<T>[]
  placeholder?: string
  size?: 'sm' | 'md'
  className?: string
  /** Overrides what the closed trigger shows, e.g. a prefix like "Severity: Major". */
  triggerLabel?: ReactNode
  'aria-label'?: string
}) {
  const active = options.find(option => option.value === value)

  return (
    <RadixSelect.Root value={value} onValueChange={next => onChange(next as T)}>
      <RadixSelect.Trigger
        aria-label={ariaLabel}
        className={cn(
          'inline-flex items-center justify-between gap-2 rounded-[var(--radius-control)]',
          'border border-line-strong bg-[var(--field)] text-left transition-colors',
          'hover:border-subtle focus:outline-none focus-visible:border-accent',
          'data-[state=open]:border-[var(--accent)]',
          size === 'sm' ? 'h-7 px-2 text-xs' : 'h-9 px-3 text-sm',
          className,
        )}
      >
        <span className="flex min-w-0 items-center gap-1.5 truncate">
          {active?.icon}
          {triggerLabel ?? <RadixSelect.Value placeholder={placeholder} />}
        </span>
        <RadixSelect.Icon>
          <ChevronDown className="size-3.5 shrink-0 subtle" />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>

      <RadixSelect.Portal>
        <RadixSelect.Content position="popper" sideOffset={6} className={contentClass}>
          <RadixSelect.Viewport className="max-h-72">
            {options.map(option => (
              <RadixSelect.Item key={option.value} value={option.value} className={itemClass}>
                {option.icon}
                <span className="min-w-0 flex-1">
                  <RadixSelect.ItemText>{option.label}</RadixSelect.ItemText>
                  {option.hint ? <span className="block text-2xs subtle">{option.hint}</span> : null}
                </span>
                <RadixSelect.ItemIndicator className="absolute right-2">
                  <Check className="size-3.5" />
                </RadixSelect.ItemIndicator>
              </RadixSelect.Item>
            ))}
          </RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  )
}
