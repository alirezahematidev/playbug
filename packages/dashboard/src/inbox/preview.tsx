import { environmentLabels, severityLabels, statusLabels } from '@playbug/core'
import { CircleDot, Layers, RotateCcw, Terminal, UserRound, WifiOff } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { methodTone, statusTone } from '../components/exchange-look'
import { NoteBody } from '../components/note'
import { Problem } from '../components/notice'
import { useSession } from '../components/session'
import { Badge, Button, buttonClass, cn } from '../components/ui'
import { type CapsuleRow, useGlance, usePatchCapsule } from '../lib/api'
import { useDebounced } from '../lib/debounce'
import { duration, relativeTime } from '../lib/format'

/** What went wrong in the session under the cursor, so most of a triage needs no other page. */
export function Preview({ capsule }: { capsule: CapsuleRow }) {
  const { user } = useSession()
  const patch = usePatchCapsule(capsule.id)
  // Held down, the arrow keys pass over sessions nobody is looking at.
  const settled = useDebounced(capsule.id, 150)
  const glance = useGlance(settled)
  // Until it settles, the answer is about the session before this one.
  const data = settled === capsule.id ? glance.data : undefined
  const { error } = glance
  const mine = capsule.assigneeId === user.id
  const quiet = data && !data.causes.length && !data.failed.length && !data.errors.length && !data.marks.length

  return (
    <aside aria-label="Preview" className="flex min-h-0 flex-col border-l border-line bg-surface">
      <div className="grid min-h-0 flex-1 auto-rows-max grid-shrink content-start gap-5 overflow-y-auto p-5">
        <header className="grid gap-2">
          <h2 className="text-lg leading-snug font-semibold text-balance break-words" dir="auto">
            {capsule.title}
          </h2>
          <p className="text-xs leading-relaxed muted">
            {[
              capsule.reporter || 'Anonymous',
              capsule.deployment && environmentLabels[capsule.deployment],
              capsule.environment.build,
              relativeTime(capsule.createdAt),
              duration(capsule.durationMs),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <p className="flex flex-wrap gap-1.5">
            <Badge tone={capsule.severity}>{severityLabels[capsule.severity]}</Badge>
            <Badge tone={capsule.status}>{statusLabels[capsule.status]}</Badge>
          </p>
        </header>

        {data?.fixed ? (
          <p className="flex gap-2.5 text-xs leading-relaxed text-warning">
            <RotateCcw className="mt-0.5 size-3.5 shrink-0" />
            <span>
              {data.fixed.by || 'Somebody'} marked this bug fixed {relativeTime(data.fixed.at)}.{' '}
              {data.fixed.sameBuild ? 'This build is from before the fix.' : 'It is back.'}
            </span>
          </p>
        ) : null}

        {capsule.note ? <NoteBody note={capsule.note} className="max-h-36 overflow-y-auto" /> : null}

        {data?.shot ? (
          <img
            src={data.shot}
            alt="What the reporter saw"
            className="max-h-56 w-full rounded-[var(--radius-control)] border border-line object-cover object-top"
          />
        ) : null}

        {data?.expected || data?.actual ? (
          <dl className="grid gap-2 text-sm">
            {data.expected ? <Said term="Expected" words={data.expected} /> : null}
            {data.actual ? <Said term="Instead" words={data.actual} /> : null}
          </dl>
        ) : null}

        <section className="grid grid-shrink gap-1">
          <h3 className="text-xs font-medium muted">What went wrong</h3>
          <Problem error={error} />
          {data ? (
            <ul className="grid grid-shrink divide-y divide-line border-y border-line text-xs">
              {data.causes.map(cause => (
                <li key={cause} className="bg-accent-wash px-2.5 py-2 leading-relaxed break-words">
                  {cause}
                </li>
              ))}
              {data.failed.map(call => (
                <li key={call.id}>
                  <Link
                    to={`/c/${capsule.id}?req=${encodeURIComponent(call.id)}`}
                    className="flex items-center gap-2.5 py-2 font-mono transition-colors hover:text-accent"
                  >
                    <span className={cn('shrink-0', methodTone(call.method))}>{call.method}</span>
                    <span className="min-w-0 flex-1 truncate">{call.path}</span>
                    {call.failed ? (
                      <WifiOff className="size-3.5 shrink-0 text-danger" aria-label="No answer" />
                    ) : (
                      <span className={cn('shrink-0', statusTone(call))}>{call.status}</span>
                    )}
                  </Link>
                </li>
              ))}
              {data.errors.map(line => (
                <Line key={line} icon={<Terminal className="size-3.5 text-danger" />} mono>
                  <span className="text-danger">{line}</span>
                </Line>
              ))}
              {data.marks.map(line => (
                <Line key={line} icon={<CircleDot className="size-3.5 text-[var(--mark-ink)]" />}>
                  {line}
                </Line>
              ))}
              {quiet ? <li className="py-2 muted">No failed request and no error. It is in the video.</li> : null}
            </ul>
          ) : error ? null : (
            <div className="h-24 animate-pulse rounded-[var(--radius-control)] bg-sunken" />
          )}
        </section>

        {capsule.cluster > 1 && capsule.signature ? (
          <p className="flex gap-2.5 text-xs leading-relaxed">
            <Layers className="mt-0.5 size-3.5 shrink-0 muted" />
            <span>
              {capsule.cluster - 1} other session{capsule.cluster === 2 ? '' : 's'} failed the same way.{' '}
              <Link to={`/?signature=${encodeURIComponent(capsule.signature)}`} className="text-accent hover:underline">
                Show {capsule.cluster === 2 ? 'both' : 'them'}
              </Link>
            </span>
          </p>
        ) : null}
      </div>
      <Problem error={patch.error} className="px-5 pb-2" />
      <footer className="flex gap-2 border-t border-line p-4">
        <Link to={`/c/${capsule.id}`} className={buttonClass({ variant: 'primary', className: 'flex-1' })}>
          Open session
        </Link>
        <Button
          loading={patch.isPending}
          onClick={() => patch.mutate({ assigneeId: mine ? null : user.id })}
          title={mine ? 'Give it back' : 'Make it yours'}
        >
          {patch.isPending ? null : <UserRound className="size-3.5" />}
          {mine ? 'Yours' : 'Assign to me'}
        </Button>
      </footer>
    </aside>
  )
}

const Said = ({ term, words }: { term: string; words: string }) => (
  <div>
    <dt className="text-xs muted">{term}</dt>
    <dd className="line-clamp-3 break-words" dir="auto">
      {words}
    </dd>
  </div>
)

const Line = ({ icon, mono, children }: { icon: ReactNode; mono?: boolean; children: ReactNode }) => (
  <li className="flex gap-2.5 py-2">
    <span className="mt-px shrink-0">{icon}</span>
    <span className={cn('line-clamp-2 min-w-0 break-words', mono && 'font-mono')} dir="auto">
      {children}
    </span>
  </li>
)
