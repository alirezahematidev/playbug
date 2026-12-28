import type { ActionEntry, Exchange, LogEntry } from '@playbug/core'
import {
  AlertTriangle,
  ChevronRight,
  KeyRound,
  MousePointerClick,
  Navigation,
  PencilLine,
  ScrollText,
  Send,
  StickyNote,
  TerminalSquare,
} from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useMemo, useState } from 'react'
import { ExchangeDetail, ExchangeSummary } from '../components/exchange'
import { CopyButton, Empty, Select } from '../components/ui'
import { cn } from '../lib/cn'
import { duration } from '../lib/format'
import { buildTimeline, type Step, stepsToText, type TimelineGroup, type TimelineItem } from '../lib/timeline'

const icons: Record<ActionEntry['kind'], typeof MousePointerClick> = {
  click: MousePointerClick,
  input: PencilLine,
  submit: Send,
  route: Navigation,
  key: KeyRound,
  scroll: ScrollText,
  note: StickyNote,
}

/** What the network tab calls the same thing, so the two read as one control. */
type Show = 'api' | 'all' | 'actions'

/**
 * The steps to reproduce QA never had to write, with what the app did after each.
 *
 * It used to be one flat list — `click div "…"`, then `post /api/…` as a line of
 * the same weight — so the reader had to work out for themselves which click a
 * failing call belonged to, and no row opened: the request's body was in another
 * tab. Now every request and console error hangs off the step it followed (see
 * `stepBefore` for exactly what "followed" promises), a failure is marked where it
 * happened, and any request opens in place with its payload and response.
 *
 * `show` keeps the network tab's filter and default: everything the app pulls
 * through `fetch` is recorded — fonts, chunks, images — because replay has to
 * serve them back, and a timeline buried in them is not one anyone reads. A
 * failing asset is never the part that gets hidden.
 */
export function StepsPanel({
  actions,
  exchanges = [],
  logs = [],
}: {
  actions: ActionEntry[]
  exchanges?: Exchange[]
  logs?: LogEntry[]
}) {
  const [show, setShow] = useState<Show>('api')
  const [open, setOpen] = useState<string | null>(null)
  const capsule = useMemo(() => ({ actions, exchanges, logs }), [actions, exchanges, logs])
  const groups = useMemo(
    () =>
      show === 'actions'
        ? buildTimeline({ actions, exchanges: [], logs: [] })
        : buildTimeline(capsule, { assets: show === 'all' }),
    [capsule, actions, show],
  )
  const text = useMemo(() => stepsToText(capsule), [capsule])

  if (!actions.length && !exchanges.length) {
    return (
      <Empty
        icon={<MousePointerClick className="size-5" />}
        title="No interactions recorded"
        body="This session was filed without a recording running — from a screenshot, usually. The note, the screenshots and the console are what there is."
      />
    )
  }

  return (
    <div className="grid grid-shrink gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] muted">
          {actions.length} step{actions.length === 1 ? '' : 's'} by QA — each with what the app did before the next one.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <CopyButton value={text} label="Copy steps" />
          <Select
            value={show}
            onChange={setShow}
            aria-label="Filter the timeline"
            className="w-48"
            options={[
              { value: 'api' as const, label: 'Steps and API calls', hint: 'What QA did, and what the app asked for' },
              { value: 'all' as const, label: 'Steps and every request', hint: 'Assets too: scripts, images, fonts' },
              { value: 'actions' as const, label: 'Steps only', hint: 'Just what QA did' },
            ]}
          />
        </div>
      </div>

      <ol className="grid grid-shrink gap-0">
        {groups.map((group, index) => (
          <Group
            key={group.step ? `s${group.step.n}` : 'before'}
            group={group}
            last={index === groups.length - 1}
            open={open}
            onToggle={id => setOpen(current => (current === id ? null : id))}
          />
        ))}
      </ol>
    </div>
  )
}

