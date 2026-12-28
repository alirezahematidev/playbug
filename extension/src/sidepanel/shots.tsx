import type { Shot } from '@playbug/core'
import { Crop, ImagePlus, Monitor, Pencil, Scan, Trash2, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { MAX_SHOTS } from '../gathered'
import { Annotate } from './annotate'
import { Body, Foot, Spinner } from './bits'
import { button, cx } from './look'
import type { Agent } from './useAgent'
import type { Tray } from './useTray'

/**
 * A replay cannot reconstruct everything: a chart drawn to a canvas, a native control, a
 * rendering bug. An area and the whole page are photographs of the tab, and a window goes
 * through Chrome's own picker, which is the only one that can include DevTools.
 */
export function TakeShot({ agent, tray }: { agent: Agent; tray: Tray }) {
  const { connected, capturing, shoot } = agent
  const input = useRef<HTMLInputElement>(null)
  if (tray.shots.length >= MAX_SHOTS) {
    return <p className="text-xs muted">A report carries at most {MAX_SHOTS} screenshots.</p>
  }
  const modes = [
    { label: 'Area', icon: Crop, run: () => shoot('shot'), hint: 'Drag a box on the page', page: true },
    {
      label: 'Full page',
      icon: Scan,
      run: () => shoot('fullShot'),
      hint: 'All of it, from top to bottom',
      page: true,
    },
    {
      label: 'Window',
      icon: Monitor,
      run: () => void tray.screen(),
      hint: 'Any window on your screen',
      page: false,
    },
  ]
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-3 gap-1.5">
        {modes.map(({ label, icon: Icon, run, hint, page }) => (
          // Around the button: one that is off hears no pointer, and that is when it has something to say.
          <span
            key={label}
            data-tip={page && !connected ? 'Reload this page first, so Playbug can take a picture of it' : hint}
            className="grid"
          >
            <button
              type="button"
              onClick={run}
              disabled={capturing || (page && !connected)}
              className={cx(button('plain', 'sm'), 'text-xs')}
            >
              {capturing ? <Spinner className="size-3.5" /> : <Icon className="size-3.5" />}
              {label}
            </button>
          </span>
        ))}
      </div>
      <button
        type="button"
        onClick={() => input.current?.click()}
        className={cx(
          'flex items-center justify-center gap-2 rounded-control border border-dashed px-3 py-2.5 text-xs transition-colors',
          tray.dragging ? 'border-accent bg-accent-wash text-accent' : 'border-line-strong text-muted hover:bg-hover',
        )}
      >
        <ImagePlus className="size-4 shrink-0" />
        {tray.dragging ? 'Drop it anywhere in the panel' : 'Paste or drop a screenshot, or pick a file'}
        <input
          ref={input}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={event => {
            tray.take(event.target.files?.[0] ?? null)
            // Or picking the same file twice in a row fires no change event.
            event.target.value = ''
          }}
        />
      </button>
    </div>
  )
}

export function Shots({ tray, onMarkUp }: { tray: Tray; onMarkUp: (shot: Shot) => void }) {
  if (!tray.shots.length) return null
  return (
    <ul className="grid grid-cols-2 gap-2">
      {tray.shots.map((shot, at) => (
        <li key={shot.id} className="relative overflow-hidden rounded-control border border-line bg-sunken">
          <button
            type="button"
            onClick={() => onMarkUp(shot)}
            className="group block w-full"
            aria-label={`Mark up screenshot ${at + 1}`}
          >
            <img src={shot.image} alt={`Screenshot ${at + 1}`} className="block h-22 w-full object-cover object-top" />
            <span className="flex items-center gap-1.5 border-t border-line px-2 py-1.5 text-xs text-muted transition-colors group-hover:text-fg">
              <Pencil className="size-3" /> Mark up
            </span>
          </button>
          <button
            type="button"
            onClick={() => tray.remove(shot.id)}
            className={cx(button('plain', 'iconSm'), 'absolute end-1.5 top-1.5')}
            aria-label={`Remove screenshot ${at + 1}`}
          >
            <X className="size-3.5" />
          </button>
        </li>
      ))}
    </ul>
  )
}

