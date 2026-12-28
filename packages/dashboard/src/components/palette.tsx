import { statusLabels } from '@playbug/core'
import * as Radix from '@radix-ui/react-dialog'
import { ArrowRight, FileSearch, Loader2, Search } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { useCapsules } from '../lib/api'
import { type Command, matching, useOffered } from '../lib/commands'
import { useDebounced } from '../lib/debounce'
import { relativeTime } from '../lib/format'
import { useChosenProject } from '../lib/projects'
import { cn } from './ui'

/** Go anywhere, find any session, do anything the open screen can do. */
export function Palette({
  open,
  onOpenChange,
  always,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** What there is wherever somebody is. */
  always: Command[]
}) {
  return (
    <Radix.Root open={open} onOpenChange={onOpenChange}>
      <Radix.Portal>
        <Radix.Overlay className="fixed inset-0 z-50 bg-[var(--overlay)]" />
        <Radix.Content
          aria-describedby={undefined}
          className="fixed top-[max(1rem,12dvh)] left-1/2 z-50 w-[calc(100vw-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-[var(--radius-card)] border border-line-strong bg-raised shadow-[var(--shadow-pop)] focus:outline-none"
        >
          <Radix.Title className="sr-only">Search and commands</Radix.Title>
          <Finder always={always} onDone={() => onOpenChange(false)} />
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  )
}

interface Entry {
  id: string
  group: string
  label: string
  hint?: string
  icon?: ReactNode
  keys?: string
  run: () => void
}

function Finder({ always, onDone }: { always: Command[]; onDone: () => void }) {
  const navigate = useNavigate()
  const offered = useOffered()
  const { project } = useChosenProject()
  const [text, setText] = useState('')
  const [at, setAt] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const search = useDebounced(text.trim(), 180)
  const { data, isFetching, isPlaceholderData } = useCapsules(
    { project: project?.id, search: search || undefined, limit: search ? 8 : 5 },
    true,
  )

  /** What is listed still answers the words before these. */
  const behind = isPlaceholderData || search !== text.trim()

  const entries = useMemo<Entry[]>(() => {
    // Enter takes the first row, so a session that has nothing to do with the words cannot be it.
    const words = behind ? text.toLowerCase().split(/\s+/).filter(Boolean) : []
    const found = (data?.capsules ?? []).filter(({ title }) => words.every(word => title.toLowerCase().includes(word)))
    const commands = [...offered, { title: 'Go to', commands: always }].flatMap(group =>
      matching(group.commands, text).map(command => ({ ...command, group: group.title })),
    )
    const sessions = found.map(capsule => ({
      id: `session-${capsule.id}`,
      group: text.trim() ? 'Sessions' : 'Latest sessions',
      label: capsule.title,
      hint: `${statusLabels[capsule.status]} · ${capsule.environment.route} · ${relativeTime(capsule.createdAt)}`,
      icon: <FileSearch className="size-4" />,
      run: () => void navigate(`/c/${capsule.id}`),
    }))
    const everywhere = text.trim()
      ? [
          {
            id: 'all',
            group: 'Sessions',
            label: `Search the inbox for “${text.trim()}”`,
            hint: 'Titles, notes, addresses, statuses and console text',
            icon: <Search className="size-4" />,
            run: () => void navigate(`/?q=${encodeURIComponent(text.trim())}&view=all&custom=1`),
          },
        ]
      : []
    // Typed words are usually a bug. An empty box is usually somebody going somewhere.
    return text.trim() ? [...commands.slice(0, 6), ...sessions, ...everywhere] : [...commands, ...sessions]
  }, [offered, always, text, data, behind, navigate])

  // oxlint-disable-next-line react/exhaustive-deps -- another question starts at its first answer.
  useEffect(() => setAt(0), [text])
  const chosen = Math.min(at, entries.length - 1)
  const move = (to: number) => {
    const next = (to + entries.length) % entries.length
    setAt(next)
    list.current?.querySelector(`[data-index="${next}"]`)?.scrollIntoView({ block: 'nearest' })
  }
  const run = (entry: Entry | undefined) => {
    if (!entry) return
    onDone()
    entry.run()
  }

  return (
    <>
      <div className="flex items-center gap-2.5 border-b border-line px-4">
        {(isFetching || behind) && text ? (
          <Loader2 className="size-4 shrink-0 animate-spin subtle" />
        ) : (
          <Search className="size-4 shrink-0 subtle" />
        )}
        <input
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- a dialog that is one text field, opened to type in it.
          autoFocus
          value={text}
          onChange={event => setText(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'ArrowDown') move(chosen + 1)
            else if (event.key === 'ArrowUp') move(chosen - 1)
            else if (event.key === 'Enter') run(entries[chosen])
            else return
            event.preventDefault()
          }}
          role="combobox"
          aria-expanded
          aria-controls="palette-list"
          aria-activedescendant={entries[chosen] ? `palette-${entries[chosen].id}` : undefined}
          aria-label="Search sessions, or say what to do"
          placeholder="Search sessions, or say what to do"
          dir="auto"
          className="h-12 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-subtle"
        />
        <kbd className="rounded border border-line px-1.5 text-2xs subtle">Esc</kbd>
      </div>
      <div
        ref={list}
        id="palette-list"
        role="listbox"
        aria-label="Results"
        className="max-h-[min(26rem,60dvh)] overflow-y-auto p-1.5"
      >
        {entries.map((entry, index) => (
          <div key={entry.id} role="presentation">
            {entry.group === entries[index - 1]?.group ? null : (
              <p className="px-2.5 pt-2.5 pb-1 text-2xs font-medium subtle">{entry.group}</p>
            )}
            <button
              type="button"
              id={`palette-${entry.id}`}
              role="option"
              aria-selected={index === chosen}
              data-index={index}
              tabIndex={-1}
              onPointerMove={() => index !== chosen && setAt(index)}
              onClick={() => run(entry)}
              className={cn(
                'flex w-full items-center gap-3 rounded-[var(--radius-control)] px-2.5 py-2 text-left text-sm',
                index === chosen && 'bg-accent-wash',
              )}
            >
              <span className={cn('shrink-0', index === chosen ? 'text-accent' : 'subtle')}>
                {entry.icon ?? <ArrowRight className="size-4" />}
              </span>
              <span className="grid min-w-0 flex-1">
                <span className="truncate" dir="auto">
                  {entry.label}
                </span>
                {entry.hint ? <span className="truncate text-2xs muted">{entry.hint}</span> : null}
              </span>
              {entry.keys ? (
                <kbd className="shrink-0 rounded border border-line px-1.5 text-2xs subtle">{entry.keys}</kbd>
              ) : null}
            </button>
          </div>
        ))}
        {entries.length ? null : <p className="px-3 py-8 text-center text-xs muted">Nothing is called that.</p>}
      </div>
    </>
  )
}
