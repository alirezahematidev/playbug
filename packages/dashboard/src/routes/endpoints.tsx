import { type ApiChange, type JsonType, type Known, learnedType, sayChange } from '@playbug/core'
import { Braces, CircleDot, MinusCircle, PlusCircle, Search, ServerOff, Shuffle } from 'lucide-react'
import { useDeferredValue, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { Code } from '../components/code'
import { methodTone } from '../components/exchange-look'
import { ProjectSelect } from '../components/project-select'
import { Badge, Button, buttonClass, Card, cn, CopyButton, Empty, SearchField, Spinner } from '../components/ui'
import { messageOf, type Shapes, useEndpoint, useShapes } from '../lib/api'
import { relativeTime } from '../lib/format'
import { useChosenProject } from '../lib/projects'

type Listed = Shapes['endpoints'][number]
const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`

const kinds: Record<ApiChange['kind'], { icon: typeof PlusCircle; tone: string; label: string }> = {
  new: { icon: PlusCircle, tone: 'text-leaf', label: 'New field' },
  type: { icon: Shuffle, tone: 'text-warning', label: 'Another type' },
  gone: { icon: MinusCircle, tone: 'text-danger', label: 'Gone' },
}

/**
 * The API as it really answers, learned from the sessions people recorded. No schema to
 * write and none to go out of date: what a field was, how often it was there, and the build
 * it changed in.
 */
export function Endpoints() {
  const { projects, project, choose } = useChosenProject()
  const [params, setParams] = useSearchParams()
  const { data, error, isFetching, refetch } = useShapes(project?.id)
  const text = params.get('q') ?? ''
  const wanted = useDeferredValue(text.trim().toLowerCase())
  const shown = useMemo(
    () => (data?.endpoints ?? []).filter(entry => entry.endpoint.toLowerCase().includes(wanted)),
    [data, wanted],
  )
  const asked = params.get('e')
  const chosen =
    data?.endpoints.find(
      entry => entry.endpoint === asked && (!params.get('project') || entry.projectId === params.get('project')),
    ) ?? data?.endpoints.find(entry => entry.endpoint === asked)
  const open = (entry: Pick<Listed, 'endpoint' | 'projectId'> | null) =>
    setParams(current => {
      const next = new URLSearchParams(current)
      for (const name of ['e', 'project']) next.delete(name)
      if (entry) {
        next.set('e', entry.endpoint)
        next.set('project', entry.projectId)
      }
      return next
    })

  return (
    <div className="mx-auto grid max-w-7xl grid-shrink gap-5 p-4 sm:p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <h1 className="text-xl font-semibold">API</h1>
          <p className="max-w-2xl text-sm muted">
            What every endpoint answers with, learned from recorded sessions. Names and types only, never a value.
          </p>
        </div>
        <ProjectSelect projects={projects} value={project?.id} onChange={choose} className="w-40" />
      </header>

      {!data ? (
        error ? (
          <Card>
            <Empty
              icon={<ServerOff className="size-5" />}
              title="The endpoints did not load"
              body={messageOf(error)}
              action={
                <Button loading={isFetching} onClick={() => void refetch()}>
                  Try again
                </Button>
              }
            />
          </Card>
        ) : (
          <Spinner />
        )
      ) : !data.endpoints.length ? (
        <Card>
          <Empty
            icon={<Braces className="size-5" />}
            title="Nothing learned yet"
            body="Record a session while the page makes its requests. Every JSON answer in it teaches Playbug one more shape, and after a few it can say what is unusual."
          />
        </Card>
      ) : (
        <>
          {data.changes.length && !asked ? <Changed changes={data.changes} onOpen={open} /> : null}
          <div className="grid grid-shrink items-start gap-5 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
            <Card className={cn('overflow-hidden', chosen && 'hidden lg:block')}>
              <div className="border-b border-line p-2.5">
                <SearchField
                  value={text}
                  onChange={next =>
                    setParams(
                      current => {
                        const search = new URLSearchParams(current)
                        if (next) search.set('q', next)
                        else search.delete('q')
                        return search
                      },
                      { replace: true },
                    )
                  }
                  placeholder="Find an endpoint"
                  label="Find an endpoint"
                />
              </div>
              <ul className="max-h-[65dvh] overflow-y-auto py-1">
                {shown.map(entry => (
                  <li key={`${entry.projectId} ${entry.endpoint}`}>
                    <button
                      type="button"
                      aria-current={entry === chosen}
                      onClick={() => open(entry)}
                      className={cn(
                        'grid w-full grid-shrink gap-0.5 px-3 py-2 text-left transition-colors hover:bg-hover',
                        entry === chosen && 'bg-accent-wash hover:bg-accent-wash',
                      )}
                    >
                      <Endpoint name={entry.endpoint} />
                      <span className="flex items-center gap-1.5 text-2xs muted">
                        {count(entry.sessions, 'session')} · {count(entry.fields, 'field')}
                        {entry.changes ? (
                          <span className="text-warning">· {count(entry.changes, 'change')}</span>
                        ) : null}
                      </span>
                    </button>
                  </li>
                ))}
                {shown.length ? null : (
                  <li className="grid place-items-center gap-2 px-4 py-10 text-center text-xs muted">
                    <Search className="size-4" />
                    No endpoint has “{text}” in it.
                  </li>
                )}
              </ul>
            </Card>
            {chosen ? (
              <Detail key={`${chosen.projectId} ${chosen.endpoint}`} entry={chosen} onBack={() => open(null)} />
            ) : (
              <Card className="hidden lg:block">
                <Empty
                  icon={<Braces className="size-5" />}
                  title={asked ? 'Not seen in this project' : 'Pick an endpoint'}
                  body="Its TypeScript type, how often each field was there, and what changed."
                />
              </Card>
            )}
          </div>
        </>
      )}
    </div>
  )
}

function Endpoint({ name, className }: { name: string; className?: string }) {
  const [method, ...path] = name.split(' ')
  return (
    <span className={cn('min-w-0 truncate font-mono text-xs', className)} data-cut={name}>
      <span className={cn('font-semibold', methodTone(method ?? ''))}>{method}</span> {path.join(' ')}
    </span>
  )
}

/** What an API did differently from how it always was. The first thing to read after a release. */
function Changed({
  changes,
  onOpen,
}: {
  changes: Shapes['changes']
  onOpen: (entry: { endpoint: string; projectId: string }) => void
}) {
  const [all, setAll] = useState(false)
  return (
    <section aria-label="What changed" className="grid grid-shrink gap-2">
      <h2 className="eyebrow">Changed lately</h2>
      <ul className="grid grid-shrink gap-2 md:grid-cols-2 xl:grid-cols-3">
        {changes.slice(0, all ? undefined : 6).map(change => {
          const { icon: Icon, tone } = kinds[change.kind]
          return (
            <li key={`${change.projectId} ${change.endpoint} ${change.path} ${change.kind} ${change.type}`}>
              <button
                type="button"
                onClick={() => onOpen(change)}
                className="grid h-full w-full grid-shrink content-start gap-1 rounded-[var(--radius-card)] border border-line bg-surface px-3.5 py-2.5 text-left shadow-lift transition-colors hover:border-line-strong"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Icon className={cn('size-3.5 shrink-0', tone)} />
                  <Endpoint name={change.endpoint} />
                </span>
                <span className="text-xs leading-relaxed break-words">{sayChange(change)}</span>
                <span className="text-2xs muted">
                  {change.build ? `Build ${change.build}, ` : ''}
                  {relativeTime(change.at)}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
      {changes.length > 6 ? (
        <Button size="sm" variant="ghost" className="w-fit" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${changes.length}`}
        </Button>
      ) : null}
    </section>
  )
}

