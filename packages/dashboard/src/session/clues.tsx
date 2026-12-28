import { ArrowRight } from 'lucide-react'
import { ExchangeSummary } from '../components/exchange'
import { cn } from '../components/ui'
import { useOpenSession } from './context'
import type { Clue } from './moments'
import { clock, usePlayback } from './playback'

const looks: Record<Clue['kind'], { card: string; title: string }> = {
  returned: { card: 'border-warning/60 bg-warning-wash', title: 'text-warning' },
  walk: { card: 'border-line', title: 'text-fg' },
  odd: { card: 'border-info/50 bg-info-wash', title: 'text-info' },
  report: { card: 'border-line', title: 'text-fg' },
  culprit: { card: 'border-danger bg-danger-wash', title: 'text-danger' },
  cause: { card: 'border-accent/60 bg-accent-wash', title: 'text-accent' },
  request: { card: 'border-line', title: 'text-danger' },
  error: { card: 'border-line', title: 'text-danger' },
  mark: { card: 'border-line', title: 'text-[var(--mark-ink)]' },
  pointed: { card: 'border-line', title: 'text-[var(--mark-ink)]' },
}

const walked = {
  fixed: { card: 'border-leaf/50 bg-leaf-wash', title: 'text-leaf' },
  broken: { card: 'border-danger/50 bg-danger-wash', title: 'text-danger' },
  unsure: { card: 'border-line', title: 'text-fg' },
}

/** A row of what matters, over everything else. Each one is also the way to it. */
export function Clues({ clues }: { clues: Clue[] }) {
  const { open, reproduce } = useOpenSession()
  const playback = usePlayback()
  if (!clues.length) return null
  const look = (clue: Clue) => (clue.verdict ? walked[clue.verdict] : looks[clue.kind])

  const follow = (clue: Clue) => {
    // Three seconds earlier: what somebody did just before is half of what went wrong.
    if (clue.t !== undefined)
      playback?.seek(Math.max(0, clue.t - (clue.kind === 'mark' || clue.kind === 'pointed' ? 0 : 3000)), false)
    if (clue.kind === 'report' || clue.kind === 'returned') open('details')
    else if (clue.kind === 'walk') reproduce()
    else if (clue.surprise?.exchangeId) open('network', { req: clue.surprise.exchangeId, path: clue.surprise.at })
    else if (clue.cause?.exchangeId) open('network', { req: clue.cause.exchangeId, path: clue.cause.path })
    else if (clue.exchange) open('network', { req: clue.exchange.id })
    else if (clue.logIndex !== undefined) open('console', { log: clue.logIndex })
  }

  return (
    <section aria-label="What went wrong" className="border-b border-line">
      <ul className="no-scrollbar flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 py-3 sm:scroll-px-5 sm:px-5">
        {clues.map(clue => (
          <li key={clue.id} className="w-[min(18rem,82vw)] shrink-0 grow snap-start">
            <button
              type="button"
              onClick={() => follow(clue)}
              className={cn(
                'group grid h-full w-full grid-shrink content-start gap-1 rounded-[var(--radius-card)] border bg-surface px-3.5 py-2.5 text-left transition-colors hover:border-line-strong',
                look(clue).card,
              )}
            >
              <span className="flex items-center gap-2 text-xs font-medium">
                <span className={cn('min-w-0 flex-1 truncate', look(clue).title)}>{clue.title}</span>
                {clue.t === undefined ? (
                  <ArrowRight className="size-3 subtle transition-transform group-hover:translate-x-0.5" />
                ) : (
                  <span className="font-mono tabular-nums muted">{clock(clue.t)}</span>
                )}
              </span>
              {clue.exchange ? <ExchangeSummary exchange={clue.exchange} /> : null}
              {clue.line ? (
                <span
                  dir="auto"
                  className={cn('line-clamp-2 text-xs break-words', clue.kind === 'error' && 'font-mono')}
                >
                  {clue.line}
                </span>
              ) : null}
              {clue.detail ? (
                <span
                  dir="auto"
                  className={cn(
                    'truncate text-2xs muted',
                    clue.kind !== 'report' &&
                      clue.kind !== 'walk' &&
                      clue.kind !== 'returned' &&
                      clue.kind !== 'pointed' &&
                      'font-mono',
                  )}
                >
                  {clue.detail}
                </span>
              ) : null}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
