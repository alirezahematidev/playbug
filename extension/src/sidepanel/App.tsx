import type { Failure, Shot } from '@playbug/core'
import { useCallback, useEffect, useState } from 'react'
import { placeOf } from '../config'
import { NOTES, type Note, notesFor, setShots } from '../gathered'
import { DELIVERED, type Delivered } from '../outbox'
import type { Held } from '../report'
import { get } from '../store'
import { Accounts, EditAccounts } from './accounts'
import { Body } from './bits'
import { Connect } from './connect'
import { Endpoints } from './endpoints'
import { Header, type TabName, Trouble } from './header'
import { Outbox, useOutbox } from './outbox'
import { Forbidden, NotEnabled, NotRunning } from './place'
import { QueueTab, queued, useQueue } from './queue'
import { Ready } from './ready'
import { Following, Packing, Recording } from './recording'
import { Replaying } from './replay'
import { ReportFlow } from './report'
import { Sending, Sent } from './sent'
import { SettingsView } from './settings'
import { CropStep, MarkUp, Shots, TakeShot } from './shots'
import { useAgent } from './useAgent'
import { useKeys } from './useKeys'
import { AGAIN, PICKED, type Saved, savedReports } from './useReport'
import { keep, readKept, useKept, useStored } from './useStored'
import { useTray } from './useTray'
import { useWorkspace } from './useWorkspace'

const NO_NOTES: Note[] = []
const NOTHING_SENT: Delivered[] = []
/** A shortcut from longer ago than this is not what the panel is opening for. */
const INTENT_MAX_AGE = 15_000

