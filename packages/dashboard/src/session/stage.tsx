import type { CapsuleDetail } from '@playbug/core'
import { Loader2, MonitorPlay } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Empty } from '../components/ui'
import { messageOf } from '../lib/api'
import { cn } from '../lib/cn'
import { readable } from '../lib/network-query'
import { AskButton, AskOverlay } from './ask-screen'
import { type PlayerHandle, usePlayback, usePlaybackValue } from './playback'

/**
 * The recording, played back. rrweb rebuilds the page from its DOM, so this is the page and
 * not a film of it: it stays sharp at any size, and what QA pointed at can be marked.
 */
export function Stage({ capsule, className }: { capsule: CapsuleDetail; className?: string }) {
  const { domEvents } = capsule
  // Primitives, so the player is rebuilt for another recording and not for another render.
  const { w, h } = capsule.environment.viewport
  const playback = usePlayback()
  const box = useRef<HTMLDivElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  const player = useRef<PlayerHandle | null>(null)
  const [error, setError] = useState<string | null>(null)
  const ready = usePlaybackValue(state => state.ready)

  useEffect(() => {
    if (domEvents.length < 2 || !frame.current || !playback) return
    const container = frame.current
    let disposed = false
    let instance: PlayerHandle | null = null
    void (async () => {
      try {
        const [{ default: Player }] = await Promise.all([import('rrweb-player'), import('rrweb-player/dist/style.css')])
        if (disposed) return
        const { width, height } = fit(box.current, w, h)
        instance = new Player({
          target: container,
          props: {
            events: domEvents as never,
            width,
            height,
            autoPlay: false,
            speed: 1,
            skipInactive: true,
            showController: false,
            mouseTail: { strokeStyle: 'rgba(107, 77, 255, 0.65)' },
          },
        }) as unknown as PlayerHandle
        player.current = instance
        playback.attach(instance)
      } catch (failure) {
        console.warn('[playbug] the recording could not be played:', failure)
        if (!disposed) setError(messageOf(failure))
      }
    })()
    return () => {
      disposed = true
      playback.detach()
      instance?.$destroy()
      player.current = null
      container.replaceChildren()
    }
  }, [domEvents, playback, w, h])

  // The column is dragged wider and the window resized, and the page follows.
  useEffect(() => {
    if (!ready || !box.current) return
    const observer = new ResizeObserver(() => {
      player.current?.$set(fit(box.current, w, h))
      // Svelte writes the new size on its next tick, and the scale is worked out from it.
      requestAnimationFrame(() => player.current?.triggerResize())
    })
    observer.observe(box.current)
    return () => observer.disconnect()
  }, [ready, w, h])

  usePointedAt(capsule, player, ready)

  return (
    <div
      className={cn('flex min-h-0 flex-col overflow-hidden rounded-[var(--radius-card)] border border-line', className)}
    >
      <Address capsule={capsule} ready={ready && domEvents.length > 1} />
      <div
        ref={box}
        className="relative grid min-h-0 w-full place-items-center overflow-hidden bg-sunken"
        // The page's own shape, so there are no bars around it. Taller than the room there is, it is made smaller.
        style={{ aspectRatio: domEvents.length < 2 ? undefined : `${w} / ${Math.max(1, h)}` }}
      >
        {domEvents.length < 2 ? (
          <Empty
            icon={<MonitorPlay className="size-5" />}
            title="No video of this one"
            body="The page was not being recorded, or it was too short to play. The requests, the console and the screenshots are still here."
          />
        ) : error ? (
          <Empty
            icon={<MonitorPlay className="size-5" />}
            title="The recording could not be played"
            body={`${error}. Everything else in this session is still here.`}
          />
        ) : ready ? null : (
          <Loader2 className="absolute size-5 animate-spin subtle" aria-label="Loading the recording" />
        )}
        <div
          ref={frame}
          className={cn(
            '[&_.replayer-wrapper]:!m-0 [&_.rr-player]:!float-none [&_.rr-player]:!bg-transparent [&_.rr-player]:!shadow-none',
            '[&_iframe]:bg-white',
            !ready && 'invisible',
          )}
        />
        {ready ? <AskOverlay player={player} /> : null}
      </div>
    </div>
  )
}

/** As large as the page fits, whole. */
function fit(box: HTMLElement | null, w: number, h: number): { width: number; height: number } {
  const width = box?.clientWidth || 480
  const height = box?.clientHeight || 320
  const scale = Math.min(width / Math.max(1, w), height / Math.max(1, h))
  return { width: Math.floor(w * scale), height: Math.floor(h * scale) }
}

/** Which page the video is on, right now. */
function Address({ capsule, ready }: { capsule: CapsuleDetail; ready: boolean }) {
  const pages = useMemo(
    () => capsule.actions.filter(action => action.kind === 'route').sort((a, b) => a.t - b.t),
    [capsule.actions],
  )
  const index = usePlaybackValue(state => pages.filter(page => page.t <= state.now + 1).length - 1)
  const page = pages[index]?.target ?? pages[0]?.target ?? capsule.environment.url
  return (
    <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line bg-surface pr-1.5 pl-3 font-mono text-2xs muted">
      <span className="min-w-0 flex-1 truncate" data-cut={readable(page)}>
        {readable(page).replace(/^https?:\/\//, '')}
      </span>
      <span className="hidden shrink-0 subtle sm:inline">
        {capsule.environment.viewport.w}×{capsule.environment.viewport.h}
      </span>
      {capsule.domEvents.length > 1 ? <AskButton disabled={!ready} /> : null}
    </div>
  )
}

/** How long before and after somebody pointed at an element it stays marked. */
const AROUND_MS = 4000

/** One list, or a session with no marks would be a new one on every render. */
const NOTHING_POINTED: never[] = []

/** Outlines, in the video, what QA pointed at. */
function usePointedAt(capsule: CapsuleDetail, player: React.RefObject<PlayerHandle | null>, ready: boolean) {
  const pointed = capsule.pointed ?? NOTHING_POINTED
  const index = usePlaybackValue(state => pointed.findIndex(point => Math.abs(point.t - state.now) < AROUND_MS))
  // While playing the page is rebuilt under the outline, so it is put back as time passes.
  const second = usePlaybackValue(state => (index === -1 ? 0 : Math.floor(state.now / 500)))
  useEffect(() => {
    const point = pointed[index]
    const handle = player.current
    if (!ready || !handle || !point) return
    const byId = point.nodeId === undefined ? null : handle.getMirror().getNode(point.nodeId)
    let node = byId as HTMLElement | null
    if (!node) {
      try {
        node = handle.getReplayer().iframe.contentDocument?.querySelector<HTMLElement>(point.selector) ?? null
      } catch {
        // A selector this browser cannot read marks nothing, and the clue still names it.
        return
      }
    }
    if (!node?.style) return
    const before = [node.style.outline, node.style.outlineOffset]
    // The page's own colours decide nothing here: this has to be seen on any of them.
    node.style.outline = '3px solid #f0b90b'
    node.style.outlineOffset = '3px'
    return () => {
      ;[node.style.outline, node.style.outlineOffset] = before as [string, string]
    }
  }, [index, second, ready, player, pointed])
}
