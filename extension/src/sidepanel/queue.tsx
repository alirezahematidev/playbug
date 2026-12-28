import { environmentLabels, statusLabels } from '@playbug/core'
import { Check, ChevronDown, ChevronRight, ExternalLink } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, type Summary } from '../api'
import type { Workspace } from '../config'
import type { Form } from '../report'
import { Body, Spinner, Waiting } from './bits'
import { button, card, cx, field, problem, row } from './look'
import { type Answer, useAnswer } from './useAnswer'

interface Fixed {
  session: Summary
  who: string | null
  /** What they wrote when they marked it fixed. */
  why: string | null
}

interface Question {
  /** Every unread notice about this session: one answer settles them all. */
  notices: number[]
  capsuleId: string
  title: string
  who: string
  body: string
}

export interface Queue {
  fixed: Fixed[]
  questions: Question[]
  mine: Summary[]
}

async function load(userId: string): Promise<Queue> {
  const [fixed, mine, notices] = await Promise.all([
    api.sessions({ reporter: userId, status: 'fixed' }),
    api.sessions({ assignee: userId, status: 'open,triaged,in_progress,reopened' }),
    api.notifications(),
  ])
  const asked = new Map<string, number[]>()
  for (const { id, kind, capsuleId, readAt } of notices) {
    if (readAt || !capsuleId || (kind !== 'comment' && kind !== 'mention')) continue
    asked.set(capsuleId, [...(asked.get(capsuleId) ?? []), id])
  }
  return {
    fixed: await Promise.all(
      fixed.map(async session => {
        const change = (await api.activity(session.id))
          .filter(({ kind, data }) => kind === 'status' && data.to === 'fixed')
          .sort((a, b) => b.at - a.at)[0]
        return { session, who: change?.actor ?? null, why: change?.data.reason ? String(change.data.reason) : null }
      }),
    ),
    questions: (
      await Promise.all(
        [...asked].slice(0, 10).map(async ([capsuleId, ids]) => {
          const [[session], comments] = await Promise.all([
            api.sessions({ search: capsuleId }),
            api.comments(capsuleId),
          ])
          const last = comments.filter(({ userId: author }) => author !== userId).at(-1)
          return session && last
            ? { notices: ids, capsuleId, title: session.title, who: last.author, body: last.body }
            : null
        }),
      )
    ).filter(question => question !== null),
    mine,
  }
}

const EVERY_MS = 60_000

/** What other people are waiting on this person for. Asked again while the panel is open, because it has no other way to hear. */
export function useQueue(userId: string | null): Answer<Queue> {
  const answer = useAnswer(userId, () => load(userId as string))
  const { again } = answer
  useEffect(() => {
    if (!userId) return
    const look = () => document.visibilityState === 'visible' && again()
    const timer = setInterval(look, EVERY_MS)
    window.addEventListener('focus', look)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', look)
    }
  }, [userId, again])
  return answer
}

export const queued = ({ data }: Answer<Queue>): number =>
  data ? data.fixed.length + data.questions.length + data.mine.length : 0

export function QueueTab({
  queue,
  serverUrl,
  workspace,
  onAgain,
}: {
  queue: Answer<Queue>
  serverUrl: string
  workspace: Workspace
  /** Somebody said a fix did not work, and the next report is the proof. */
  onAgain: (bug: NonNullable<Form['addTo']>) => void
}) {
  const { data, error, loading, again } = queue
  if (!data) {
    return (
      <Body>
        {error ? (
          <>
            <p className={problem}>{error}</p>
            <button type="button" disabled={loading} onClick={again} className={button()}>
              {loading ? <Spinner /> : null} Try again
            </button>
          </>
        ) : (
          <Waiting>Looking for what is waiting for you…</Waiting>
        )}
      </Body>
    )
  }
  if (!queued(queue)) {
    return (
      <Body>
        <div className="flex flex-col gap-2 pt-7">
          <h1>Nothing is waiting for you</h1>
          <p className="muted">
            Fixes to check, questions about your reports and bugs somebody gives you all land here.
          </p>
        </div>
      </Body>
    )
  }
  return (
    <Body>
      {error ? <p className={problem}>This may be out of date. {error}</p> : null}
      {data.fixed.length ? (
        <section className="flex flex-col gap-2">
          <h2>Fixed, waiting for you to check</h2>
          {data.fixed.map(entry => (
            <FixedCard key={entry.session.id} {...entry} workspace={workspace} onDone={again} onAgain={onAgain} />
          ))}
        </section>
      ) : null}
      {data.questions.length ? (
        <section className="flex flex-col gap-2">
          <h2>Somebody asked you</h2>
          {data.questions.map(question => (
            <QuestionCard key={question.capsuleId} question={question} serverUrl={serverUrl} onDone={again} />
          ))}
        </section>
      ) : null}
      {data.mine.length ? (
        <section>
          <h2 className="mb-1.5">Yours to look at</h2>
          {data.mine.map(session => (
            <a
              key={session.id}
              href={`${serverUrl}/c/${session.id}`}
              target="_blank"
              rel="noreferrer"
              className={cx(row, 'transition-colors hover:bg-hover')}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium" dir="auto">
                  {session.title}
                </span>
                <span className="text-xs muted">
                  {session.jira ? (
                    <>
                      <span className="font-mono">{session.jira.key}</span> ·{' '}
                    </>
                  ) : null}
                  {statusLabels[session.status]}
                </span>
              </span>
              <ChevronRight className="size-3.5 shrink-0 text-muted" />
            </a>
          ))}
        </section>
      ) : null}
    </Body>
  )
}

