import type { ReactNode } from 'react'
import { cn } from '../lib/cn'
import { Tooltip } from './ui'

/**
 * The charts, in plain HTML.
 *
 * No chart library: three shapes are needed here — a column, a horizontal bar and
 * a stacked proportion — and every one of them is a div with a width or a height.
 * A library would arrive with its own palette, its own type scale and its own
 * default look, which is exactly the thing the theme exists to prevent.
 *
 * The specs are fixed across all three: marks no thicker than 24px, a 4px rounded
 * data-end with the baseline end square, a 2px surface gap doing the separating
 * rather than a border, hairline recessive axes, and values on the axis and in the
 * tooltip rather than printed on every mark.
 *
 * Colour is one series hue from `@theme` (`--info`) for magnitude, and
 * the reserved status pair (sage for caught, red for escaped) where the two halves
 * mean good and bad. Both were checked for contrast against the paper and for
 * separation under colour-blind simulation; the labels carry the identity anyway,
 * so nothing here is readable by hue alone.
 */

const SERIES = 'bg-[var(--info)]'
/** The same hue, receded: the part-of-whole track a filled portion sits in. */
const TRACK = 'bg-[var(--info)]/15'

export interface Column {
  /** Under the mark. Kept short — the full name goes in the tooltip. */
  label: string
  value: number
  /** The tooltip line. Every value a mark does not print directly lives here. */
  hint: string
  /** A second line under the label — the paired measure, never a second axis. */
  foot?: string
  /** Not finished yet, so the value is partial: drawn hollow rather than dropped. */
  partial?: boolean
}

/** More than this many labels run into each other, so past it only every few columns get one. */
const LABELS = 12

/** The newest column is the last one, and on a phone it is the one that would start out of sight. */
const showNewest = (track: HTMLDivElement | null) => {
  if (track) track.scrollLeft = track.scrollWidth
}

/**
 * Columns against a shared baseline.
 *
 * The plot keeps its height whether or not there is data in it, so a chart that
 * arrives after its card does not shove the page down. Below roughly 26rem the
 * track scrolls sideways instead of squeezing the marks into slivers.
 */
