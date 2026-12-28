import type { Shot } from '@playbug/core'
import { ArrowUpRight, EyeOff, Pen, Square, Undo2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { button, cx } from './look'

/**
 * Marking up a screenshot before it goes in the ticket.
 *
 * A picture of a broken screen and a sentence pointing at it are two different
 * reports: "the total is wrong" next to a circled total is unambiguous, and the
 * developer does not have to find the thing being described. That is the whole
 * job — box it, point at it — and deliberately not more. The words belong in the
 * report, where they are searchable and translatable; burnt into a screenshot
 * they are neither. Nobody files a bug in a paint program.
 *
 * Everything is kept as marks in image coordinates and drawn at export time, so
 * the saved picture is the original at full resolution with the marks on top,
 * not a re-encoded copy of a scaled-down preview.
 */
type Tool = 'pen' | 'rect' | 'arrow' | 'hide'

interface Point {
  x: number
  y: number
}

type Mark = { id: string } & (
  | { tool: 'pen'; colour: string; points: Point[] }
  | { tool: 'rect' | 'arrow' | 'hide'; colour: string; from: Point; to: Point }
)

/** Red first: it is what people reach for. */
const COLOURS = [
  { value: '#e2523b', name: 'Red' },
  { value: '#1f9d55', name: 'Green' },
  { value: '#2b6cb0', name: 'Blue' },
  { value: '#1a1a1a', name: 'Black' },
]

const TOOLS: { id: Tool; icon: typeof Pen; label: string }[] = [
  { id: 'rect', icon: Square, label: 'Box' },
  { id: 'arrow', icon: ArrowUpRight, label: 'Arrow' },
  { id: 'pen', icon: Pen, label: 'Draw' },
  // Filled in, in the picture that is saved. What was under it is not in the file any more.
  { id: 'hide', icon: EyeOff, label: 'Hide' },
]

const COVER = '#1a1a1a'

export function Annotate({
  shot,
  onSave,
  onCancel,
}: {
  shot: Shot
  onSave: (shot: Shot) => void
  onCancel: () => void
}) {
  const [tool, setTool] = useState<Tool>('rect')
  const [colour, setColour] = useState('#e2523b')
  const [marks, setMarks] = useState<Mark[]>([])
  const [drawing, setDrawing] = useState<Mark | null>(null)
  const [saving, setSaving] = useState(false)
  const frame = useRef<HTMLDivElement>(null)

  /** Preview pixels to image pixels: the preview is the panel's width, the image is not. */
  const scale = () => (frame.current ? shot.w / frame.current.clientWidth : 1)

  const at = (event: React.PointerEvent): Point => {
    const bounds = event.currentTarget.getBoundingClientRect()
    const factor = scale()
    return { x: (event.clientX - bounds.left) * factor, y: (event.clientY - bounds.top) * factor }
  }

  const start = (event: React.PointerEvent) => {
    event.preventDefault()
    const point = at(event)
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      // A pointer that has already gone — or one that was never real, as in
      // a test — throws here. Capture is what keeps a drag alive outside the
      // element; losing it is worth less than losing the drag entirely.
    }
    const id = crypto.randomUUID()
    setDrawing(tool === 'pen' ? { id, tool, colour, points: [point] } : { id, tool, colour, from: point, to: point })
  }

  const move = (event: React.PointerEvent) => {
    if (!drawing) return
    const point = at(event)
    setDrawing(current =>
      !current
        ? current
        : current.tool === 'pen'
          ? { ...current, points: [...current.points, point] }
          : { ...current, to: point },
    )
  }

  const end = () => {
    if (drawing) setMarks(current => [...current, drawing])
    setDrawing(null)
  }

  const save = async () => {
    setSaving(true)
    onSave(await flatten(shot, marks))
  }

  const shown = drawing ? [...marks, drawing] : marks

  return (
    <section className="flex flex-col gap-3 p-3.5">
      <div className="flex items-center gap-2">
        <h1 className="flex-1">Mark it up</h1>
        <button
          type="button"
          onClick={() => setMarks(current => current.slice(0, -1))}
          disabled={!marks.length}
          aria-label="Undo the last mark"
          className={button('ghost', 'icon')}
        >
          <Undo2 className="size-4" />
        </button>
      </div>

      <div className="grid grid-cols-4 gap-1" role="group" aria-label="Tool">
        {TOOLS.map(entry => (
          <button
            key={entry.id}
            type="button"
            onClick={() => setTool(entry.id)}
            aria-pressed={tool === entry.id}
            className={cx(
              'flex h-8 items-center justify-center gap-1.5 rounded-control border text-xs font-medium transition-colors',
              tool === entry.id
                ? 'border-accent bg-accent-wash text-accent'
                : 'border-line bg-surface text-muted hover:bg-hover',
            )}
          >
            <entry.icon className="size-3.5" />
            {entry.label}
          </button>
        ))}
      </div>

      <div className="flex gap-1.5" role="group" aria-label="Colour">
        {COLOURS.map(({ value, name }) => (
          <button
            key={value}
            type="button"
            onClick={() => setColour(value)}
            disabled={tool === 'hide'}
            aria-label={name}
            aria-pressed={colour === value}
            style={{ background: value }}
            className={cx(
              'size-6 rounded-full border-2 transition-transform disabled:opacity-40',
              colour === value ? 'scale-110 border-fg' : 'border-line-strong hover:scale-105',
            )}
          />
        ))}
      </div>

      <div
        ref={frame}
        className="relative cursor-crosshair touch-none overflow-hidden rounded-control border border-line bg-sunken"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
      >
        <img src={shot.image} alt="The screenshot being marked up" draggable={false} className="block w-full" />
        {/* An SVG overlay rather than a second canvas: it scales with the preview
            for free, and the export redraws from the same marks anyway. */}
        <svg
          viewBox={`0 0 ${shot.w} ${shot.h}`}
          className="pointer-events-none absolute inset-0 size-full"
          aria-hidden="true"
        >
          <title>Marks</title>
          {shown.map(mark => (
            <Drawn key={mark.id} mark={mark} width={shot.w} />
          ))}
        </svg>
      </div>

      <p className="text-xs muted">
        {tool === 'hide' ? 'Drag over what nobody else should see. It is painted over for good.' : 'Drag to draw.'}
      </p>

      {/* In reach whatever the picture's height: a full-page one is several screens tall. */}
      <div className="sticky bottom-0 -mx-3.5 -mb-3.5 flex items-center gap-2 border-t border-line bg-raised px-3.5 py-3">
        <button type="button" onClick={onCancel} className={button('ghost')}>
          Cancel
        </button>
        <button
          type="button"
          disabled={saving}
          onClick={() => void save()}
          className={cx(button('primary', 'big'), 'flex-1')}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </section>
  )
}

