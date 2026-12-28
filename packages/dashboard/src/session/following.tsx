import { useEffect, useRef } from 'react'
import { cn } from '../components/ui'
import type { Step } from '../lib/timeline'
import { clock, usePlayback, usePlaybackValue } from './playback'

/** What the reporter was doing, under the video of them doing it. It keeps up as it plays. */
export function Following({ steps }: { steps: Step[] }) {
  const playback = usePlayback()
  const list = useRef<HTMLOListElement>(null)
  const current = usePlaybackValue(state => steps.filter(step => step.t <= state.now + 50).length - 1)
  useEffect(() => {
    const row = list.current?.children[current]
    // Within the list only: scrolling the row into view would move the whole page on a phone.
    if (row instanceof HTMLElement && list.current) {
      list.current.scrollTop = row.offsetTop - list.current.clientHeight / 2 + row.clientHeight / 2
    }
  }, [current])
  if (!steps.length) return null
  return (
    <ol ref={list} aria-label="Steps" className="relative hidden min-h-0 flex-1 overflow-y-auto lg:block">
      {steps.map((step, index) => (
        <li key={step.n}>
          <button
            type="button"
            onClick={() => playback?.seek(step.t, false)}
            aria-current={index === current ? 'step' : undefined}
            className={cn(
              'flex w-full gap-3 rounded-md px-2.5 py-1 text-left text-xs transition-colors hover:bg-hover',
              index === current ? 'bg-accent-wash text-fg' : index > current ? 'subtle' : 'muted',
            )}
          >
            <span className="w-8 shrink-0 pt-px text-right font-mono text-2xs tabular-nums">{clock(step.t)}</span>
            <span dir="auto" className="min-w-0 flex-1 truncate">
              {step.verb}{' '}
              <span className={cn(index <= current && 'text-fg', step.kind === 'note' && 'text-[var(--mark-ink)]')}>
                {step.subject}
              </span>{' '}
              {step.detail}
            </span>
          </button>
        </li>
      ))}
    </ol>
  )
}