export function Columns({
  data,
  max,
  format,
  height = 'h-40',
}: {
  data: Column[]
  /** Forced axis top, when two charts have to be read against each other. */
  max?: number
  format: (value: number) => string
  height?: string
}) {
  const top = Math.max(max ?? 0, ...data.map(column => column.value), 1)
  // The one directly-labelled mark: the tallest. Everything else is on the axis
  // and in the tooltip — a number over every column is noise nobody reads.
  const peak = data.reduce((best, column) => (column.value > best ? column.value : best), 0)
  let labelled = false
  const every = Math.ceil(data.length / LABELS)

  return (
    // min-w-0 on both wrappers, and it is load-bearing rather than tidy: a grid
    // or flex item's default `min-width: auto` refuses to shrink below its
    // content, so the scrolling track's own min-width propagated all the way out
    // and made the *page* 617px wide at a 400px viewport. The container has to be
    // allowed to be narrower than what it scrolls.
    <div className="grid min-w-0 gap-2">
      <div className="flex min-w-0 gap-3">
        {/* Axis. Two ticks, because a twelve-column chart with five gridlines is
            mostly gridlines. */}
        <div className={cn('flex w-10 shrink-0 flex-col justify-between text-right text-2xs subtle', height)}>
          <span className="tabular-nums">{format(top)}</span>
          <span className="tabular-nums">0</span>
        </div>
        <div ref={showNewest} className="-mt-4 min-w-0 flex-1 overflow-x-auto pt-4 pb-3">
          {/* Wide enough that twelve columns keep a readable label each and the
              track scrolls on a phone, rather than squeezing "Jun 22" down to
              "Jun …" and the marks down to slivers. */}
          <div className="min-w-[33rem]">
            <div className={cn('flex items-end gap-0.5 border-b border-[var(--border)]', height)}>
              {data.map(column => {
                const show = column.value === peak && column.value > 0 && !labelled
                if (show) labelled = true
                return (
                  <Tooltip key={column.label} label={column.hint}>
                    {/* The whole slot is the hit target, not just the mark: a
                        two-pixel bar is not something a pointer can find. */}
                    <div className="group flex h-full min-w-0 flex-1 cursor-default flex-col justify-end">
                      {/* No height of its own: in the flow it squeezed the tallest column
                          until it stood lower than its equals. */}
                      {show ? (
                        <span className="flex h-0 items-end justify-center pb-0.5 text-2xs tabular-nums muted">
                          {format(column.value)}
                        </span>
                      ) : null}
                      <div
                        style={{ height: `${Math.max(column.value > 0 ? 2 : 0, (column.value / top) * 100)}%` }}
                        className={cn(
                          'mx-auto w-full max-w-6 rounded-t-[4px] transition-colors',
                          column.partial ? cn(TRACK, 'border-t-2 border-[var(--info)]') : SERIES,
                          'group-hover:bg-[var(--info)]',
                        )}
                      />
                    </div>
                  </Tooltip>
                )
              })}
            </div>
            <div className="flex gap-0.5 pt-1.5">
              {data.map((column, index) => (
                <div key={column.label} className="min-w-0 flex-1 text-center">
                  {/* Wider than its own column on purpose: its neighbours have no label.
                      Counted from the middle of a group, so neither end sticks out. */}
                  <p className="flex justify-center text-2xs whitespace-nowrap muted">
                    {(data.length - 1 - index) % every === Math.floor(every / 2) ? column.label : null}
                  </p>
                  {column.foot ? <p className="truncate text-2xs tabular-nums subtle">{column.foot}</p> : null}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export interface Bar {
  label: string
  value: number
  hint: string
  /** Printed at the tip. */
  text: string
}

/** Horizontal bars, sorted by the caller. The label is the axis, so there is no other. */
export function Bars({ data }: { data: Bar[] }) {
  const top = Math.max(...data.map(bar => bar.value), 1)
  return (
    <div className="grid grid-shrink gap-3">
      {data.map(bar => (
        <Tooltip key={`${bar.label} ${bar.text}`} label={bar.hint}>
          {/* The words over the bar: beside it they were cut to a dozen letters, and a longer
              number at the tip made that row's bar shorter than another of the same value. */}
          <div className="grid min-w-0 grid-shrink cursor-default gap-1">
            <p className="flex items-baseline gap-3 text-xs">
              <span className="min-w-0 flex-1 truncate" dir="auto">
                {bar.label}
              </span>
              <span className="shrink-0 tabular-nums muted">{bar.text}</span>
            </p>
            <div
              style={{ width: `${Math.max(1, (bar.value / top) * 100)}%` }}
              className={cn('h-1.5 rounded-r-[3px] transition-colors', SERIES)}
            />
          </div>
        </Tooltip>
      ))}
    </div>
  )
}

/**
 * A part of a whole: the filled portion inside its track.
 *
 * One hue at two steps rather than two hues — this is a share of a total, not two
 * things being compared, and a second hue would say otherwise.
 */
export function Portion({
  value,
  total,
  hint,
  className,
}: {
  value: number
  total: number
  hint: string
  className?: string
}) {
  return (
    <Tooltip label={hint}>
      <div className={cn('cursor-default', className)}>
        <div className={cn('h-2.5 w-full overflow-hidden rounded-[4px]', TRACK)}>
          <div
            style={{ width: `${total > 0 ? Math.min(100, (value / total) * 100) : 0}%` }}
            className={cn('h-full rounded-[4px]', SERIES)}
          />
        </div>
      </div>
    </Tooltip>
  )
}

export interface Segment {
  label: string
  value: number
  /** A theme colour class. Only the reserved status pair is used here. */
  className: string
  icon?: ReactNode
}

/**
 * One stacked bar with a legend, for a split between two states.
 *
 * The 2px gaps are the surface showing through, which is what separates the
 * segments — no borders. Every segment is named and counted in the legend, so the
 * split is never carried by colour alone.
 */
export function Split({
  segments,
  unit,
  legend = true,
}: {
  segments: Segment[]
  unit: string
  /** Off for a repeated row, where the legend above it already names the colours. */
  legend?: boolean
}) {
  const total = segments.reduce((sum, segment) => sum + segment.value, 0)
  const shown = segments.filter(segment => segment.value > 0)
  return (
    <div className="grid gap-3">
      <div className="flex h-3 gap-0.5">
        {shown.map(segment => (
          <Tooltip
            key={segment.label}
            label={`${segment.label}: ${segment.value} ${unit} · ${Math.round((segment.value / (total || 1)) * 100)}%`}
          >
            <div
              style={{ flexGrow: segment.value }}
              className={cn('h-full cursor-default rounded-[4px]', segment.className)}
            />
          </Tooltip>
        ))}
      </div>
      <div className={cn('flex flex-wrap gap-x-4 gap-y-1', !legend && 'hidden')}>
        {segments.map(segment => (
          <span key={segment.label} className="flex items-center gap-1.5 text-2xs muted">
            <span className={cn('size-2 shrink-0 rounded-[2px]', segment.className)} />
            {segment.icon}
            <span>{segment.label}</span>
            <span className="tabular-nums text-[var(--text)]">{segment.value}</span>
          </span>
        ))}
      </div>
    </div>
  )
}

/** A number that is the whole answer. No plot, so no axis and no legend. */
export function Stat({ label, value, hint, foot }: { label: string; value: string; hint?: string; foot?: string }) {
  return (
    <div className="grid content-start gap-0.5 rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--surface-sunken)] px-3 py-2.5">
      <p className="eyebrow">{label}</p>
      <p className="text-lg font-semibold tabular-nums">{value}</p>
      {hint ? <p className="text-2xs muted">{hint}</p> : null}
      {foot ? <p className="text-2xs subtle tabular-nums">{foot}</p> : null}
    </div>
  )
}
