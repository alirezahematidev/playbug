import { severityLabels, severities, type Shot } from '@playbug/core'
import { ChevronDown, Lightbulb, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import type { Place, Workspace } from '../config'
import { type Form, type Held, suggestSeverity, suggestWords } from '../report'
import { Back, Body, Captioned, Check, Foot, Labelled, Notice, plural, Waiting } from './bits'
import { Culprit } from './failures'
import { button, cx, field, problem } from './look'
import { Review } from './review'
import { Shots, TakeShot } from './shots'
import { TicketFields } from './ticket'
import { Picker } from './ui/picker'
import type { Agent } from './useAgent'
import { useAnswer } from './useAnswer'
import { dropReport, saveForLater, sendReport, useFindings, useReport } from './useReport'
import type { Tray } from './useTray'

const HINTS = {
  blocker: 'Nobody can finish the task',
  major: 'Broken, but there is a way around',
  minor: 'Wrong, and nobody is blocked',
  trivial: 'Cosmetic',
} as const

const ON = {
  blocker: 'border-danger bg-danger-wash text-danger',
  major: 'border-warning bg-warning-wash text-warning',
  minor: 'border-accent bg-accent-wash text-accent',
  trivial: 'border-line-strong bg-hover text-fg',
} as const

export function ReportFlow({
  id,
  place: placeOf,
  workspace,
  serverUrl,
  agent,
  tray,
  onMarkUp,
  onLeave,
  onSent,
}: {
  id: string
  place: (url: string) => Place | null
  workspace: Workspace
  serverUrl: string
  agent: Agent
  tray: Tray
  onMarkUp: (shot: Shot) => void
  onLeave: () => void
  onSent: (id: string) => void
}) {
  const { held, form, patch, error } = useReport(id, workspace, onLeave)
  const [step, setStep] = useState<1 | 2>(1)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)

  const attempt = (what: string, work: () => Promise<void>) => {
    setBusy(true)
    setFailed(null)
    work()
      .catch((failure: Error) => {
        console.warn(`[playbug] ${what}:`, failure)
        setFailed(`${what}: ${failure.message}`)
      })
      .finally(() => setBusy(false))
  }

  if (!held || !form) {
    return (
      <>
        <Back title="New report" onBack={onLeave} />
        <Body>{error ? <p className={problem}>{error}</p> : <Waiting>Opening your report…</Waiting>}</Body>
      </>
    )
  }

  const shared = { held, form, onChange: patch, busy, error: failed }
  if (step === 2) {
    return (
      <Review
        {...shared}
        workspace={workspace}
        agent={agent}
        shots={tray.shots}
        onBack={() => setStep(1)}
        onSend={() =>
          attempt('This report could not be kept for sending', async () => {
            await sendReport(held, form, tray.shots, workspace, serverUrl)
            onSent(held.id)
          })
        }
      />
    )
  }
  return (
    <Describe
      {...shared}
      place={placeOf(held.capsule.environment.url)}
      workspace={workspace}
      agent={agent}
      tray={tray}
      onMarkUp={onMarkUp}
      onNext={() => setStep(2)}
      onLater={() =>
        attempt('This report could not be saved', async () => {
          await saveForLater(held, tray.shots)
          onLeave()
        })
      }
      onDiscard={() =>
        attempt('This report could not be thrown away', async () => {
          await dropReport(held.id)
          onLeave()
        })
      }
    />
  )
}

