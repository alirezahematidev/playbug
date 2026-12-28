import {
  brief,
  emptyFields,
  endpointOf,
  howSaid,
  type Json,
  type Origin,
  saysNothing,
  saysValue,
  traceText,
} from '@playbug/core'
import { ArrowRight, ScanSearch, X } from 'lucide-react'
import { type PointerEvent, type RefObject, useEffect, useMemo, useRef, useState } from 'react'
import { methodTone } from '../components/exchange-look'
import { Badge, Button, cn, CopyButton } from '../components/ui'
import { useOpenSession } from './context'
import { clock, type PlayerHandle, usePlayback, usePlaybackValue } from './playback'

/**
 * "Where does this come from?", asked of the page itself.
 *
 * The recording holds the page and every answer it was given, so a price on the screen can be
 * followed back to the field it was sent in, and a field in an answer to every place it is
 * shown. That is the hour somebody spends reading code before they can start on the bug.
 */
interface Box {
  x: number
  y: number
  w: number
  h: number
  text?: string
}

/** How sure a match has to be before a place on the page is marked with it. */
const SURE = 45
const MAX_PLACES = 24
const MAX_TEXTS = 6_000

const textOf = (element: Element): string => {
  const typed = (element as HTMLInputElement).value
  const words = typeof typed === 'string' && typed ? typed : ((element as HTMLElement).innerText ?? '')
  return words.replace(/\s+/g, ' ').trim()
}

/** The words under a point: the element's own, or only the run of text there when it holds a whole page of them. */
function wordsAt(page: Document, x: number, y: number): { element: Element; text: string } | null {
  const element = page.elementFromPoint(x, y)
  if (!element) return null
  const text = textOf(element)
  if (text.length <= 160) return { element, text }
  const node = page.caretRangeFromPoint?.(x, y)?.startContainer
  const own = node?.nodeType === Node.TEXT_NODE ? (node.textContent ?? '').replace(/\s+/g, ' ').trim() : ''
  return { element: node?.parentElement ?? element, text: own.slice(0, 300) }
}

/** Every place on the page that says this value, best first. */
function placesOf(page: Document, value: Json): { element: Element; text: string; score: number }[] {
  const found: { element: Element; text: string; score: number }[] = []
  const look = (element: Element | null, raw: string) => {
    const text = raw.replace(/\s+/g, ' ').trim()
    if (!element || !text || text.length > 400) return
    const score = saysValue(text, value)
    if (score >= SURE && element.getClientRects().length) found.push({ element, text, score })
  }
  const walker = page.createTreeWalker(page.body, NodeFilter.SHOW_TEXT)
  for (let i = 0; i < MAX_TEXTS && walker.nextNode(); i++) {
    look(walker.currentNode.parentElement, walker.currentNode.textContent ?? '')
  }
  for (const field of page.querySelectorAll('input, textarea')) look(field, (field as HTMLInputElement).value)
  const best = Math.max(0, ...found.map(place => place.score))
  return found
    .filter(place => place.score >= best - 25)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_PLACES)
}

