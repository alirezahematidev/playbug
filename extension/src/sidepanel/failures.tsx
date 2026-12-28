import type { Failure } from '@playbug/core'
import { sayFailed, sayOutcome } from '@playbug/core/browser'
import type { KeyboardEvent } from 'react'
import { Dot } from './bits'
import { cx } from './look'

const METHODS: Record<string, string> = { GET: 'text-info', HEAD: 'text-info', DELETE: 'text-danger' }

export interface Repeated {
  /** The newest one. */
  failure: Failure
  all: Failure[]
}

/** Pressing a broken button five times is one thing to choose, not five. Newest first. */
export function grouped(failures: Failure[]): Repeated[] {
  const groups = new Map<string, Repeated>()
  for (const failure of failures) {
    const key = [failure.kind, failure.method, failure.label, failure.status].join(' ')
    const group = groups.get(key)
    if (group) group.all.push(failure)
    else groups.set(key, { failure, all: [failure] })
  }
  return [...groups.values()]
}

/**
 * What failed and how, in words first. The request itself is under it for the developer
 * somebody turns the screen to. The same in every list of them.
 */
export function FailureLine({ failure, times }: { failure: Failure; times: number }) {
  const { kind, method, label, status } = failure
  const said = sayFailed(failure)
  return (
    <>
      <span className="min-w-0 flex-1">
        <span className="block truncate" dir="auto" data-cut={said}>
          {said}
        </span>
        {kind === 'request' ? (
          <span className="block truncate font-mono text-xs text-muted" dir="ltr" data-cut={label}>
            {method ? <span className={METHODS[method] ?? 'text-leaf'}>{method} </span> : null}
            {label}
            {status ? ` ${status}` : ''}
          </span>
        ) : null}
      </span>
      {times > 1 ? <span className="shrink-0 text-xs text-muted">×{times}</span> : null}
      <span
        className={cx(
          'shrink-0 text-xs font-medium',
          kind === 'request' && status && status < 500 ? 'text-warning' : 'text-danger',
        )}
      >
        {sayOutcome(failure)}
      </span>
    </>
  )
}

/** The arrows move between the choices of a group, as they do between a browser's own. */
function walkChoices(event: KeyboardEvent<HTMLElement>) {
  const way = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key]
  const choices = [...event.currentTarget.querySelectorAll<HTMLElement>('[role=radio]')]
  const at = choices.indexOf(event.target as HTMLElement)
  if (!way || at === -1) return
  event.preventDefault()
  const next = choices[(at + way + choices.length) % choices.length]
  next?.focus()
  next?.click()
}

/** "This one is the bug." None of them is an answer too, and it is the one it starts on. */
export function Culprit({
  title,
  failures,
  picked,
  onPick,
}: {
  title: string
  failures: Failure[]
  picked: Failure | null
  onPick: (failure: Failure | null) => void
}) {
  return (
    <div
      role="radiogroup"
      tabIndex={-1}
      aria-label={title}
      onKeyDown={walkChoices}
      className="min-w-0 shrink-0 overflow-hidden rounded-card border border-line bg-surface"
    >
      <div className="flex items-center gap-2 px-2.75 py-2.25">
        <h2 className="flex-1" aria-hidden="true">
          {title}
        </h2>
        {picked ? (
          <button type="button" onClick={() => onPick(null)} className="text-xs font-medium text-muted hover:text-fg">
            None of these
          </button>
        ) : null}
      </div>
      <div className="max-h-56 overflow-y-auto">
        {grouped(failures).map(({ failure, all }) => {
          const on = all.some(({ kind, ref }) => picked?.kind === kind && picked.ref === ref)
          return (
            <button
              key={`${all.at(-1)?.kind} ${all.at(-1)?.ref}`}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => onPick(failure)}
              className={cx(
                'flex w-full items-center gap-2 border-t border-line px-2.75 py-2.25 text-start transition-colors',
                on ? 'bg-danger-wash' : 'hover:bg-hover',
              )}
            >
              <Dot on={on} tone="danger" />
              <FailureLine failure={failure} times={all.length} />
            </button>
          )
        })}
      </div>
    </div>
  )
}