/** One screen at a time, chosen by what the page in front is doing and what somebody is in the middle of. */
export function App() {
  const { config, workspace, connection, refresh } = useWorkspace()
  const [view, setView] = useState<'main' | 'settings' | 'accounts' | 'edit-accounts' | 'endpoints'>('main')
  const [tab, setTab] = useState<TabName>('report')
  /** The report being written, which outlives the panel and whatever tab is in front. */
  const [open, setOpen] = useKept<string | null>('playbug:report', null)
  const [sent, setSent] = useState<string | null>(null)
  const [picked, setPicked] = useKept<Failure | null>(PICKED, null)
  const [marking, setMarking] = useState<Shot | null>(null)
  const [saved, setSaved] = useState<Saved[]>([])

  const agent = useAgent({
    onPacked: id => {
      setOpen(id)
      setView('main')
      setTab('report')
    },
  })
  const tray = useTray(agent)
  const keys = useKeys()
  const waiting = useOutbox()
  const delivered = useStored<Delivered[]>(DELIVERED, NOTHING_SENT)
  const allNotes = useStored<Note[]>(NOTES, NO_NOTES)
  const queue = useQueue(workspace?.user.id ?? null)

  const { state, session, connected, packing, finish } = agent
  const url = agent.tab?.url ?? ''
  const place = placeOf(workspace, url)

  useEffect(() => {
    if (open) return
    let live = true
    savedReports()
      .then(all => live && setSaved(all))
      .catch((error: unknown) => console.warn('[playbug] could not read the saved reports:', error))
    return () => {
      live = false
    }
  }, [open])

  // A failure ticked in one recording is not in the next one. Which recording it was is
  // kept too, because the panel can close and open again in the middle of one.
  const recordingId = session?.id
  useEffect(() => {
    if (!recordingId || readKept<string | null>('playbug:recording', null) === recordingId) return
    keep('playbug:recording', recordingId)
    setPicked(null)
  }, [recordingId, setPicked])

  // Back online is a reason to try, and the worker is usually asleep when it happens.
  useEffect(() => {
    const online = () =>
      void chrome.runtime
        .sendMessage({ type: 'playbug:outbox' })
        .catch((error: unknown) => console.warn('[playbug] the worker did not hear we are online:', error))
    window.addEventListener('online', online)
    return () => window.removeEventListener('online', online)
  }, [])

  // Pressed from the keyboard or the right-click menu, which opened this panel to do it.
  const canReport = connected && Boolean(place) && !open && !packing && !state.replaying
  const { recording } = state
  useEffect(() => {
    if (!canReport) return
    const act = async () => {
      const { intent } = (await chrome.storage.session.get('intent')) as { intent?: { kind: string; at: number } }
      if (!intent) return
      await chrome.storage.session.remove('intent')
      if (Date.now() - intent.at > INTENT_MAX_AGE) return
      setSent(null)
      setView('main')
      setTab('report')
      finish(recording ? 'stop' : 'report')
    }
    const run = () => void act().catch((error: unknown) => console.warn('[playbug] the shortcut did not work:', error))
    run()
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'session' && changes.intent?.newValue) run()
    }
    chrome.storage.onChanged.addListener(onChanged)
    return () => chrome.storage.onChanged.removeListener(onChanged)
  }, [canReport, recording, finish])

  // One that is stuck is not a screen to wait on. It is on the list, and the panel goes back to work.
  const stuck = waiting.some(entry => entry.id === sent && !entry.sending && entry.error)
  useEffect(() => {
    if (stuck) setSent(null)
  }, [stuck])

  const markUp = useCallback(
    (shot: Shot) => {
      if (!tray.markUp(shot)) setMarking(shot)
    },
    [tray],
  )
  const openSaved = (id: string) =>
    void get<Held>('reports', id)
      .then(async held => {
        if (held?.shots.length) await setShots([...held.shots, ...tray.shots].slice(0, 8))
        setOpen(id)
      })
      .catch((error: Error) => agent.setError(`That report could not be opened: ${error.message}`))

  const frame = (children: React.ReactNode) => <div className="flex h-full flex-col">{children}</div>

  if (!config || !agent.tab) return null
  if (view === 'settings') {
    return frame(
      <SettingsView config={config} workspace={workspace} onRefresh={refresh} onBack={() => setView('main')} />,
    )
  }
  // A picture can arrive by paste on a page with no recorder in it, and has to be possible to keep there.
  if (tray.pending) return frame(<CropStep shot={tray.pending} tray={tray} />)
  if (marking) return frame(<MarkUp shot={marking} tray={tray} onDone={() => setMarking(null)} />)

  // Everything below needs a Playbug that knows who this is: it is what a report is sent to
  // and says who made it. A panel that let somebody record for ten minutes and then refused
  // would waste the one recording of a bug they may not see again.
  if (!workspace) return frame(<Connect config={config} connection={connection} onRetry={refresh} />)
  const trouble = connection.state === 'ok' ? null : <Trouble connection={connection} onRetry={refresh} />
  if (view === 'edit-accounts') return frame(<EditAccounts onBack={() => setView('accounts')} />)
  if (view === 'accounts' && place) {
    return frame(
      <Accounts
        agent={agent}
        place={place}
        owner={workspace.user.owner}
        onEdit={() => setView('edit-accounts')}
        onBack={() => setView('main')}
      />,
    )
  }
  if (view === 'endpoints') return frame(<Endpoints agent={agent} onBack={() => setView('main')} />)
  if (open) {
    return frame(
      <ReportFlow
        key={open}
        id={open}
        place={address => placeOf(workspace, address)}
        workspace={workspace}
        serverUrl={config.serverUrl}
        agent={agent}
        tray={tray}
        onMarkUp={markUp}
        onLeave={() => setOpen(null)}
        onSent={id => {
          setOpen(null)
          setSent(id)
        }}
      />,
    )
  }

  const recordable = /^https?:\/\//.test(url)
  const arrived = sent ? delivered.find(({ id }) => id === sent) : undefined
  // The outbox opens with the same sentence, and it is on this screen.
  const told =
    connection.state === 'unreachable' &&
    tab === 'report' &&
    !session &&
    !packing &&
    !sent &&
    waiting.some(({ refused, foreign }) => !refused && !foreign)
  const screen = () => {
    if (tab === 'queue') {
      return (
        <QueueTab
          queue={queue}
          serverUrl={config.serverUrl}
          workspace={workspace}
          onAgain={bug => {
            keep(AGAIN, bug)
            setTab('report')
          }}
        />
      )
    }
    if (packing) {
      return <Packing error={packing.error} onAgain={() => finish('again')} onDrop={agent.dropPacking} />
    }
    if (arrived) return <Sent key={arrived.id} delivered={arrived} onAnother={() => setSent(null)} />
    if (sent) return <Sending />
    // A recording that is running, on a page that has not been handed it yet. Without this
    // the panel drops back to Start, which is what a thrown-away session looks like.
    if (session && !state.recording && !state.replaying && (place || !recordable)) {
      return <Following session={session} joining={recordable} onRetry={agent.reconnect} />
    }
    const outbox = waiting.length ? <Outbox waiting={waiting} /> : null
    if (!recordable) return <Forbidden above={outbox} />
    if (!place) {
      return (
        <NotEnabled
          // A request sent for one site says nothing about the next.
          key={new URL(url).host}
          url={url}
          serverUrl={config.serverUrl}
          workspace={workspace}
          recording={Boolean(session)}
          above={outbox}
          onEnabled={async () => {
            await refresh()
            await agent.reconnect()
          }}
        />
      )
    }
    // A blink of "not running" on every open would read as broken.
    if (agent.asking) return outbox ? <Body>{outbox}</Body> : null
    if (!connected) {
      return (
        <NotRunning above={outbox} onRetry={agent.reconnect}>
          {/* The page that broke is the one worth a picture, and reloading it loses that. */}
          <section className="flex flex-col gap-2">
            <h2>Screenshots</h2>
            <p className="text-xs muted">Take one before you reload. It waits here for your report.</p>
            <Shots tray={tray} onMarkUp={markUp} />
            <TakeShot agent={agent} tray={tray} />
          </section>
        </NotRunning>
      )
    }
    if (state.replaying) return <Replaying agent={agent} />
    if (state.recording) {
      return (
        <Recording
          agent={agent}
          notes={notesFor(allNotes, '', session?.startedAt ?? Date.now() - state.elapsedMs)}
          picked={picked}
          onPick={setPicked}
        />
      )
    }
    return (
      <Ready
        agent={agent}
        tray={tray}
        place={place}
        url={url}
        notes={notesFor(allNotes, new URL(url).origin, null)}
        keys={keys}
        waiting={waiting}
        saved={saved}
        serverUrl={config.serverUrl}
        onOpen={openSaved}
        onMarkUp={markUp}
        onAccounts={() => setView('accounts')}
        onEndpoints={() => setView('endpoints')}
      />
    )
  }

  return frame(
    <>
      {told ? null : trouble}
      <Header
        place={place}
        host={recordable ? new URL(url).host : ''}
        workspace={workspace}
        tab={tab}
        onTab={setTab}
        queued={queued(queue)}
        onSettings={() => setView('settings')}
      />
      {screen()}
    </>,
  )
}
