import type { Failure, LiveSession, PanelMessage, Untracked } from '@playbug/core'
import { useCallback, useEffect, useRef, useState } from 'react'
import { PICKED } from './useReport'
import { keep, useStored } from './useStored'

/** Omit across a union without collapsing its members into one shape. */
export type Command =
  | (PanelMessage extends infer T ? (T extends PanelMessage ? Omit<T, 'source'> : never) : never)
  | { type: 'cancelPick' }

export interface AgentState {
  recording: boolean
  replaying: boolean
  elapsedMs: number
  exchanges: number
  errors: number
  actions: number
  domEvents: number
  /** DOM events held from before Record was pressed, and how far back they go. */
  buffered: number
  bufferedMs: number
  /** Newest first. */
  failures: Failure[]
  last: string
  redacted: string[]
  endpoints: { key: string; count: number; force?: string }[]
  untracked: Untracked[]
  /** WebSocket and EventSource connections that carried frames this session. */
  streams: number
  /** Requests seen through the browser's resource timeline, recording or not. */
  observed: number
  replay: {
    id: string
    title: string
    served: number
    unmatched: number
    recordedAt: number
    recordedBuild?: string
    currentBuild?: string
    stale: boolean
  } | null
}

const EMPTY: AgentState = {
  recording: false,
  replaying: false,
  elapsedMs: 0,
  exchanges: 0,
  errors: 0,
  actions: 0,
  domEvents: 0,
  buffered: 0,
  bufferedMs: 0,
  failures: [],
  last: '',
  redacted: [],
  endpoints: [],
  untracked: [],
  streams: 0,
  observed: 0,
  replay: null,
}

/** The recording as the browser holds it, which can be ahead of what this tab's page knows. */
export interface Session extends LiveSession {
  owner: number | null
  tabs?: number[]
  failures?: Failure[]
}

/** Text somebody picked on the page to be taken out of the report. */
export interface PickedText {
  label: string
  texts: string[]
}

/** The other tabs hear that a recording is over at the same moment as this one, and still have to hand theirs in. */
const OTHER_TABS_MS = 1500
const SILENT_AFTER_MS = 2000
/** A large recording takes seconds. Past this nothing is coming. */
const PACK_TIMEOUT_MS = 30_000

/**
 * Connects the panel to the page in front. The port dies whenever that page goes, so
 * connecting again is the normal path and not an error.
 */
