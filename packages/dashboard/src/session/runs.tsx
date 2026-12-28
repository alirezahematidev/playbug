import { type StormKind, stormLabels, stormRuns, stormVerdicts, type StormVerdict } from '@playbug/core'
import { CircleCheck, CircleHelp, CircleX, CloudLightning, Loader2, Wand2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Problem } from '../components/notice'
import { Button, cn, CopyButton } from '../components/ui'
import { type Runs, usePatchCapsule, useRuns } from '../lib/api'
import { relativeTime } from '../lib/format'
import { useOpenSession } from './context'

type Walk = Runs['walks'][number]
type Storm = Runs['storms'][number]

const looks = {
  fixed: { icon: CircleCheck, tone: 'text-leaf', card: 'border-leaf/40 bg-leaf-wash', title: 'The bug is gone' },
  broken: { icon: CircleX, tone: 'text-danger', card: 'border-danger/40 bg-danger-wash', title: 'It still happens' },
  unsure: { icon: CircleHelp, tone: 'text-warning', card: 'border-warning/40 bg-warning-wash', title: 'Not sure' },
}

/** A page nobody has heard from for this long was closed, or is not running Playbug. */
const SILENT_MS = 60_000

/** What came back from the last walk and the last storm. `asked` is the link that was opened just now. */
export function RunResults({ asked }: { asked: string | null }) {
  const { capsule } = useOpenSession()
  const { data, error } = useRuns(capsule.id, Boolean(asked))
  const walk = data?.walks[0]
  const storm = data?.storms[0]
  if (error) return <Problem error={error} />
  if (!walk && !storm) return null
  // The one that was asked for last is the one somebody is waiting for.
  const stormFirst = (storm?.createdAt ?? 0) > (walk?.createdAt ?? 0)
  const walked = walk ? <WalkResult walk={walk} waiting={walk.id === asked} /> : null
  return (
    <div className="grid grid-shrink gap-3" aria-live="polite">
      {stormFirst ? null : walked}
      {storm ? <StormResult storm={storm} waiting={storm.id === asked} /> : null}
      {stormFirst ? walked : null}
    </div>
  )
}

const quiet = (since: number) => Date.now() - since > SILENT_MS

function WalkResult({ walk, waiting }: { walk: Walk; waiting: boolean }) {
  const { capsule } = useOpenSession()
  const patch = usePatchCapsule(capsule.id)
  const { result } = walk
  if (!result) {
    if (!waiting) return null
    return (
      <p className="flex items-center gap-2 rounded-[var(--radius-card)] border border-line bg-sunken px-3 py-2.5 text-xs">
        {quiet(walk.createdAt) ? (
          'Your app has not answered. Check that it opened, and that Playbug runs on that address.'
        ) : (
          <>
            <Loader2 className="size-3.5 shrink-0 animate-spin text-accent" />
            Walking through the steps in your app. What happens shows up here.
          </>
        )}
      </p>
    )
  }
  const { icon: Icon, tone, card, title } = looks[result.verdict]
  const done = ['fixed', 'verified'].includes(capsule.status)
  return (
    <section
      aria-label="The last walk"
      className={cn('grid grid-shrink gap-2 rounded-[var(--radius-card)] border px-3.5 py-3', card)}
    >
      <div className="flex items-start gap-2.5">
        <Icon className={cn('mt-0.5 size-4.5 shrink-0', tone)} />
        <div className="grid min-w-0 gap-0.5">
          <p className={cn('text-sm font-semibold', tone)}>{title}</p>
          <p className="text-xs leading-relaxed break-words">{result.why}</p>
          <p className="text-2xs muted">
            {walk.by || 'Somebody'} walked it on <span className="font-mono">{result.origin || 'their app'}</span>{' '}
            {relativeTime(result.at)}: {result.seen.steps} steps, {result.seen.served} recorded answers
            {walk.edited ? `, ${walk.edited} of them edited` : ''}.
          </p>
        </div>
      </div>
      {result.seen.missed.length ? (
        <p className="text-2xs muted">Not found on the page: {result.seen.missed.slice(0, 4).join(', ')}</p>
      ) : null}
      {result.verdict === 'fixed' && !done && !walk.edited ? (
        <div>
          <Button size="sm" loading={patch.isPending} onClick={() => patch.mutate({ status: 'fixed' })}>
            Mark as fixed
          </Button>
        </div>
      ) : null}
      <Problem error={patch.error} />
    </section>
  )
}

const kinds: StormKind[] = ['error', 'empty', 'null', 'gone']
const cells: Record<StormVerdict, string> = {
  held: 'border-leaf/40 bg-leaf-wash text-leaf',
  broke: 'border-danger bg-danger-wash text-danger',
  blank: 'border-danger bg-danger text-canvas',
  stuck: 'border-warning/60 bg-warning-wash text-warning',
}
const signs: Record<StormVerdict, string> = { held: '✓', broke: '!', blank: '✕', stuck: '–' }

