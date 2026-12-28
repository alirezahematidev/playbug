import type { Exchange } from '@playbug/core'
import { type PointerEvent, useMemo, useRef, useState } from 'react'
import { barTone } from '../components/exchange-look'
import { clock, usePlaybackValue } from '../session/playback'

export type Range = [from: number, to: number]

const LANES = 6
const fills: Record<string, string> = {
  danger: 'fill-danger',
  warning: 'fill-warning',
  info: 'fill-info',
  leaf: 'fill-leaf',
}

/**
 * Every request in the session on one small line, in lanes where they overlapped. Drag
 * across it to see only what happened then.
 */
export function Overview({
  exchanges,
  range,
  onRange,
}: {
  exchanges: Exchange[]
  range: Range | null
  onRange: (range: Range | null) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  const from = useRef(0)
  const [dragging, setDragging] = useState<Range | null>(null)
  const end = usePlaybackValue(state => state.end)
  const start = Math.min(0, ...exchanges.map(exchange => exchange.t))
  const span = Math.max(1, end - start)
  const now = usePlaybackValue(state => Math.round(((state.now - start) / span) * 1000))

  const bars = useMemo(() => {
    const free = Array.from({ length: LANES }, () => Number.NEGATIVE_INFINITY)
    const seen = new Set<string>()
    return (
      [...exchanges]
        .sort((a, b) => a.t - b.t)
        .flatMap(exchange => {
          const x = ((exchange.t - start) / span) * 1000
          const w = Math.max(2.5, (exchange.duration / span) * 1000)
          const open = free.findIndex(until => until <= x)
          const lane = open === -1 ? LANES - 1 : open
          free[lane] = x + w + 1
          const tone = barTone(exchange)
          // Two thousand requests are drawn on six hundred pixels. The ones on top of each other are one.
          const key = `${Math.round(x)} ${lane} ${tone} ${Math.round(w / 4)}`
          if (seen.has(key)) return []
          seen.add(key)
          return [{ id: exchange.id, x, w: Math.min(w, 1000 - x), lane, tone }]
        })
        // What broke is drawn last, so nothing covers it.
        .sort((a, b) => Number(a.tone === 'danger') - Number(b.tone === 'danger'))
    )
  }, [exchanges, start, span])

  const at = (event: PointerEvent): number => {
    const rect = box.current?.getBoundingClientRect()
    const part = rect ? (event.clientX - rect.left) / rect.width : 0
    return start + Math.max(0, Math.min(1, part)) * span
  }
  const shown = dragging ?? range
  const place = (t: number) => ((t - start) / span) * 100

  return (
    <div
      ref={box}
      className="relative h-9 cursor-crosshair touch-none border-b border-line bg-sunken"
      data-tip="Drag to see only the requests of one moment"
      onPointerDown={event => {
        event.currentTarget.setPointerCapture(event.pointerId)
        from.current = at(event)
      }}
      onPointerMove={event => {
        if (!(event.buttons & 1)) return
        const to = at(event)
        setDragging([Math.min(from.current, to), Math.max(from.current, to)])
      }}
      onPointerUp={() => {
        // A press without a drag lets go of what was chosen.
        onRange(dragging && dragging[1] - dragging[0] > span / 200 ? dragging : null)
        setDragging(null)
      }}
    >
      <svg
        viewBox={`0 0 1000 ${LANES}`}
        preserveAspectRatio="none"
        className="absolute inset-x-0 inset-y-1.5 h-6 w-full"
        aria-hidden
      >
        {bars.map(bar => (
          <rect key={bar.id} x={bar.x} y={bar.lane + 0.15} width={bar.w} height={0.7} className={fills[bar.tone]} />
        ))}
      </svg>
      {shown ? (
        <>
          <div
            className="pointer-events-none absolute inset-y-0 left-0 bg-canvas/70"
            style={{ width: `${place(shown[0])}%` }}
          />
          <div
            className="pointer-events-none absolute inset-y-0 right-0 bg-canvas/70"
            style={{ left: `${place(shown[1])}%` }}
          />
          <div
            className="pointer-events-none absolute inset-y-0 border-x border-accent"
            style={{ left: `${place(shown[0])}%`, width: `${place(shown[1]) - place(shown[0])}%` }}
          >
            <span className="absolute top-0 left-1 rounded-b bg-fill px-1 font-mono text-2xs whitespace-nowrap text-on-accent">
              {clock(shown[0])}–{clock(shown[1])}
            </span>
          </div>
        </>
      ) : null}
      <div className="pointer-events-none absolute inset-y-0 w-px bg-fg" style={{ left: `${now / 10}%` }} />
    </div>
  )
}
