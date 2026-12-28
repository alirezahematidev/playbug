import * as Radix from '@radix-ui/react-dropdown-menu'
import { Check, ChevronDown, X } from 'lucide-react'
import { cn } from '../lib/cn'

/** A filter that says what it is set to, and has its own way back to unset. */
export function FilterChip<T extends string>({
  label,
  options,
  value,
  onChange,
  single,
}: {
  label: string
  options: { value: T; label: string }[]
  value: T[]
  onChange: (value: T[]) => void
  /** Choosing one replaces the last, and closes the list. */
  single?: boolean
}) {
  const on = value.length > 0
  const said = options.filter(option => value.includes(option.value)).map(option => option.label)
  return (
    <span
      className={cn(
        'inline-flex h-9 shrink-0 items-center rounded-[var(--radius-control)] border text-sm transition-colors',
        on ? 'border-accent bg-accent-wash text-accent' : 'border-line-strong bg-surface hover:bg-hover',
      )}
    >
      <Radix.Root>
        <Radix.Trigger
          aria-label={on ? `${label}: ${said.join(', ')}` : label}
          className={cn('flex h-full max-w-52 items-center gap-1.5 rounded-[inherit]', on ? 'pr-1 pl-3' : 'px-3')}
        >
          <span className="truncate">
            {on ? (said.length > 2 ? `${said[0]} and ${said.length - 1} more` : said.join(', ')) : label}
          </span>
          {on ? null : <ChevronDown className="size-3.5 shrink-0 subtle" />}
        </Radix.Trigger>
        <Radix.Portal>
          <Radix.Content
            align="start"
            sideOffset={6}
            className="z-50 max-h-80 min-w-44 overflow-y-auto rounded-[var(--radius-control)] border border-line bg-raised p-1 shadow-[var(--shadow-pop)] data-[state=open]:animate-[playbug-in_120ms_var(--ease-out-quint)]"
          >
            {options.map(option => {
              const checked = value.includes(option.value)
              return (
                <Radix.CheckboxItem
                  key={option.value}
                  checked={checked}
                  // Several are usually wanted, so the list stays up while they are picked.
                  onSelect={event => !single && event.preventDefault()}
                  onCheckedChange={() =>
                    onChange(
                      checked
                        ? value.filter(entry => entry !== option.value)
                        : single
                          ? [option.value]
                          : [...value, option.value],
                    )
                  }
                  className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-sm outline-none data-[highlighted]:bg-hover"
                >
                  <Check className={cn('size-3.5 text-accent', !checked && 'invisible')} />
                  <span className="truncate" dir="auto">
                    {option.label}
                  </span>
                </Radix.CheckboxItem>
              )
            })}
          </Radix.Content>
        </Radix.Portal>
      </Radix.Root>
      {on ? (
        <button
          type="button"
          aria-label={`Clear ${label.toLowerCase()}`}
          onClick={() => onChange([])}
          className="grid h-full w-7 place-items-center rounded-[inherit] transition-opacity hover:opacity-70"
        >
          <X className="size-3.5" />
        </button>
      ) : null}
    </span>
  )
}