/** Marking one up in the panel, for when there is no page to do it over. */
export const MarkUp = ({ shot, tray, onDone }: { shot: Shot; tray: Tray; onDone: () => void }) => (
  <div className="min-h-0 flex-1 overflow-y-auto">
    <Annotate
      shot={shot}
      onCancel={onDone}
      onSave={marked => {
        tray.replace(marked)
        onDone()
      }}
    />
  </div>
)

/**
 * Narrowing a captured screen to the part worth showing.
 *
 * Chrome's picker gives a whole window or screen, so the region is dragged here, on the
 * frame. The preview is a few hundred pixels wide and the frame is a monitor, so this is a
 * rough crop by construction. It is the difference between a ticket showing the console and
 * a ticket showing somebody's desktop.
 */
export function CropStep({ shot, tray }: { shot: Shot; tray: Tray }) {
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null)
  const image = useRef<HTMLImageElement>(null)

  const at = (event: React.PointerEvent) => {
    const bounds = event.currentTarget.getBoundingClientRect()
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
  }
  const keep = () => {
    if (!box || !image.current) return
    // In the frame's own pixels: the preview is a quarter-size copy, and the crop has to
    // land on the original.
    const factor = shot.w / image.current.clientWidth
    tray.keepPending({ x: box.x * factor, y: box.y * factor, w: box.w * factor, h: box.h * factor })
  }

  return (
    <>
      <Body>
        <div className="flex flex-col gap-1">
          <h1>Crop it</h1>
          <p className="muted">Drag a box over the part worth showing, or keep all of it.</p>
        </div>
        <div
          className="relative shrink-0 cursor-crosshair touch-none overflow-hidden rounded-control border border-line bg-sunken"
          onPointerDown={event => {
            // An <img> is draggable by default, and starting a native drag cancels
            // the pointer sequence: pointerdown arrives, pointermove never does, and
            // the box stays empty with the Crop button disabled for good.
            event.preventDefault()
            try {
              event.currentTarget.setPointerCapture(event.pointerId)
            } catch {
              // A pointer that has already gone throws here. Capture is what keeps a drag
              // alive outside the element; losing it is worth less than losing the drag.
            }
            const point = at(event)
            setDrag(point)
            setBox({ x: point.x, y: point.y, w: 0, h: 0 })
          }}
          onPointerMove={event => {
            if (!drag) return
            const point = at(event)
            setBox({
              x: Math.min(drag.x, point.x),
              y: Math.min(drag.y, point.y),
              w: Math.abs(point.x - drag.x),
              h: Math.abs(point.y - drag.y),
            })
          }}
          onPointerUp={() => setDrag(null)}
          onPointerCancel={() => setDrag(null)}
        >
          <img
            ref={image}
            src={shot.image}
            alt="The captured screen"
            draggable={false}
            className="block w-full select-none"
          />
          {box && box.w > 4 ? (
            <div
              className="pointer-events-none absolute border-2 border-accent bg-accent/20"
              style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
            />
          ) : null}
        </div>
      </Body>
      <Foot>
        <button
          type="button"
          onClick={tray.dropPending}
          className={button('ghost', 'iconBig')}
          aria-label="Discard this capture"
        >
          <Trash2 className="size-4" />
        </button>
        <button type="button" onClick={() => tray.keepPending()} className={cx(button('plain', 'big'), 'flex-1')}>
          Keep whole
        </button>
        <button
          type="button"
          disabled={!box || box.w < 8 || box.h < 8}
          onClick={keep}
          className={cx(button('primary', 'big'), 'flex-1')}
        >
          Crop
        </button>
      </Foot>
    </>
  )
}