function Group({
  group,
  last,
  open,
  onToggle,
}: {
  group: TimelineGroup
  last: boolean
  open: string | null
  onToggle: (id: string) => void
}) {
  const step = group.step
  const broken = group.items.some(item => item.type === 'log' || item.broken)
  const Icon = step ? (icons[step.kind] ?? MousePointerClick) : Navigation

  return (
    // min-w-0 all the way down: a grid item's minimum is its content's, and a
    // truncated URL's content is the whole URL on one line — one long call made
    // the column 2,690px wide.
    <li className="relative grid min-w-0 grid-cols-[3rem_1.75rem_1fr] gap-2 pb-2">
      <span className="pt-1 text-right font-mono text-[11px] tabular-nums muted">
        {step ? duration(step.t) : duration(group.items[0]?.t ?? 0)}
      </span>
      <span className="relative grid content-start justify-items-center">
        <span
          className={cn(
            'z-[1] grid size-6 place-items-center rounded-full border border-[var(--border)] bg-[var(--surface)]',
            broken && 'border-danger/30 bg-danger-wash',
          )}
        >
          <Icon className={cn('size-3 muted', broken && 'text-danger')} />
        </span>
        {last ? null : <span className="absolute top-6 -bottom-0 w-px bg-[var(--border)]" />}
      </span>
      <div className="grid min-w-0 grid-shrink gap-1 pt-0.5">
        {step ? <StepLine step={step} /> : <p className="text-xs muted">Before QA did anything — the page loading</p>}
        {group.items.length ? (
          <ul className="grid grid-shrink gap-0.5">
            {group.items.map(item => (
              <Item key={itemId(item)} item={item} open={open === itemId(item)} onToggle={onToggle} />
            ))}
          </ul>
        ) : null}
      </div>
    </li>
  )
}

const itemId = (item: TimelineItem): string => (item.type === 'request' ? item.exchange.id : `log-${item.index}`)

function StepLine({ step }: { step: Step }) {
  return (
    <p className="text-xs break-words" dir="auto">
      <span className="font-mono text-[11px] subtle">{step.n}.</span> <span className="muted">{step.verb}</span>{' '}
      <span className={cn(step.kind === 'route' && 'font-mono break-all')}>{step.subject}</span>
      {step.element ? <span className="subtle"> ({step.element})</span> : null}
      {step.detail ? <span className="muted"> {step.detail}</span> : null}
      {/* The one step in a list of paths where the reader has to notice the
          ground moved under them. */}
      {step.moved ? (
        <span className="ml-1.5 rounded bg-info-wash px-1.5 py-0.5 text-[10px] text-info">new site</span>
      ) : null}
    </p>
  )
}

function Item({ item, open, onToggle }: { item: TimelineItem; open: boolean; onToggle: (id: string) => void }) {
  const id = itemId(item)
  const bad = item.type === 'log' ? item.log.level === 'error' : item.broken
  return (
    <li
      className={cn(
        'min-w-0 rounded-md border border-transparent',
        bad && 'border-danger/30 bg-danger-wash',
        open && 'border-[var(--border)] bg-[var(--surface-sunken)]',
      )}
    >
      <button
        type="button"
        onClick={() => onToggle(id)}
        aria-expanded={open}
        className="flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left transition-colors hover:bg-[var(--surface-hover)]"
      >
        <ChevronRight className={cn('size-3 shrink-0 subtle transition-transform', open && 'rotate-90')} />
        <span className="w-12 shrink-0 font-mono text-[10px] tabular-nums subtle">+{duration(item.t)}</span>
        {item.type === 'request' ? (
          <ExchangeSummary exchange={item.exchange} className="flex-1" />
        ) : (
          <span className="flex min-w-0 flex-1 items-center gap-2 text-xs">
            {item.log.level === 'error' ? (
              <AlertTriangle className="size-3 shrink-0 text-danger" />
            ) : (
              <TerminalSquare className="size-3 shrink-0 text-warning" />
            )}
            <span
              className={cn('min-w-0 truncate font-mono', item.log.level === 'error' ? 'text-danger' : 'text-warning')}
              dir="auto"
            >
              {item.log.text.split('\n')[0]}
            </span>
          </span>
        )}
      </button>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="overflow-hidden"
          >
            <div className="px-3 pt-1 pb-3">
              {item.type === 'request' ? (
                <ExchangeDetail exchange={item.exchange} />
              ) : (
                <pre className="max-h-72 overflow-auto rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words">
                  {item.log.text}
                  {item.log.stack ? `\n\n${item.log.stack}` : ''}
                </pre>
              )}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </li>
  )
}
