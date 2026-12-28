import { describeEnvironment, describeJourney } from '@playbug/core'
import { type ReactNode, useMemo } from 'react'
import { Link } from 'react-router'
import { NoteBody } from '../components/note'
import { Notice, Problem } from '../components/notice'
import { Button, buttonClass, CopyButton, cn } from '../components/ui'
import { useFailureHistory, useMergeCapsules } from '../lib/api'
import { duration, relativeTime } from '../lib/format'
import { readable } from '../lib/network-query'
import { summaryToPaste } from '../lib/paste'
import { useOpenSession } from '../session/context'

/** What the reporter wrote, and what they were using when they wrote it. */
export function DetailsPanel() {
  const { capsule } = useOpenSession()
  const env = capsule.environment
  const facts = describeEnvironment(env, capsule.deployment)
  const pages = useMemo(() => describeJourney(capsule.actions), [capsule.actions])
  const paste = useMemo(() => summaryToPaste(capsule), [capsule])
  const written: [string, string][] = [
    ['What happened', capsule.actual],
    ['What should have happened', capsule.expected],
    ['Steps', capsule.steps],
    ['Note', capsule.note],
  ]

  return (
    <div className="grid min-h-0 flex-1 auto-rows-max grid-shrink content-start gap-6 overflow-y-auto px-4 py-4">
      {capsule.duplicateOf ? <Duplicate id={capsule.id} of={capsule.duplicateOf} /> : null}
      <History />

      <Section title="The report" action={<CopyButton value={paste} label="Copy as text" />}>
        {written.some(([, text]) => text) ? (
          <div className="grid grid-shrink gap-4">
            {written.map(([label, text]) =>
              text ? (
                <div key={label} className="grid grid-shrink gap-1">
                  <h3 className="text-xs muted">{label}</h3>
                  <NoteBody note={text} />
                </div>
              ) : null,
            )}
          </div>
        ) : (
          <p className="text-xs muted">Nothing was written with it. The recording is the report.</p>
        )}
      </Section>

      <Section title="Where it happened">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm @lg:grid-cols-3">
          <Fact label="Page" wide>
            <a
              href={env.url}
              target="_blank"
              rel="noreferrer noopener"
              className="font-mono text-xs break-all text-accent hover:underline"
            >
              {readable(env.url)}
            </a>
          </Fact>
          <Fact label="Environment">{facts.environment}</Fact>
          <Fact label="Build">
            {env.build ? <span className="font-mono text-xs">{env.build}</span> : 'Not reported'}
          </Fact>
          <Fact label="Browser">{facts.browser}</Fact>
          <Fact label="System">{facts.platform}</Fact>
          <Fact label="Device">{facts.device}</Fact>
          <Fact label="Window">
            {env.viewport.w}×{env.viewport.h} at {env.viewport.dpr}×
          </Fact>
          <Fact label="Language">{env.language ?? 'Not reported'}</Fact>
          <Fact label="Time zone">{env.timezone ?? 'Not reported'}</Fact>
          <Fact label="Recorded">{new Date(capsule.createdAt).toLocaleString()}</Fact>
          <Fact label="Length">{duration(capsule.durationMs)}</Fact>
          <Fact label="Connection">{env.network ? `Slowed to ${env.network.name}` : 'Its own'}</Fact>
          {Object.entries(env.flags ?? {}).map(([name, value]) => (
            <Fact key={name} label={name}>
              <span className="font-mono text-xs break-all">{value}</span>
            </Fact>
          ))}
        </dl>
      </Section>

      {pages.length > 1 ? (
        <Section title="Pages visited">
          <ol className="grid grid-shrink gap-1 text-xs">
            {pages.map((page, index) => (
              // oxlint-disable-next-line react/no-array-index-key -- a page can be visited twice, and a recording never reorders.
              <li key={index} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-2">
                <span className="text-right font-mono tabular-nums subtle">{index + 1}</span>
                <code className="font-mono break-all">{readable(page)}</code>
              </li>
            ))}
          </ol>
        </Section>
      ) : null}

      {capsule.redacted.length ? (
        <Section title="Removed before it was sent">
          <p className="text-xs leading-relaxed muted">
            These never left the browser: <span className="font-mono">{capsule.redacted.join(', ')}</span>
          </p>
        </Section>
      ) : null}
    </div>
  )
}