/** One mark, in image coordinates. The stroke scales with the image so it reads at any size. */
function Drawn({ mark, width }: { mark: Mark; width: number }) {
  const stroke = Math.max(2, width / 250)

  if (mark.tool === 'pen') {
    return (
      <polyline
        points={mark.points.map(point => `${point.x},${point.y}`).join(' ')}
        fill="none"
        stroke={mark.colour}
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    )
  }

  if (mark.tool === 'rect' || mark.tool === 'hide') {
    return (
      <rect
        x={Math.min(mark.from.x, mark.to.x)}
        y={Math.min(mark.from.y, mark.to.y)}
        width={Math.abs(mark.to.x - mark.from.x)}
        height={Math.abs(mark.to.y - mark.from.y)}
        fill={mark.tool === 'hide' ? COVER : 'none'}
        stroke={mark.tool === 'hide' ? COVER : mark.colour}
        strokeWidth={stroke}
      />
    )
  }

  // The arrow head, sized off the stroke so it stays in proportion.
  const angle = Math.atan2(mark.to.y - mark.from.y, mark.to.x - mark.from.x)
  const head = stroke * 5
  const wing = (turn: number) => ({
    x: mark.to.x - head * Math.cos(angle - turn),
    y: mark.to.y - head * Math.sin(angle - turn),
  })
  const left = wing(Math.PI / 7)
  const right = wing(-Math.PI / 7)
  return (
    <g stroke={mark.colour} strokeWidth={stroke} strokeLinecap="round" fill="none">
      <line x1={mark.from.x} y1={mark.from.y} x2={mark.to.x} y2={mark.to.y} />
      <polyline points={`${left.x},${left.y} ${mark.to.x},${mark.to.y} ${right.x},${right.y}`} />
    </g>
  )
}

/**
 * The picture with the marks burnt into it.
 *
 * Drawn at the image's own resolution, not the preview's: a screenshot annotated
 * on a 360px panel still has to be legible when the developer opens it.
 */
async function flatten(shot: Shot, marks: Mark[]): Promise<Shot> {
  if (!marks.length) return shot

  const image = new Image()
  image.src = shot.image
  await image.decode()

  const canvas = document.createElement('canvas')
  canvas.width = shot.w
  canvas.height = shot.h
  const context = canvas.getContext('2d')
  if (!context) return shot
  context.drawImage(image, 0, 0, shot.w, shot.h)

  const stroke = Math.max(2, shot.w / 250)
  context.lineCap = 'round'
  context.lineJoin = 'round'
  context.lineWidth = stroke

  for (const mark of marks) {
    context.strokeStyle = mark.colour
    context.fillStyle = mark.colour

    if (mark.tool === 'pen') {
      context.beginPath()
      for (const [index, point] of mark.points.entries()) {
        if (index) context.lineTo(point.x, point.y)
        else context.moveTo(point.x, point.y)
      }
      context.stroke()
      continue
    }
    if (mark.tool === 'rect' || mark.tool === 'hide') {
      const box = [
        Math.min(mark.from.x, mark.to.x),
        Math.min(mark.from.y, mark.to.y),
        Math.abs(mark.to.x - mark.from.x),
        Math.abs(mark.to.y - mark.from.y),
      ] as const
      if (mark.tool === 'rect') context.strokeRect(...box)
      else {
        context.fillStyle = COVER
        context.fillRect(...box)
      }
      continue
    }

    const angle = Math.atan2(mark.to.y - mark.from.y, mark.to.x - mark.from.x)
    const head = stroke * 5
    context.beginPath()
    context.moveTo(mark.from.x, mark.from.y)
    context.lineTo(mark.to.x, mark.to.y)
    context.moveTo(mark.to.x - head * Math.cos(angle - Math.PI / 7), mark.to.y - head * Math.sin(angle - Math.PI / 7))
    context.lineTo(mark.to.x, mark.to.y)
    context.lineTo(mark.to.x - head * Math.cos(angle + Math.PI / 7), mark.to.y - head * Math.sin(angle + Math.PI / 7))
    context.stroke()
  }

  let marked = canvas.toDataURL('image/webp', 0.9)
  // The same budget every other shot lives under: eight of them share one capsule.
  if (marked.length > 400_000) marked = canvas.toDataURL('image/webp', 0.6)
  return { ...shot, image: marked }
}