/** `GET /api/cart-items/:id` answers with a `CartItems`. */
const typeName = (endpoint: string): string => {
  const words = endpoint.split('/').filter(part => /^[a-z][a-z_-]*$/i.test(part))
  const name = (words.at(-1) ?? '').replace(/(?:^|[-_]+)(\w)/g, (_, letter: string) => letter.toUpperCase())
  return /^[A-Z]\w*$/.test(name) ? name : 'Response'
}

function Detail({ entry, onBack }: { entry: Listed; onBack: () => void }) {
  const { data, error } = useEndpoint(entry.projectId, entry.endpoint)
  const code = useMemo(() => (data ? learnedType(data.fields, typeName(entry.endpoint)) : ''), [data, entry.endpoint])
  const path = entry.endpoint.split(' ')[1] ?? ''
  return (
    <div className="grid grid-shrink gap-4">
      <Card className="grid grid-shrink gap-3 p-4">
        <div className="flex flex-wrap items-start gap-2">
          <div className="grid min-w-48 flex-1 gap-1">
            <Endpoint name={entry.endpoint} className="text-sm whitespace-normal break-all" />
            <p className="text-xs muted">
              Seen in {count(entry.sessions, 'session')}, last {relativeTime(entry.lastAt)}.
            </p>
          </div>
          <Button size="sm" className="lg:hidden" onClick={onBack}>
            All endpoints
          </Button>
          <Link
            // The part before an id: recorded traffic is searched by its path.
            to={`/?view=all&q=${encodeURIComponent(path.split('/:')[0] ?? path)}`}
            className={buttonClass({ size: 'sm' })}
          >
            Sessions that call it
          </Link>
          {code ? <CopyButton value={code} label="Copy the type" variant="default" /> : null}
        </div>
        {error ? (
          <p className="text-xs text-danger">{messageOf(error)}</p>
        ) : data ? (
          <Code code={code} lang="typescript" maxHeight="26rem" copy={false} />
        ) : (
          <Spinner />
        )}
      </Card>
      {data?.changes.length ? (
        <Card className="grid grid-shrink gap-2.5 p-4">
          <h2 className="eyebrow">What changed</h2>
          <ul className="grid grid-shrink gap-2.5">
            {data.changes.map(change => {
              const { icon: Icon, tone, label } = kinds[change.kind]
              return (
                <li key={`${change.path} ${change.kind} ${change.type}`} className="flex items-start gap-2.5 text-xs">
                  <Icon className={cn('mt-0.5 size-3.5 shrink-0', tone)} aria-label={label} />
                  <span className="grid min-w-0 gap-0.5">
                    <span className="break-words">{sayChange(change)}</span>
                    <span className="text-2xs muted">
                      {change.build ? `Build ${change.build}, ` : ''}
                      {relativeTime(change.at)}
                      {change.id ? (
                        <>
                          {' · '}
                          <Link to={`/c/${change.id}`} className="text-accent hover:underline">
                            the first session with it
                          </Link>
                        </>
                      ) : null}
                    </span>
                  </span>
                </li>
              )
            })}
          </ul>
        </Card>
      ) : null}
      {data ? <Fields fields={data.fields} total={entry.sessions} /> : null}
    </div>
  )
}