/** What this failure did before: where it worked, where it broke, who fixed it, and that it is here. */
function History() {
  const { capsule } = useOpenSession()
  const { data: history, error } = useFailureHistory(capsule.id)
  if (error) return <Problem error={error} />
  if (!history) return null
  const { sessions, builds, first, worked, fixed, request } = history
  const events = [
    worked && {
      at: worked.at,
      dot: 'bg-leaf',
      to: worked.id,
      title: `Worked in ${worked.build}`,
      detail: `${request} answered as it should. The last time anybody recorded it working.`,
    },
    first.id !== capsule.id && {
      at: first.at,
      dot: 'bg-danger',
      to: first.id,
      title: first.build ? `First failed in ${first.build}` : 'First seen',
      detail: 'The first session that failed this way.',
    },
    fixed && {
      at: fixed.at,
      dot: 'bg-leaf',
      to: fixed.id,
      title: `Fixed${fixed.by ? ` by ${fixed.by}` : ''}`,
      detail: fixed.reason ?? fixed.title,
    },
    {
      at: capsule.createdAt,
      dot: 'bg-danger',
      to: null,
      title: capsule.environment.build ? `This session, in ${capsule.environment.build}` : 'This session',
      detail: fixed
        ? fixed.sameBuild
          ? 'This build is from before the fix, so the fix may only need deploying.'
          : 'The same failure, after the fix.'
        : null,
    },
  ]
    .filter(event => event !== false && event !== null)
    .sort((a, b) => a.at - b.at)
  const across = builds.filter(entry => entry.build).length

  return (
    <Section
      title="Seen before"
      action={
        sessions > 1 && capsule.signature ? (
          <Link
            to={`/?signature=${encodeURIComponent(capsule.signature)}`}
            className={buttonClass({ size: 'sm', variant: 'ghost' })}
          >
            Show all {sessions}
          </Link>
        ) : null
      }
    >
      {sessions > 1 ? (
        <p className="text-xs muted">
          {sessions} sessions failed this way{across > 1 ? `, across ${across} builds` : ''}.
        </p>
      ) : null}
      <ol className="grid grid-shrink">
        {events.map((event, index) => (
          <li key={`${event.at}-${event.title}`} className="grid grid-cols-[0.75rem_minmax(0,1fr)] gap-3">
            <span className="flex flex-col items-center pt-1.5">
              <span className={cn('size-2 shrink-0 rounded-full', event.dot)} />
              {index < events.length - 1 ? <span className="mt-1 w-px flex-1 bg-line-strong" /> : null}
            </span>
            <span className="grid gap-0.5 pb-3">
              <span className="flex flex-wrap items-baseline gap-x-2 text-sm">
                {event.to ? (
                  <Link to={`/c/${event.to}`} className="font-medium break-words hover:underline">
                    {event.title}
                  </Link>
                ) : (
                  <span className="font-medium break-words">{event.title}</span>
                )}
                <time className="text-2xs subtle" dateTime={new Date(event.at).toISOString()}>
                  {relativeTime(event.at)}
                </time>
              </span>
              {event.detail ? (
                <span className="text-xs break-words muted" dir="auto">
                  {event.detail}
                </span>
              ) : null}
            </span>
          </li>
        ))}
      </ol>
    </Section>
  )
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="@container grid grid-shrink gap-3">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}

function Fact({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className={cn('min-w-0', wide && 'col-span-full')}>
      <dt className="text-xs muted">{label}</dt>
      <dd className="break-words">{children}</dd>
    </div>
  )
}

function Duplicate({ id, of }: { id: string; of: string }) {
  const merge = useMergeCapsules()
  return (
    <Notice className="flex flex-wrap items-center gap-3">
      <span className="min-w-48 flex-1">
        The same bug as{' '}
        <Link to={`/c/${of}`} className="text-accent underline underline-offset-2">
          another session
        </Link>
        , so it is left out of the inbox.
      </span>
      <Button size="sm" loading={merge.isPending} onClick={() => merge.mutate({ ids: [id], into: null })}>
        It is not
      </Button>
      <Problem error={merge.error} className="w-full" />
    </Notice>
  )
}