function StormResult({ storm, waiting }: { storm: Storm; waiting: boolean }) {
  const { capsule, edit, discardEdits } = useOpenSession()
  const [chosen, setChosen] = useState<number | null>(null)
  const planned = useMemo(() => stormRuns(capsule), [capsule])
  const done = storm.runs.filter(run => run.verdict).length
  const bad = storm.runs.filter(run => run.verdict && run.verdict !== 'held').length
  const endpoints = [...new Set(storm.runs.map(run => run.endpoint).filter(Boolean))]
  const over = done === storm.runs.length
  const run = chosen === null ? undefined : storm.runs[chosen]
  const changes = chosen === null ? undefined : planned[chosen]?.changes
  if (!done && !waiting) return null

  return (
    <section
      aria-label="The last storm"
      className="grid grid-shrink gap-3 rounded-[var(--radius-card)] border border-line bg-sunken px-3.5 py-3"
    >
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <CloudLightning className="size-4 text-accent" />
        <p className="text-sm font-semibold">
          {!over
            ? `Run ${done + 1} of ${storm.runs.length}`
            : bad
              ? `${bad} of ${done} broke the page`
              : 'Nothing broke the page'}
        </p>
        <p className="text-2xs muted">
          {over || !quiet(storm.heardAt)
            ? `${storm.by || 'Somebody'}, ${relativeTime(storm.createdAt)}${storm.origin ? `, on ${storm.origin}` : ''}`
            : 'The page stopped answering. It was closed, or this run froze it.'}
        </p>
        {over || quiet(storm.heardAt) ? null : <Loader2 className="ml-auto size-3.5 animate-spin subtle" />}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-separate border-spacing-y-1 text-xs">
          <thead>
            <tr className="text-left text-2xs muted">
              <th className="font-medium">Endpoint</th>
              {kinds.map(kind => (
                <th key={kind} className="px-1.5 font-medium whitespace-nowrap">
                  {stormLabels[kind]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {endpoints.map(endpoint => (
              <tr key={endpoint}>
                <th scope="row" className="max-w-44 truncate pr-2 text-left font-mono font-normal" data-cut={endpoint}>
                  {endpoint}
                </th>
                {kinds.map(kind => (
                  <td key={kind} className="px-1.5">
                    <span className="flex gap-1">
                      {storm.runs.map((entry, index) =>
                        entry.endpoint === endpoint && entry.kind === kind ? (
                          <button
                            key={`${entry.kind} ${entry.path ?? ''}`}
                            type="button"
                            disabled={!entry.verdict}
                            aria-pressed={chosen === index}
                            aria-label={`${entry.path ? `${entry.path} is null` : stormLabels[kind]}: ${entry.verdict ? stormVerdicts[entry.verdict] : 'not yet'}`}
                            data-tip={`${entry.path ? `${entry.path} is null` : stormLabels[kind]}: ${entry.verdict ? stormVerdicts[entry.verdict].toLowerCase() : 'not yet'}`}
                            onClick={() => setChosen(chosen === index ? null : index)}
                            className={cn(
                              'grid size-6 place-items-center rounded-md border text-2xs font-bold transition-[background-color,box-shadow]',
                              entry.verdict ? cells[entry.verdict] : 'border-line border-dashed',
                              !entry.verdict && index === done && !over && 'animate-pulse border-accent',
                              chosen === index && 'ring-2 ring-accent',
                            )}
                          >
                            {entry.verdict ? signs[entry.verdict] : ''}
                          </button>
                        ) : null,
                      )}
                    </span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {run?.verdict ? (
        <div className="grid grid-shrink gap-2 border-t border-line pt-2.5">
          <p className="text-xs">
            <span className="font-medium">{stormVerdicts[run.verdict]}</span> when{' '}
            <span className="font-mono">
              {run.path ? `${run.path} is null` : `${run.endpoint} is “${stormLabels[run.kind].toLowerCase()}”`}
            </span>
          </p>
          <p dir="auto" className="font-mono text-2xs break-words muted">
            {run.why}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              data-tip="The next replay opens your app with exactly this answer, so you can debug it"
              onClick={() => {
                discardEdits()
                for (const change of changes ?? []) edit(change.exchangeId, change)
              }}
            >
              <Wand2 className="size-3.5" />
              Use this answer in my replay
            </Button>
            {run.why ? <CopyButton value={`${run.endpoint}${run.path ? ` ${run.path}` : ''}: ${run.why}`} /> : null}
          </div>
        </div>
      ) : over && bad ? (
        <p className="text-2xs muted">Press a square to see what happened, and to open your app with that answer.</p>
      ) : null}
    </section>
  )
}
