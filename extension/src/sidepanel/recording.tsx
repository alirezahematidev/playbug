import type { Failure } from '@playbug/core'
import { Camera, Crosshair, Flag, RadioTower, TriangleAlert } from 'lucide-react'
import { type ReactNode, useEffect, useState } from 'react'
import { clearNotes, type Note } from '../gathered'
import { Body, clock, Foot, Notice, plural, Spinner } from './bits'
import { Culprit } from './failures'
import { button, caution, cx, problem } from './look'
import { Marks } from './marks'
import type { Agent, Session } from './useAgent'

const summary = (counts: { requests: number; steps: number; tabs: number }): string =>
  [
    plural(counts.steps, 'step'),
    plural(counts.requests, 'server answer'),
    ...(counts.tabs > 1 ? [plural(counts.tabs, 'tab')] : []),
  ].join(' · ')

function Card({ ms, line, children }: { ms: number; line: string; children?: ReactNode }) {
  return (
    <section className="flex shrink-0 flex-col gap-3 rounded-card border border-danger bg-surface p-3.5">
      <div className="flex items-center gap-2">
        <span className="size-2.5 animate-pulse rounded-full bg-danger" />
        <span className="flex-1 font-semibold">Recording</span>
        <span className="font-mono text-xl">{clock(ms)}</span>
      </div>
      <p className="text-xs muted">{line}</p>
      {children}
    </section>
  )
}

export function Recording({
  agent,
  notes,
  picked,
  onPick,
}: {
  agent: Agent
  notes: Note[]
  picked: Failure | null
  onPick: (failure: Failure | null) => void
}) {
  const { state, session, send, shoot, capturing, picking, pick, finish, error } = agent
  const [sure, setSure] = useState(false)
  // The other tabs' failures come from the browser's own record, this page's from the page.
  const seen = new Set<string>()
  const failures = [...state.failures, ...(session?.failures ?? [])]
    .filter(({ kind, ref }) => !seen.has(`${kind} ${ref}`) && seen.add(`${kind} ${ref}`))
    .sort((a, b) => b.t - a.t)

  return (
    <>
      <Body>
        <Card
          ms={state.elapsedMs}
          line={summary({
            requests: state.exchanges,
            steps: state.actions,
            tabs: session?.tabs?.length ?? 1,
          })}
        >
          <div className="flex gap-2">
            {/* The moment somebody sees the bug, not the moment they finish writing it up. */}
            <button
              type="button"
              onClick={() => send({ type: 'mark' })}
              className={cx(button('mark', 'big'), 'flex-1')}
            >
              <Flag className="size-4" /> Mark this moment
            </button>
            <button
              type="button"
              onClick={() => shoot('shot')}
              disabled={capturing}
              className={button('plain', 'iconBig')}
              aria-label="Take a screenshot"
              data-tip="Take a screenshot"
            >
              {capturing ? <Spinner /> : <Camera className="size-4.5" />}
            </button>
            <button
              type="button"
              onClick={() => pick('point')}
              disabled={picking !== null}
              className={button('plain', 'iconBig')}
              aria-label="Point at what’s wrong"
              data-tip="Point at what’s wrong"
            >
              {picking ? <Spinner /> : <Crosshair className="size-4.5" />}
            </button>
          </div>
          {picking || capturing ? (
            <p className="text-xs muted" role="status">
              {picking ? 'Click it on the page. Esc to cancel.' : 'Drag a box on the page. Esc to cancel.'}
            </p>
          ) : null}
        </Card>
        {error ? (
          <p className={problem} role="alert">
            {error}
          </p>
        ) : null}
        {failures.length ? (
          <Culprit title="Is one of these the bug?" failures={failures} picked={picked} onPick={onPick} />
        ) : null}
        <Marks notes={notes} since={session?.startedAt ?? Date.now() - state.elapsedMs} />
        <Streams state={state} />
      </Body>
      {/* Asked twice, because it is four minutes of somebody's work and there is no undo. */}
      {sure ? (
        <Foot>
          <button type="button" onClick={() => setSure(false)} className={button('ghost')}>
            Keep recording
          </button>
          <button
            type="button"
            onClick={() => {
              send({ type: 'discard' })
              void clearNotes().catch((failure: unknown) =>
                console.warn('[playbug] the marks were not cleared:', failure),
              )
            }}
            className={cx(button('danger', 'big'), 'flex-1')}
          >
            Throw it away
          </button>
        </Foot>
      ) : (
        <Foot>
          <button type="button" onClick={() => setSure(true)} className={button('ghost')}>
            Discard
          </button>
          <button type="button" onClick={() => finish('stop')} className={cx(button('primary', 'big'), 'flex-1')}>
            Stop and report
          </button>
        </Foot>
      )}
    </>
  )
}

