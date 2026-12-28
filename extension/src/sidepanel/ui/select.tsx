import * as RadixSelect from '@radix-ui/react-select'
import { clsx } from 'clsx'
import { Check, ChevronDown } from 'lucide-react'

export interface Option<T extends string> {
  value: T
  label: string
  hint?: string
  tone?: 'default' | 'warn'
}

/**
 * The panel is 360px of someone's screen, so the OS dropdown a native <select>
 * opens is both oversized and visually foreign. This one matches the panel.
 */
export function Select<T extends string>({
  value,
  onChange,
  options,
  size = 'md',
  className,
  'aria-label': ariaLabel,
}: {
  value: T
  onChange: (value: T) => void
  options: Option<T>[]
  size?: 'sm' | 'md'
  className?: string
  'aria-label'?: string
}) {
  const active = options.find(option => option.value === value)

  return (
    <RadixSelect.Root value={value} onValueChange={next => onChange(next as T)}>
      <RadixSelect.Trigger
        aria-label={ariaLabel}
        className={clsx(
          'inline-flex cursor-pointer items-center justify-between gap-1.5 rounded-control border',
          'bg-(--field) text-left transition-colors hover:border-subtle',
          'data-[state=open]:border-accent',
          active?.tone === 'warn' ? 'border-warning text-warning' : 'border-line-strong text-fg',
          size === 'sm' ? 'h-7 px-2 text-xs' : 'h-8.5 px-2.5',
          className,
        )}
      >
        <RadixSelect.Value />
        <RadixSelect.Icon>
          <ChevronDown className="size-3 shrink-0 opacity-60" />
        </RadixSelect.Icon>
      </RadixSelect.Trigger>

      <RadixSelect.Portal>
        <RadixSelect.Content
          position="popper"
          sideOffset={4}
          className="z-50 overflow-hidden rounded-control border border-line-strong bg-raised p-1 shadow-(--shadow-pop)"
        >
          <RadixSelect.Viewport className="max-h-64">
            {options.map(option => (
              <RadixSelect.Item
                key={option.value}
                value={option.value}
                className={clsx(
                  'relative flex cursor-pointer items-center rounded-md py-1.5 pr-7 pl-2 text-sm outline-none select-none',
                  'data-[highlighted]:bg-hover',
                  option.tone === 'warn' ? 'text-warning' : 'text-fg',
                )}
              >
                <span className="flex-1">
                  <RadixSelect.ItemText>{option.label}</RadixSelect.ItemText>
                  {option.hint ? <span className="block text-xs text-muted">{option.hint}</span> : null}
                </span>
                <RadixSelect.ItemIndicator className="absolute right-1.5">
                  <Check className="size-3.5 text-accent" />
                </RadixSelect.ItemIndicator>
              </RadixSelect.Item>
            ))}
          </RadixSelect.Viewport>
        </RadixSelect.Content>
      </RadixSelect.Portal>
    </RadixSelect.Root>
  )
}