const tones: Record<JsonType, string> = {
  string: 'text-leaf',
  number: 'text-info',
  boolean: 'text-warning',
  null: 'text-danger',
  array: 'muted',
  object: 'muted',
}

/** Each field with how often it was there and what it was. A bar short of the end is an `?` somebody forgot. */
function Fields({ fields, total }: { fields: Known[]; total: number }) {
  const rows = useMemo(
    () =>
      fields
        .filter(field => field.type === 'any' && field.path !== '')
        .map(field => ({
          path: field.path,
          sessions: field.sessions,
          types: fields.filter(other => other.path === field.path && other.type !== 'any'),
        })),
    [fields],
  )
  if (!rows.length) return null
  return (
    <Card className="overflow-hidden">
      <h2 className="border-b border-line px-4 py-3 eyebrow">Fields</h2>
      <ul className="divide-y divide-line">
        {rows.map(row => (
          <li key={row.path} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-xs">
            <span className="min-w-0 flex-1 basis-48 truncate font-mono" data-cut={row.path}>
              {row.path}
            </span>
            <span className="flex flex-wrap items-center gap-1.5">
              {row.types.map(type => (
                <span key={type.type} className={cn('font-mono', tones[type.type as JsonType])}>
                  {type.type}
                  {row.types.length > 1 ? <span className="ml-0.5 text-2xs subtle">×{type.sessions}</span> : null}
                </span>
              ))}
              {row.types.some(type => type.type === 'null') && row.types.length > 1 ? (
                <Badge tone="major">
                  <CircleDot className="size-2.5" />
                  Can be null
                </Badge>
              ) : null}
            </span>
            <span
              className="flex w-28 shrink-0 items-center gap-2"
              data-tip={`In ${row.sessions} of the ${total} sessions that called it`}
            >
              <span className="h-1 flex-1 overflow-hidden rounded-full bg-sunken">
                <span
                  className="block h-full rounded-full bg-gradient-to-r from-accent to-glow"
                  style={{ width: `${Math.min(100, (row.sessions / Math.max(1, total)) * 100)}%` }}
                />
              </span>
              <span className="w-8 text-right text-2xs tabular-nums muted">
                {Math.round((row.sessions / Math.max(1, total)) * 100)}%
              </span>
            </span>
          </li>
        ))}
      </ul>
    </Card>
  )
}