function FixedCard({
  session,
  who,
  why,
  workspace,
  onDone,
  onAgain,
}: Fixed & { workspace: Workspace; onDone: () => void; onAgain: (bug: NonNullable<Form['addTo']>) => void }) {
  const [busy, setBusy] = useState(false)
  const [broken, setBroken] = useState(false)
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)

  const say = (status: 'verified' | 'reopened') => {
    setBusy(true)
    setError(null)
    api
      .change(session.id, { status, reason: reason.trim() || undefined })
      .then(() => {
        if (status === 'reopened') onAgain({ id: session.id, label: session.jira?.key ?? session.title })
        onDone()
      })
      .catch((failure: Error) => setError(failure.message))
      .finally(() => setBusy(false))
  }

  const known = workspace.projects.some(({ id }) => id === session.projectId)
  return (
    <div className={cx(card, 'flex flex-col gap-2.25 p-3')}>
      <div>
        <p className="font-medium" dir="auto">
          {session.title}
        </p>
        <p className="mt-0.5 text-xs muted">
          {session.jira ? <span className="font-mono">{session.jira.key} · </span> : null}
          {who ? `${who} fixed it` : 'Fixed'}
          {why ? <span dir="auto">: {why}</span> : null}
        </p>
      </div>
      <a href={session.environment.url} target="_blank" rel="noreferrer" className={button()}>
        {known && session.deployment ? `Open it on ${environmentLabels[session.deployment]}` : 'Open the page'}
        <ExternalLink className="size-3.5" />
      </a>
      <HowTo id={session.id} />
      {broken ? (
        <>
          <textarea
            value={reason}
            dir="auto"
            rows={2}
            maxLength={5000}
            onChange={event => setReason(event.target.value)}
            placeholder="What still happens?"
            aria-label="What still happens"
            className={field}
          />
          <div className="flex gap-2">
            <button type="button" onClick={() => setBroken(false)} className={button('ghost')}>
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => say('reopened')}
              className={cx(button('danger'), 'flex-1')}
            >
              {busy ? <Spinner /> : null} Reopen it
            </button>
          </div>
        </>
      ) : (
        <div className="flex gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => say('verified')}
            className={cx(button('leaf'), 'flex-1')}
          >
            {busy ? <Spinner /> : <Check className="size-4" />} It works
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => setBroken(true)}
            className={cx(button('danger'), 'flex-1')}
          >
            Still broken
          </button>
        </div>
      )}
      {error ? (
        <p className={problem} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}

/** What to do to check it, in the words of the report. Weeks later, nobody remembers. */
function HowTo({ id }: { id: string }) {
  const [open, setOpen] = useState(false)
  const { data, error } = useAnswer(open ? id : null, () => api.written(id))
  const said = data ? [data.steps, data.expected].some(text => text.trim()) : true
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex items-center gap-1.5 self-start text-xs font-medium text-accent hover:underline"
      >
        How to check it
        <ChevronDown className={cx('size-3.5 transition-transform', open && 'rotate-180')} />
      </button>
      {open ? (
        <div className="flex flex-col gap-2 rounded-control bg-sunken px-2.75 py-2.25 text-xs">
          {error ? <p className="text-danger">{error}</p> : null}
          {!data && !error ? <Waiting>Getting the steps…</Waiting> : null}
          {data?.steps.trim() ? (
            <p className="max-h-48 overflow-y-auto whitespace-pre-line" dir="auto">
              {data.steps}
            </p>
          ) : null}
          {data?.expected.trim() ? (
            <p>
              <span className="muted">What should happen: </span>
              <span dir="auto">{data.expected}</span>
            </p>
          ) : null}
          {said ? null : <p className="muted">No steps were written for this one. Open it in Playbug to watch it.</p>}
        </div>
      ) : null}
    </div>
  )
}

function QuestionCard({ question, serverUrl, onDone }: { question: Question; serverUrl: string; onDone: () => void }) {
  const { capsuleId, title, who, body, notices } = question
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const act = (work: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    work()
      .then(() => Promise.all(notices.map(id => api.heard(id))))
      .then(onDone)
      .catch((failure: Error) => setError(failure.message))
      .finally(() => setBusy(false))
  }

  return (
    <form
      className={cx(card, 'flex flex-col gap-2.25 p-3')}
      onSubmit={event => {
        event.preventDefault()
        if (answer.trim()) act(() => api.comment(capsuleId, answer.trim()))
      }}
    >
      <div>
        <a
          href={`${serverUrl}/c/${capsuleId}`}
          target="_blank"
          rel="noreferrer"
          className="font-medium underline-offset-2 hover:underline"
          dir="auto"
        >
          {title}
        </a>
        <p className="mt-1.25 max-h-40 overflow-y-auto whitespace-pre-wrap" dir="auto">
          <strong className="font-semibold">{who}</strong> {body}
        </p>
      </div>
      <div className="flex gap-2">
        <input
          value={answer}
          dir="auto"
          onChange={event => setAnswer(event.target.value)}
          placeholder={`Answer ${who}`}
          aria-label={`Answer ${who}`}
          className={field}
        />
        <button type="submit" disabled={busy || !answer.trim()} className={button('primary')}>
          {busy ? <Spinner /> : null} Send
        </button>
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={() => act(async () => undefined)}
        className="self-start text-xs text-muted hover:text-fg"
      >
        No answer needed
      </button>
      {error ? (
        <p className={problem} role="alert">
          {error}
        </p>
      ) : null}
    </form>
  )
}