/** What this page carries besides requests, and whether any of it will be missing. */
function Streams({ state }: { state: Agent['state'] }) {
  const blind = state.untracked.some(({ kind }) => kind === 'serviceworker')
  return (
    <>
      {state.streams ? (
        <p className="flex gap-2 text-xs muted">
          <RadioTower className="mt-0.5 size-3.5 shrink-0" />
          Live updates are recorded too. They play back with the rest.
        </p>
      ) : null}
      {blind ? (
        <p className={cx(caution, 'flex gap-2')}>
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
          This page keeps some answers for itself, in a service worker. Playbug can’t see those.
        </p>
      ) : null}
    </>
  )
}

/**
 * The recording is running somewhere else in this browser and is on its way here.
 *
 * Deliberately the same card as `Recording`, because it is the same recording: switching
 * tab in the middle of one must never look like it was thrown away.
 */
export function Following({
  session,
  joining,
  onRetry,
}: {
  session: Session
  /** False on a page Chrome keeps every extension out of. */
  joining: boolean
  onRetry: () => Promise<void>
}) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])

  const back = session.tabs?.at(-1)
  return (
    <>
      <Body>
        <Card
          ms={now - session.startedAt}
          line={summary({
            requests: session.totals.exchanges,
            steps: session.totals.actions,
            tabs: session.tabs?.length ?? 1,
          })}
        />
        <p className="muted">
          The recording follows you between tabs.{' '}
          {joining
            ? 'This page is joining it. If nothing changes in a few seconds, reload the page.'
            : 'Chrome keeps every extension out of this page, so nothing here is in it.'}
        </p>
      </Body>
      <Foot>
        <button
          type="button"
          disabled={back === undefined}
          onClick={() => {
            if (back === undefined) return
            chrome.tabs
              .update(back, { active: true })
              .catch((error: unknown) => console.warn('[playbug] that tab is not there any more:', error))
          }}
          className={button('ghost')}
        >
          Go to the recording
        </button>
        <button type="button" onClick={() => void onRetry()} className={cx(button('plain', 'big'), 'flex-1')}>
          Try again
        </button>
      </Foot>
    </>
  )
}

/** A recording between the page and the form. */
export function Packing({ error, onAgain, onDrop }: { error?: string; onAgain: () => void; onDrop: () => void }) {
  return (
    <>
      <Body>
        <div className="flex flex-col gap-1.5 pt-5.5">
          {error ? null : <Spinner className="size-8.5 text-accent" />}
          <h1>{error ? 'The report did not come together' : 'Putting the report together'}</h1>
          <p className="muted">
            {error
              ? 'The recording is still in the page. Keep that tab open and try again.'
              : 'Keep this page open for a moment.'}
          </p>
        </div>
        {error ? (
          <Notice tone="warning">
            <p>{error}</p>
          </Notice>
        ) : null}
      </Body>
      {error ? (
        <Foot>
          <button type="button" onClick={onDrop} className={button('ghost')}>
            Not now
          </button>
          <button type="button" onClick={onAgain} className={cx(button('primary', 'big'), 'flex-1')}>
            Try again
          </button>
        </Foot>
      ) : null}
    </>
  )
}