/** Over the video while somebody points at things in it, or while a value is being looked for. */
export function AskOverlay({ player }: { player: RefObject<PlayerHandle | null> }) {
  const { ask, setAsk } = useOpenSession()
  const playback = usePlayback()
  const layer = useRef<HTMLDivElement>(null)
  const [hovered, setHovered] = useState<Box | null>(null)
  const [places, setPlaces] = useState<Box[]>([])
  const { asking, finding } = ask
  // The page under the marks changes as it plays.
  const tick = usePlaybackValue(state => (finding ? Math.floor(state.now / 400) : 0))

  /** The recorded page, and how much smaller than itself it is drawn. */
  const page = () => {
    const frame = player.current?.getReplayer().iframe
    const document = frame?.contentDocument
    if (!frame || !document || !layer.current) return null
    const drawn = frame.getBoundingClientRect()
    const own = layer.current.getBoundingClientRect()
    return {
      frame,
      document,
      scale: drawn.width / Math.max(1, frame.clientWidth),
      left: drawn.left - own.left,
      top: drawn.top - own.top,
      drawn,
    }
  }
  const boxOf = (element: Element, at: NonNullable<ReturnType<typeof page>>): Box => {
    const box = element.getBoundingClientRect()
    return {
      x: at.left + box.x * at.scale,
      y: at.top + box.y * at.scale,
      w: box.width * at.scale,
      h: box.height * at.scale,
    }
  }
  const under = (event: PointerEvent) => {
    const at = page()
    if (!at) return null
    const words = wordsAt(
      at.document,
      (event.clientX - at.drawn.left) / at.scale,
      (event.clientY - at.drawn.top) / at.scale,
    )
    return words && { ...words, box: boxOf(words.element, at) }
  }

  useEffect(() => {
    if (!finding) return setPlaces([])
    // After rrweb has drawn the moment that was just asked for.
    const timer = setTimeout(() => {
      const at = page()
      if (!at) return
      const found = placesOf(at.document, finding.value)
      const first = found[0]?.element.getBoundingClientRect()
      const height = at.frame.clientHeight
      if (first && !found.some(({ element }) => inView(element, height))) {
        at.frame.contentWindow?.scrollBy(0, first.top - height / 2)
      }
      setPlaces(found.map(({ element, text }) => ({ ...boxOf(element, at), text })))
    }, 60)
    return () => clearTimeout(timer)
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `page` reads the player as it is when this runs, and is made again on every render.
  }, [finding, tick])

  if (!asking && !finding) return null
  return (
    <div
      ref={layer}
      data-ask={asking ? 'on' : undefined}
      className={cn('absolute inset-0 z-10 overflow-hidden', asking ? 'cursor-crosshair' : 'pointer-events-none')}
      onPointerMove={asking ? event => setHovered(under(event)?.box ?? null) : undefined}
      onPointerLeave={() => setHovered(null)}
      onClick={
        asking
          ? event => {
              const words = under(event as unknown as PointerEvent)
              if (words?.text) setAsk({ picked: { text: words.text, at: playback?.get().now ?? 0 }, finding: null })
            }
          : undefined
      }
      onKeyDown={undefined}
      role="presentation"
    >
      {hovered ? (
        <span
          className="pointer-events-none absolute rounded-[3px] bg-accent/20 outline-2 outline-accent"
          style={{ left: hovered.x, top: hovered.y, width: hovered.w, height: hovered.h }}
        />
      ) : null}
      {places.map((place, index) => (
        <span
          // oxlint-disable-next-line react/no-array-index-key -- they are drawn again whole, and have no name of their own.
          key={index}
          className="pointer-events-none absolute rounded-[3px] bg-mark/25 outline-2 outline-mark"
          style={{ left: place.x - 2, top: place.y - 2, width: place.w + 4, height: place.h + 4 }}
        />
      ))}
      {finding ? (
        <div className="pointer-events-auto absolute inset-x-2 bottom-2 mx-auto flex w-fit max-w-[calc(100%-1rem)] items-center gap-2 rounded-[var(--radius-control)] border border-line bg-raised py-1 pr-1 pl-3 text-xs shadow-[var(--shadow-pop)]">
          <span className="min-w-0 truncate" aria-live="polite">
            {places.length
              ? `${places.length === 1 ? 'One place says' : `${places.length} places say`} ${brief(finding.value, 30)}`
              : `Nothing says ${brief(finding.value, 30)} at this moment. Play on, or move the timeline.`}
          </span>
          <Button
            size="icon"
            variant="ghost"
            className="size-6"
            aria-label="Clear"
            onClick={() => setAsk({ finding: null })}
          >
            <X className="size-3.5" />
          </Button>
        </div>
      ) : null}
    </div>
  )
}

const inView = (element: Element, height: number): boolean => {
  const { top, bottom } = element.getBoundingClientRect()
  return bottom > 0 && top < height
}

/** The switch for it, on the video. */
export function AskButton({ disabled }: { disabled: boolean }) {
  const { ask, setAsk } = useOpenSession()
  return (
    <Button
      size="xs"
      variant="ghost"
      disabled={disabled}
      aria-pressed={ask.asking}
      data-tip="Click anything on the page to see the API field it came from (I)"
      className={cn('font-sans', ask.asking && 'bg-accent-wash text-accent')}
      onClick={() => setAsk({ asking: !ask.asking })}
    >
      <ScanSearch className="size-3" />
      Inspect
    </Button>
  )
}

