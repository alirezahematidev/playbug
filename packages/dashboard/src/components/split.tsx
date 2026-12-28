import { type KeyboardEvent, type PointerEvent, type ReactNode, useRef, useState } from 'react'
import { cn } from './ui'

const kept = (key: string, fallback: number): number => {
  try {
    const saved = Number(localStorage.getItem(key))
    return saved >= 15 && saved <= 85 ? saved : fallback
  } catch {
    // Storage can be refused, and then the layout starts over each time.
    return fallback
  }
}

/** Two columns with a border that can be dragged. One column below `lg`, where there is no room for two. */
export function Split({
  name,
  left,
  right,
  start = 44,
  className,
}: {
  /** What the width is remembered under. */
  name: string
  /** Null hides the column, and the other one takes the room. */
  left: ReactNode | null
  right: ReactNode
  start?: number
  className?: string
}) {
  const key = `playbug.split.${name}`
  const box = useRef<HTMLDivElement>(null)
  const [share, setShare] = useState(() => kept(key, start))
  const change = (next: number) => {
    const value = Math.round(Math.max(20, Math.min(75, next)) * 10) / 10
    setShare(value)
    try {
      localStorage.setItem(key, String(value))
    } catch (error) {
      console.warn('[playbug] this browser will not remember the layout:', error)
    }
  }
  const drag = (event: PointerEvent) => {
    const rect = box.current?.getBoundingClientRect()
    if (rect && event.buttons & 1) change(((event.clientX - rect.left) / rect.width) * 100)
  }
  const onKeyDown = (event: KeyboardEvent) => {
    const by = { ArrowLeft: -2, ArrowRight: 2 }[event.key]
    if (!by) return
    event.preventDefault()
    event.stopPropagation()
    change(share + by)
  }
  return (
    <div
      ref={box}
      className={cn('flex min-h-0 flex-1 flex-col lg:flex-row', className)}
      style={{ '--share': `${share}%` } as React.CSSProperties}
    >
      {left === null ? null : (
        <>
          <div className="flex min-h-0 min-w-0 flex-col lg:w-[var(--share)] lg:shrink-0">{left}</div>
          {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- a separator that moves is a control, and ARIA says so. */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Width of the two columns"
            aria-valuenow={Math.round(share)}
            aria-valuemin={20}
            aria-valuemax={75}
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- see above.
            tabIndex={0}
            onKeyDown={onKeyDown}
            onPointerDown={event => event.currentTarget.setPointerCapture(event.pointerId)}
            onPointerMove={drag}
            onDoubleClick={() => change(start)}
            className="group relative z-10 hidden w-px shrink-0 cursor-col-resize touch-none bg-line lg:block"
          >
            <span className="absolute inset-y-0 -left-1 w-2 transition-colors group-hover:bg-accent/40 group-focus-visible:bg-accent/40" />
          </div>
        </>
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">{right}</div>
    </div>
  )
}