function Describe({
  held,
  form,
  onChange,
  place,
  workspace,
  agent,
  tray,
  busy,
  error,
  onMarkUp,
  onNext,
  onLater,
  onDiscard,
}: {
  held: Held
  form: Form
  onChange: (patch: Partial<Form>) => void
  place: Place | null
  workspace: Workspace
  agent: Agent
  tray: Tray
  busy: boolean
  error: string | null
  onMarkUp: (shot: Shot) => void
  onNext: () => void
  onLater: () => void
  onDiscard: () => void
}) {
  const { failures, suggested, signature } = useFindings(
    held,
    form,
    tray.shots.length,
    workspace.capture.maxCapsuleBytes,
  )
  const [more, setMore] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const title = useRef<HTMLInputElement>(null)
  const people = useAnswer('users', api.users)

  const idea = useMemo(() => suggestWords(held.capsule.actions, failures, form.culprit), [held, failures, form.culprit])

  // A title is the one thing this screen opened for. Not when there is one already, which
  // is somebody coming back to it.
  const started = useRef(Boolean(form.title))
  useEffect(() => {
    if (!started.current) title.current?.focus()
  }, [])

  const areas = place?.project.areas ?? []
  const project = place?.project
  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={event => {
        event.preventDefault()
        if (form.title.trim()) onNext()
      }}
    >
      <Back title="New report" step="1 of 2" onBack={onLater} />
      <Body>
        <Known held={held} form={form} signature={signature} onChange={onChange} />

        <div className="flex flex-col gap-1.5">
          <Labelled label="Title">
            <input
              ref={title}
              value={form.title}
              required
              maxLength={300}
              dir="auto"
              onChange={event => onChange({ title: event.target.value })}
              placeholder="Pay now does nothing"
              className={field}
            />
          </Labelled>
          {idea && !form.title.trim() ? (
            <button
              type="button"
              onClick={() => onChange({ title: idea.title, actual: form.actual || idea.actual })}
              className="flex items-start gap-2 rounded-control border border-dashed border-line-strong px-2.75 py-2 text-start text-xs transition-colors hover:border-accent hover:bg-hover"
            >
              <Lightbulb className="mt-px size-3.5 shrink-0 text-accent" />
              <span className="min-w-0 flex-1" dir="auto">
                {idea.title}
              </span>
              <span className="shrink-0 font-medium text-accent">Use this</span>
            </button>
          ) : null}
        </div>
        <Labelled
          label="How to make it happen"
          hint={held.capsule.actions.length ? 'Written from what you did. Change anything.' : undefined}
        >
          <textarea
            value={form.steps}
            dir="auto"
            rows={Math.min(8, Math.max(3, form.steps.split('\n').length))}
            onChange={event => onChange({ steps: event.target.value })}
            className={field}
          />
        </Labelled>
        <Labelled label="What should happen">
          <input
            value={form.expected}
            maxLength={5000}
            dir="auto"
            onChange={event => onChange({ expected: event.target.value })}
            placeholder="The order goes through"
            className={field}
          />
        </Labelled>
        <Labelled label="What happens instead">
          <input
            value={form.actual}
            maxLength={5000}
            dir="auto"
            onChange={event => onChange({ actual: event.target.value })}
            placeholder="Nothing happens"
            className={field}
          />
        </Labelled>

        {failures.length ? (
          <Culprit
            title="Is one of these the bug?"
            failures={failures}
            picked={form.culprit}
            onPick={culprit =>
              onChange({
                culprit,
                isNew: false,
                // A severity nobody has touched is still a suggestion, and this is what it was made from.
                ...(form.severity === suggested.severity
                  ? { severity: suggestSeverity(failures, culprit).severity }
                  : {}),
              })
            }
          />
        ) : null}

        <Captioned
          label="How bad is it?"
          hint={`${HINTS[form.severity]}.${form.severity === suggested.severity ? ` Suggested ${suggested.why}.` : ''}`}
        >
          <div role="group" aria-label="How bad is it?" className="grid grid-cols-4 gap-1">
            {severities.map(severity => (
              <button
                key={severity}
                type="button"
                aria-pressed={form.severity === severity}
                data-tip={HINTS[severity]}
                onClick={() => onChange({ severity })}
                className={cx(
                  'h-8.5 rounded-control border font-medium transition-colors',
                  form.severity === severity ? ON[severity] : 'border-line bg-surface text-muted hover:bg-hover',
                )}
              >
                {severityLabels[severity]}
              </button>
            ))}
          </div>
        </Captioned>

        <div className={cx('grid gap-2.5', areas.length ? 'grid-cols-2' : '')}>
          {areas.length ? (
            <Captioned label="Area">
              <Picker
                label="Area"
                options={areas.map(area => ({ value: area, label: area }))}
                value={form.area ? [form.area] : []}
                onChange={([area]) => onChange({ area: area ?? '' })}
                placeholder="Not set"
              />
            </Captioned>
          ) : null}
          <Captioned label="Assign to">
            <Picker
              label="Assign to"
              align="end"
              options={(people.data ?? []).map(user => ({ value: user.id, label: user.name, hint: user.username }))}
              value={form.assigneeId ? [form.assigneeId] : []}
              onChange={([assigneeId]) => onChange({ assigneeId: assigneeId ?? '' })}
              loading={people.loading}
              empty={people.error ?? 'Nobody else is here yet'}
              placeholder="Nobody yet"
            />
          </Captioned>
        </div>

        {workspace.jira && project?.jira && !form.addTo ? (
          <Check checked={form.jira} onChange={jira => onChange({ jira })}>
            File a Jira ticket in <span className="font-mono text-xs">{project.jiraKey || project.key}</span>
          </Check>
        ) : null}

        <section className="flex flex-col gap-2">
          <h2>Screenshots</h2>
          <Shots tray={tray} onMarkUp={onMarkUp} />
          <TakeShot agent={agent} tray={tray} />
        </section>

        <section className="flex flex-col gap-3 border-t border-line pt-3">
          <button
            type="button"
            onClick={() => setMore(!more)}
            aria-expanded={more}
            className="flex items-center gap-2 text-start font-medium hover:text-accent"
          >
            <span className="flex-1">More details</span>
            <ChevronDown className={cx('size-4 text-muted transition-transform', more && 'rotate-180')} />
          </button>
          {more ? (
            <>
              <Labelled label="Anything else the developer should know">
                <textarea
                  value={form.note}
                  dir="auto"
                  rows={3}
                  onChange={event => onChange({ note: event.target.value })}
                  className={field}
                />
              </Labelled>
              {form.jira && !form.addTo && project ? (
                <TicketFields project={project.id} form={form} onChange={onChange} />
              ) : null}
              {discarding ? (
                <Notice tone="danger" title="Throw this report away?">
                  <p>The recording goes with it, and it cannot be brought back.</p>
                  <div className="mt-1 flex gap-2">
                    <button type="button" disabled={busy} onClick={onDiscard} className={button('danger', 'sm')}>
                      Throw it away
                    </button>
                    <button type="button" onClick={() => setDiscarding(false)} className={button('ghost', 'sm')}>
                      Keep it
                    </button>
                  </div>
                </Notice>
              ) : (
                <button
                  type="button"
                  onClick={() => setDiscarding(true)}
                  className={cx(button('ghost', 'sm'), 'self-start text-danger')}
                >
                  <Trash2 className="size-3.5" /> Throw this report away
                </button>
              )}
            </>
          ) : null}
        </section>
        {(error ?? agent.error) ? (
          <p className={problem} role="alert">
            {error ?? agent.error}
          </p>
        ) : null}
      </Body>
      <Foot>
        <button type="button" disabled={busy} onClick={onLater} className={button('ghost')}>
          Save for later
        </button>
        <button type="submit" disabled={!form.title.trim()} className={cx(button('primary', 'big'), 'flex-1')}>
          Check and send
        </button>
      </Foot>
    </form>
  )
}