/** Where the words somebody clicked on came from. */
export function Answer({ className }: { className?: string }) {
  const { capsule, ask, setAsk, open } = useOpenSession()
  const playback = usePlayback()
  const { picked } = ask
  const { origins, later, empty } = useMemo(() => {
    if (!picked) return { origins: [], later: false, empty: [] }
    const before = traceText(picked.text, capsule.exchanges, picked.at)
    // Already on the page when recording began, so the answer that is known is one that came after.
    const found = before.length ? before : traceText(picked.text, capsule.exchanges)
    return {
      origins: found,
      later: !before.length,
      empty: !found.length && saysNothing(picked.text) ? emptyFields(capsule.exchanges, picked.at) : [],
    }
  }, [picked, capsule.exchanges])
  if (!picked) return null
  const nothing = saysNothing(picked.text)

  return (
    <section
      aria-label="Where it came from"
      className={cn('min-h-0 overflow-y-auto rounded-[var(--radius-card)] border border-line bg-surface', className)}
    >
      <header className="sticky top-0 z-10 flex items-start gap-2 border-b border-line bg-surface px-3 py-2">
        <div className="grid min-w-0 flex-1 gap-0.5">
          <p dir="auto" className="line-clamp-2 text-sm font-medium break-words">
            “{picked.text}”
          </p>
          <button
            type="button"
            className="w-fit text-2xs muted hover:text-fg"
            onClick={() => playback?.seek(picked.at, false)}
          >
            on the page at {clock(picked.at)}
          </button>
        </div>
        <Button
          size="icon"
          variant="ghost"
          className="size-6"
          aria-label="Close"
          onClick={() => setAsk({ picked: null })}
        >
          <X className="size-3.5" />
        </Button>
      </header>
      {origins.length && later ? (
        <p className="px-3 pt-2.5 text-xs leading-relaxed muted">
          No answer before this moment holds it. One that came later does:
        </p>
      ) : null}
      {origins.length ? (
        <OriginList
          origins={origins}
          onOpen={origin => open('network', { req: origin.exchangeId, path: origin.path })}
        />
      ) : (
        <div className="grid grid-shrink gap-1 px-3 py-2.5 text-xs leading-relaxed">
          {nothing ? (
            <>
              <p>
                No answer holds these words, so the page’s own code printed a value it did not have.
                {empty.length
                  ? ' These fields were empty at the time:'
                  : ' No field was null at the time, so look for one the code reads by the wrong name.'}
              </p>
              {empty.length ? (
                <OriginList
                  className="-mx-3"
                  origins={empty}
                  onOpen={origin => open('network', { req: origin.exchangeId, path: origin.path })}
                />
              ) : null}
            </>
          ) : (
            <p className="muted">
              No answer in this session holds it. It is written in the app itself, or worked out from several values.
            </p>
          )}
        </div>
      )}
    </section>
  )
}

function OriginList({
  origins,
  onOpen,
  className,
}: {
  origins: Origin[]
  onOpen: (origin: Origin) => void
  className?: string
}) {
  const { capsule } = useOpenSession()
  return (
    <ul className={cn('grid grid-shrink py-1', className)}>
      {origins.map((origin, index) => {
        const exchange = capsule.exchanges.find(call => call.id === origin.exchangeId)
        if (!exchange) return null
        const [method, ...path] = endpointOf(exchange).split(' ')
        return (
          <li key={`${origin.exchangeId} ${origin.path}`} className="group relative">
            <button
              type="button"
              onClick={() => onOpen(origin)}
              className="grid w-full grid-shrink gap-0.5 px-3 py-1.5 text-left transition-colors hover:bg-hover"
            >
              <span className="flex min-w-0 items-center gap-2 no-hover:pr-16">
                <span className="min-w-0 truncate font-mono text-xs text-accent">
                  {origin.path || 'the whole answer'}
                </span>
                {index === 0 && origin.score >= 70 ? <Badge tone="accent">Best match</Badge> : null}
                <ArrowRight className="ml-auto size-3 shrink-0 subtle transition-transform group-hover:translate-x-0.5 no-hover:hidden" />
              </span>
              <span className="flex min-w-0 items-center gap-1.5 text-2xs muted">
                <span className={cn('font-mono', methodTone(method ?? ''))}>{method}</span>
                <span className="min-w-0 truncate font-mono">{path.join(' ')}</span>
                <span className="shrink-0">· {origin.value === null ? 'null' : howSaid(origin)}</span>
              </span>
            </button>
            <span className="absolute top-1 right-7 hidden rounded-md bg-raised group-focus-within:block group-hover:block no-hover:block">
              <CopyButton size="xs" label="Path" value={origin.path} />
            </span>
          </li>
        )
      })}
    </ul>
  )
}
