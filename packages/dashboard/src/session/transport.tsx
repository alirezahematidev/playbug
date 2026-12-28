import { Flag, Gauge, Pause, Play, Rewind, SkipForward } from 'lucide-react'
import { type KeyboardEvent, type PointerEvent, useMemo, useRef } from 'react'
import { Button, Select, Tooltip } from '../components/ui'
import { cn } from '../lib/cn'
import type { Moment } from './moments'
import { clock, usePlayback, usePlaybackValue } from './playback'

const SPEEDS = [0.5, 1, 2, 4, 8]

const looks: Record<Moment['kind'], string> = {
  error: 'top-0 h-3 bg-danger',
  failed: 'top-0 h-3 bg-warning',
  route: 'top-0 h-3 bg-info',
  action: 'bottom-0 h-2 bg-subtle',
  mark: '',
}

/** The session as a line: play it, drag along it, or press the moment something broke. */
export function Transport({ moments, start }: { moments: Moment[]; start: number | null }) {
  const playback = usePlayback()
  const ready = usePlaybackValue(state => state.ready)
  const playing = usePlaybackValue(state => state.playing)
  const speed = usePlaybackValue(state => state.speed)
  const skipIdle = usePlaybackValue(state => state.skipIdle)
  if (!playback) return null
  return (
    <section
      aria-label="Timeline"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-surface px-4 py-2.5 sm:flex-nowrap sm:px-5"
    >
      <Tooltip label={playing ? 'Pause (space)' : 'Play (space)'}>
        <Button
          size="icon"
          variant="primary"
          className="size-9 rounded-full"
          disabled={!ready}
          onClick={() => playback.toggle()}
          aria-label={playing ? 'Pause' : 'Play'}
        >
          {playing ? (
            <Pause className="size-4 fill-current" />
          ) : (
            <Play className="size-4 translate-x-px fill-current" />
          )}
        </Button>
      </Tooltip>
      <Time />
      <Line moments={moments} />
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {start === null ? null : (
          <Button size="sm" onClick={() => playback.seek(start, ready)}>
            <Rewind className="size-3.5" />3 s before it broke
          </Button>
        )}
        <Tooltip label={skipIdle ? 'Pauses are skipped' : 'Pauses are played'}>
          <Button
            size="icon"
            variant="ghost"
            className={cn('hidden size-7 sm:inline-flex', skipIdle && 'text-accent')}
            disabled={!ready}
            aria-pressed={skipIdle}
            aria-label="Skip pauses"
            onClick={() => playback.toggleSkipIdle()}
          >
            <SkipForward className="size-3.5" />
          </Button>
        </Tooltip>
        <Select
          size="sm"
          value={String(speed)}
          onChange={next => playback.setSpeed(Number(next))}
          options={SPEEDS.map(value => ({ value: String(value), label: `${value}×` }))}
          triggerLabel={
            <span className="flex items-center gap-1.5">
              <Gauge className="size-3.5" />
              {speed}×
            </span>
          }
          aria-label="Playback speed"
          className="hidden w-[4.75rem] sm:inline-flex"
        />
      </div>
    </section>
  )
}

function Time() {
  const now = usePlaybackValue(state => clock(state.now))
  const end = usePlaybackValue(state => clock(state.end))
  return (
    <span className="shrink-0 font-mono text-xs tabular-nums">
      {now} <span className="subtle">/ {end}</span>
    </span>
  )
}

function Line({ moments }: { moments: Moment[] }) {
  const playback = usePlayback()
  const line = useRef<HTMLDivElement>(null)
  const preroll = usePlaybackValue(state => state.preroll)
  const end = usePlaybackValue(state => state.end)
  const span = preroll + end
  const place = (t: number) => `${Math.max(0, Math.min(100, ((t + preroll) / span) * 100))}%`
  const at = usePlaybackValue(state => Math.round(state.now / 50) * 50)

  const drag = (event: PointerEvent) => {
    const box = line.current?.getBoundingClientRect()
    if (!box) return
    playback?.seek(((event.clientX - box.left) / box.width) * span - preroll)
  }
  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.shiftKey ? 1000 : 5000
    const to = { ArrowLeft: at - step, ArrowRight: at + step, Home: -preroll, End: end }[event.key]
    if (to === undefined) return
    event.preventDefault()
    event.stopPropagation()
    playback?.seek(to)
  }

  // Two hundred clicks are a grey bar. One tick a pixel or so says as much and draws once.
  const drawn = useMemo(() => {
    const seen = new Set<string>()
    return moments.filter(moment => {
      const key = `${moment.kind} ${Math.round((moment.t / Math.max(1, end)) * 400)}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }, [moments, end])

  return (
    <div className="order-last h-9 w-full min-w-0 sm:order-none sm:w-auto sm:flex-1">
      <div
        ref={line}
        role="slider"
        tabIndex={0}
        aria-label="Moment in the session"
        aria-valuemin={-preroll}
        aria-valuemax={end}
        aria-valuenow={at}
        aria-valuetext={clock(at)}
        onKeyDown={onKeyDown}
        onPointerDown={event => {
          event.currentTarget.setPointerCapture(event.pointerId)
          drag(event)
        }}
        onPointerMove={event => event.buttons & 1 && drag(event)}
        className="relative h-full cursor-pointer touch-none"
      >
        <div className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-hover" />
        {preroll > 1000 ? (
          // Before Record was pressed. Without it a session seems to begin with nothing happening.
          <div
            className="absolute left-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-line-strong"
            style={{ width: place(0) }}
            data-tip={`${clock(preroll)} from before Record was pressed`}
          />
        ) : null}
        <div
          className="pointer-events-none absolute left-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-gradient-to-r from-accent to-glow"
          style={{ width: place(at) }}
        />
        {drawn.map((moment, index) => (
          <Tooltip
            // oxlint-disable-next-line react/no-array-index-key -- a finished recording never reorders.
            key={index}
            label={`${clock(moment.t)} · ${moment.label}`}
          >
            <button
              type="button"
              tabIndex={-1}
              // Wider than the tick, or nobody could hit it.
              className="group absolute inset-y-1 w-2.5 -translate-x-1/2"
              style={{ left: place(moment.t) }}
              aria-label={`Go to ${moment.label}`}
              onPointerDown={event => event.stopPropagation()}
              onClick={() => playback?.seek(moment.t, false)}
            >
              {moment.kind === 'mark' ? (
                <Flag className="absolute -top-0.5 left-1 size-3 fill-mark text-mark" />
              ) : (
                <span
                  className={cn(
                    'absolute left-1/2 w-0.5 -translate-x-1/2 rounded-full transition-transform group-hover:scale-125',
                    looks[moment.kind],
                  )}
                />
              )}
            </button>
          </Tooltip>
        ))}
        <div
          className="pointer-events-none absolute inset-y-0.5 w-0.5 -translate-x-1/2 rounded-full bg-fg"
          style={{ left: place(at) }}
        />
      </div>
    </div>
  )
}