/** The same failure, already here. Said before the form is filled in, which is when it saves anybody time. */
function Known({
  held,
  form,
  signature,
  onChange,
}: {
  held: Held
  form: Form
  signature: string | null
  onChange: (patch: Partial<Form>) => void
}) {
  const { url, route } = held.capsule.environment
  const known = useAnswer(
    (signature || form.culprit) && !form.addTo && !form.isNew
      ? `${url} ${signature} ${form.culprit?.label} ${form.culprit?.status}`
      : null,
    () => api.known(url, route, signature ?? undefined, form.culprit),
  )
  if (form.addTo) {
    return (
      <Notice tone="accent" title={`Adding to ${form.addTo.label}`}>
        <p>It goes with that bug, and no new ticket is filed.</p>
        <button
          type="button"
          onClick={() => onChange({ addTo: null, isNew: true })}
          className={cx(button('ghost', 'sm'), 'mt-1 self-start')}
        >
          It’s a new bug
        </button>
      </Notice>
    )
  }
  const match = known.data?.same[0]
  if (!match || form.isNew) return null
  const key = match.jira?.key
  return (
    <Notice tone="accent">
      <p>
        <strong className="font-semibold">This looks like {key ?? <span dir="auto">“{match.title}”</span>}.</strong>{' '}
        {match.cluster > 1 ? `${plural(match.cluster, 'session')} failed the same way.` : 'It failed the same way.'}
      </p>
      <div className="mt-1 flex gap-2">
        <button
          type="button"
          onClick={() => onChange({ addTo: { id: match.id, label: key ?? match.title } })}
          className={button('plain', 'sm')}
        >
          {key ? `Add to ${key}` : 'Add to it'}
        </button>
        <button type="button" onClick={() => onChange({ isNew: true })} className={button('ghost', 'sm')}>
          It’s a new bug
        </button>
      </div>
    </Notice>
  )
}