export function useAgent({ onPacked }: { onPacked: (id: string) => void }) {
  const [state, setState] = useState<AgentState>(EMPTY)
  /** Null until the page has answered or cannot: neither "running" nor "not running" is known yet. */
  const [connected, setConnected] = useState<boolean | null>(null)
  const [tab, setTab] = useState<{ id?: number; url: string } | null>(null)
  const session = useStored<Session | null>('session', null)
  /** Set while a finished recording is on its way out of the page, and when it did not make it. */
  const [packing, setPacking] = useState<{ error?: string } | null>(null)
  /** Somebody is choosing something on the page. */
  const [picking, setPicking] = useState<'point' | 'text' | null>(null)
  const [capturing, setCapturing] = useState(false)
  /** What the page could not do, in words. */
  const [error, setError] = useState<string | null>(null)
  const port = useRef<chrome.runtime.Port | null>(null)
  const timers = useRef<ReturnType<typeof setTimeout>[]>([])
  const packed = useRef(onPacked)
  packed.current = onPacked
  const hidden = useRef<((text: PickedText) => void) | null>(null)

  const stopWaiting = useCallback(() => {
    for (const timer of timers.current) clearTimeout(timer)
    timers.current = []
  }, [])

  const connect = useCallback(async () => {
    const [front] = await chrome.tabs.query({ active: true, currentWindow: true })
    setTab({ id: front?.id, url: front?.url ?? '' })
    if (!front?.id) return setConnected(false)

    port.current?.disconnect()
    try {
      const next = chrome.tabs.connect(front.id, { name: 'playbug' })
      // Both listeners check they still own the port. disconnect() above is
      // synchronous but its event is not, so a reconnect's own teardown lands
      // after the replacement is live. Unguarded, Retry killed the port it had
      // just opened and the panel went back to "not running".
      next.onMessage.addListener(message => {
        if (port.current !== next) return
        if (message.type === 'state') {
          setState({ ...EMPTY, ...(message.state as Partial<AgentState>) })
          setConnected(true)
        }
        if (message.type === 'packed') {
          stopWaiting()
          setPacking(null)
          packed.current(message.id as string)
        }
        if (message.type === 'packFailed') {
          stopWaiting()
          setPacking({ error: message.error as string })
        }
        if (message.type === 'shot') {
          setCapturing(false)
          setError((message.error as string | undefined) ?? null)
        }
        if (message.type === 'noted') setError(message.error as string)
        if (message.type === 'picked') {
          setPicking(null)
          if (message.hide) hidden.current?.(message.hide as PickedText)
        }
      })
      next.onDisconnect.addListener(() => {
        // Reading it marks the "no receiving end" error as handled; leaving it
        // unread logs an unchecked runtime.lastError on every tab without the agent.
        void chrome.runtime.lastError
        if (port.current !== next) return
        port.current = null
        // A page on its way to the next one was answering until now, and most often will again.
        setConnected(known => (known ? null : false))
        setTimeout(() => {
          if (!port.current) setConnected(known => known ?? false)
        }, SILENT_AFTER_MS)
        // A page that went away mid-drag never answers, and neither does one mid-pack.
        setCapturing(false)
        setPicking(null)
        if (!timers.current.length) return
        stopWaiting()
        setPacking({ error: 'The page went away before the recording was out of it.' })
      })
      port.current = next
      next.postMessage({ type: 'requestState' })
      // The bridge is in the page and the recorder is not: nothing disconnects, and nothing answers.
      setTimeout(() => {
        if (port.current === next) setConnected(known => known ?? false)
      }, SILENT_AFTER_MS)
    } catch (failure) {
      console.warn('[playbug] could not reach the page:', failure)
      setConnected(false)
    }
  }, [stopWaiting])

  useEffect(() => {
    const again = () =>
      connect().catch((failure: unknown) => console.warn('[playbug] could not reach the page:', failure))
    void again()
    const onUpdated = (_id: number, change: chrome.tabs.OnUpdatedInfo) => {
      if (change.status === 'complete') void again()
    }
    chrome.tabs.onActivated.addListener(again)
    chrome.tabs.onUpdated.addListener(onUpdated)
    return () => {
      chrome.tabs.onActivated.removeListener(again)
      chrome.tabs.onUpdated.removeListener(onUpdated)
      stopWaiting()
      port.current?.disconnect()
      port.current = null
    }
  }, [connect, stopWaiting])

  // The agent only pushes on change; a recording with no traffic still ticks.
  useEffect(() => {
    if (!state.recording) return
    const timer = setInterval(() => port.current?.postMessage({ type: 'requestState' }), 1000)
    return () => clearInterval(timer)
  }, [state.recording])

  const send = useCallback((message: Command) => {
    port.current?.postMessage(message)
  }, [])

  /** Takes what the page holds, or what it was recording, out of it and into a report. */
  const finish = useCallback(
    (how: 'report' | 'stop' | 'again') => {
      stopWaiting()
      setError(null)
      setPacking({})
      // Ticked in some other recording, and this one has none to tick it in.
      if (how === 'report') keep(PICKED, null)
      if (how !== 'again') send({ type: how })
      const wait = how === 'stop' && (session?.tabs?.length ?? 1) > 1 ? OTHER_TABS_MS : 0
      timers.current = [
        setTimeout(() => send({ type: 'pack' }), wait),
        setTimeout(() => {
          stopWaiting()
          setPacking({ error: 'The page did not hand the recording over in time.' })
        }, wait + PACK_TIMEOUT_MS),
      ]
    },
    [send, session, stopWaiting],
  )

  const shoot = useCallback(
    (type: 'shot' | 'fullShot') => {
      setError(null)
      setCapturing(true)
      send({ type })
    },
    [send],
  )

  const pick = useCallback(
    (what: 'point' | 'text', onText?: (text: PickedText) => void) => {
      setError(null)
      setPicking(what)
      hidden.current = onText ?? null
      send({ type: what === 'point' ? 'point' : 'pickText' })
    },
    [send],
  )

  // The panel has the keyboard while somebody is picking on the page, so the Esc the page
  // is told to expect arrives here.
  useEffect(() => {
    if (!picking) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') send({ type: 'cancelPick' })
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [picking, send])

  return {
    state,
    session,
    connected: connected === true,
    asking: connected === null,
    tab,
    send,
    reconnect: connect,
    packing,
    finish,
    dropPacking: useCallback(() => setPacking(null), []),
    capturing,
    setCapturing,
    shoot,
    picking,
    pick,
    error,
    setError,
  }
}

export type Agent = ReturnType<typeof useAgent>
