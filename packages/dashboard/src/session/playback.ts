import type { Capsule } from '@playbug/core'
import { createContext, useContext, useSyncExternalStore } from 'react'

/** The part of rrweb-player this uses. */
export interface PlayerHandle {
  play: () => void
  pause: () => void
  goto: (offset: number, play?: boolean) => void
  setSpeed: (speed: number) => void
  toggleSkipInactive: () => void
  triggerResize: () => void
  getMetaData: () => { startTime: number; endTime: number; totalTime: number }
  getMirror: () => { getNode: (id: number) => Node | null }
  getReplayer: () => { iframe: HTMLIFrameElement }
  addEventListener: (event: string, handler: (params: { payload: unknown }) => void) => void
  $set: (props: { width?: number; height?: number }) => void
  $destroy: () => void
}

export interface PlaybackState {
  /** Milliseconds into the session, which is the clock every request and error is on. */
  now: number
  /** How much of the replay came before Record was pressed. */
  preroll: number
  /** When the session ends. */
  end: number
  ready: boolean
  playing: boolean
  speed: number
  skipIdle: boolean
}

/** The last thing that happened, for a session whose length was not kept. */
export const lengthOf = (capsule: Pick<Capsule, 'durationMs' | 'exchanges' | 'logs' | 'actions'>): number =>
  Math.max(
    1,
    capsule.durationMs,
    ...capsule.exchanges.map(exchange => exchange.t),
    ...capsule.logs.map(log => log.t),
    ...capsule.actions.map(action => action.t),
  )

/**
 * Where in the session everybody is looking.
 *
 * The video, the timeline, the request list and the console all show one moment, and any of
 * them can move it. Kept outside React because it changes many times a second while playing:
 * whoever cares about it subscribes to the piece they draw.
 *
 * The player has a clock of its own that starts at the oldest buffered DOM event, earlier
 * than the session does. That difference stays in here.
 */
export class Playback {
  private player: PlayerHandle | null = null
  private listeners = new Set<() => void>()
  private state: PlaybackState

  constructor(end: number) {
    this.state = { now: 0, preroll: 0, end, ready: false, playing: false, speed: 1, skipIdle: true }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  get = (): PlaybackState => this.state

  private set(patch: Partial<PlaybackState>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }

  attach(player: PlayerHandle): void {
    this.player = player
    const preroll = Math.max(0, player.getMetaData().totalTime - this.state.end)
    this.set({ ready: true, preroll })
    player.addEventListener('ui-update-current-time', ({ payload }) => {
      this.set({ now: (payload as number) - this.state.preroll })
    })
    player.addEventListener('ui-update-player-state', ({ payload }) => this.set({ playing: payload === 'playing' }))
    if (this.state.speed !== 1) player.setSpeed(this.state.speed)
    if (!this.state.skipIdle) player.toggleSkipInactive()
    // Somebody may have picked a moment while the video was still loading.
    player.goto(preroll + this.state.now, false)
  }

  detach(): void {
    this.player = null
    this.set({ ready: false, playing: false })
  }

  /** `play` says what happens after. Left out, it goes on doing what it was doing. */
  seek(moment: number, play = this.state.playing): void {
    const now = Math.max(-this.state.preroll, Math.min(this.state.end, moment))
    this.player?.goto(this.state.preroll + now, play)
    this.set({ now })
  }

  toggle(): void {
    if (!this.player) return
    if (this.state.playing) this.player.pause()
    // At the end there is nothing left to play, and pressing the button did nothing.
    else if (this.state.now >= this.state.end - 50) this.seek(-this.state.preroll, true)
    else this.player.play()
  }

  setSpeed(speed: number): void {
    this.player?.setSpeed(speed)
    this.set({ speed })
  }
  toggleSkipIdle(): void {
    this.player?.toggleSkipInactive()
    this.set({ skipIdle: !this.state.skipIdle })
  }
}

export const PlaybackContext = createContext<Playback | null>(null)

/** Null outside a session, where the same request detail has nothing to move. */
export const usePlayback = (): Playback | null => useContext(PlaybackContext)

const nowhere = new Playback(1)

/** One value read from the playback. Has to be a primitive, or every tick is a change. */
export function usePlaybackValue<T extends string | number | boolean | null | undefined>(
  read: (state: PlaybackState) => T,
): T {
  const playback = useContext(PlaybackContext) ?? nowhere
  return useSyncExternalStore(playback.subscribe, () => read(playback.get()))
}

export const clock = (ms: number): string => {
  const total = Math.round(Math.abs(ms) / 1000)
  return `${ms < 0 && total ? '−' : ''}${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}
