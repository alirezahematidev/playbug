import {
  answersFrom,
  bodySize,
  brief,
  broke,
  diffJson,
  endpointOf,
  type Exchange,
  type JsonChange,
  parseJson,
  toCurl,
  toFetch,
  toHar,
  toTypeScript,
} from '@playbug/core'
import { Check, ChevronDown, Copy, Crosshair, Lightbulb, Pencil } from 'lucide-react'
import { type ReactNode, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { copyText } from '../lib/clipboard'
import { bytes, duration, prettyJson } from '../lib/format'
import { readable } from '../lib/network-query'
import { describeSteps, stepBefore, stepText } from '../lib/timeline'
import { useOpenSession } from '../session/context'
import { clock, usePlayback } from '../session/playback'
import { Code } from './code'
import { EditAnswer } from './edit-answer'
import { headerOf, methodTone, statusLine, statusTone } from './exchange-look'
import { JsonTree } from './json-tree'
import { Notice } from './notice'
import { Badge, Button, CopyButton, cn, DropdownMenu, Select } from './ui'

/** Query string, decoded: `?q=%D8%AA…` is Persian nobody can read in that form. */
export function queryParams(url: string): [string, string][] {
  try {
    return [...new URL(url).searchParams.entries()]
  } catch {
    return []
  }
}

/** A form body as pairs, when that is what it is. */
function formPairs(body: string, contentType?: string): [string, string][] | null {
  if (!contentType?.includes('application/x-www-form-urlencoded')) return null
  try {
    return [...new URLSearchParams(body).entries()]
  } catch {
    return null
  }
}

type View = 'response' | 'sent' | 'headers' | 'compare' | 'type' | 'edit'

/** `GET /api/cart-items/:id` answers with a `CartItems`. */
const typeName = (endpoint: string): string => {
  const word = endpoint
    .split('/')
    .filter(part => /^[a-z][\w-]*$/i.test(part))
    .at(-1)
  const name = (word ?? 'Response').replace(/(?:^|[-_]+)(\w)/g, (_, letter: string) => letter.toUpperCase())
  return /^[A-Z]/.test(name) ? name : 'Response'
}

/**
 * One recorded request: what it was, what came back, and what is odd about it.
 *
 * The same thing wherever a request is opened, so a failing call reads the same from the
 * list, from a step and from a console error.
 */
export function ExchangeDetail({
  exchange,
  reveal,
  actions,
}: {
  exchange: Exchange
  reveal?: string
  actions?: ReactNode
}) {
  const { capsule, causes, edits } = useOpenSession()
  const playback = usePlayback()
  const params = useMemo(() => queryParams(exchange.url), [exchange.url])
  const endpoint = endpointOf(exchange)
  const others = useMemo(
    () => capsule.exchanges.filter(other => other !== exchange && endpointOf(other) === endpoint),
    [capsule.exchanges, exchange, endpoint],
  )
  const after = useMemo(() => stepBefore(describeSteps(capsule.actions), exchange.t), [capsule.actions, exchange.t])
  const cause = causes.find(entry => entry.exchangeId === exchange.id)
  const edited = edits.get(exchange.id)
  const hasSent = Boolean(exchange.reqBody) || params.length > 0

  const [view, setView] = useState<View>('response')
  const [field, setField] = useState(reveal ?? cause?.path)
  const [against, setAgainst] = useState<string | undefined>(cause?.goodId)
  useEffect(() => {
    if (reveal === undefined) return
    setField(reveal)
    setView('response')
  }, [reveal])

  const tabs: { id: View; label: string; count?: number; hide?: boolean }[] = [
    { id: 'response', label: 'Response' },
    { id: 'sent', label: 'Sent', hide: !hasSent },
    {
      id: 'headers',
      label: 'Headers',
      count: Object.keys(exchange.reqHeaders).length + Object.keys(exchange.resHeaders).length,
    },
    { id: 'compare', label: 'Compare', count: others.length, hide: !others.length },
    { id: 'type', label: 'Type', hide: parseJson(exchange.resBody) === undefined },
    { id: 'edit', label: edited ? 'Edited' : 'Edit' },
  ]

  return (
    <div className="grid min-w-0 grid-shrink content-start gap-3">
      <div className="flex min-w-0 items-start gap-2">
        <p className="min-w-0 flex-1 font-mono text-sm leading-snug break-all">
          <span className={cn('font-semibold', methodTone(exchange.method))}>{exchange.method}</span>{' '}
          <Address url={exchange.url} />
        </p>
        {actions}
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs muted">
        <span className={cn('font-mono font-semibold', statusTone(exchange))}>{statusLine(exchange)}</span>
        <span className="font-mono tabular-nums">{duration(exchange.duration)}</span>
        <span className="font-mono tabular-nums">{sizeOf(exchange)}</span>
        {exchange.initiator === 'xhr' ? <span>XMLHttpRequest</span> : null}
        {exchange.truncated ? <Badge tone="major">Body too large to record</Badge> : null}
        {edited ? <Badge tone="accent">Edited for replay</Badge> : null}
        {after ? (
          <span className="min-w-0 truncate" dir="auto" data-cut={stepText(after)}>
            After: {stepText(after)}
          </span>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {playback ? (
          <Button size="sm" onClick={() => playback.seek(exchange.t, false)}>
            <Crosshair className="size-3.5" />
            Show {clock(exchange.t)}
          </Button>
        ) : null}
        <CopyMenu exchange={exchange} />
        <Button size="sm" onClick={() => setView('edit')}>
          <Pencil className="size-3.5" />
          Edit and replay
        </Button>
      </div>

      {cause ? (
        <Notice tone="warning">
          <span className="flex gap-2">
            <Lightbulb className="mt-0.5 size-3.5 shrink-0 text-warning" />
            <span className="grid gap-1.5">
              <span className="text-sm">{cause.text}</span>
              <span className="flex flex-wrap gap-1.5">
                {cause.path === undefined ? null : (
                  <Button
                    size="sm"
                    onClick={() => {
                      setView('response')
                      // Asked for twice, it is shown twice: it may have been scrolled away from.
                      setField(undefined)
                      requestAnimationFrame(() => setField(cause.path))
                    }}
                  >
                    Show the field
                  </Button>
                )}
                {cause.goodId ? (
                  <Button
                    size="sm"
                    onClick={() => {
                      setAgainst(cause.goodId)
                      setView('compare')
                    }}
                  >
                    Compare with when it worked
                  </Button>
                ) : null}
              </span>
            </span>
          </span>
        </Notice>
      ) : null}

      <div role="tablist" aria-label="Request" className="no-scrollbar flex gap-4 overflow-x-auto border-b border-line">
        {tabs
          .filter(tab => !tab.hide)
          .map(tab => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={view === tab.id}
              onClick={() => setView(tab.id)}
              className={cn(
                '-mb-px border-b-2 pb-2 text-xs whitespace-nowrap transition-colors',
                view === tab.id ? 'border-accent font-medium text-fg' : 'border-transparent muted hover:text-fg',
              )}
            >
              {tab.label}
              {tab.count ? <span className="ml-1 text-2xs tabular-nums subtle">{tab.count}</span> : null}
            </button>
          ))}
      </div>

      {view === 'response' ? <ResponseView exchange={exchange} reveal={field} /> : null}
      {view === 'sent' ? <SentView exchange={exchange} params={params} /> : null}
      {view === 'headers' ? <HeadersView exchange={exchange} /> : null}
      {view === 'compare' ? (
        <CompareView exchange={exchange} others={others} against={against} onAgainst={setAgainst} />
      ) : null}
      {view === 'type' ? <TypeView exchange={exchange} /> : null}
      {view === 'edit' ? <EditAnswer key={exchange.id} exchange={exchange} /> : null}
    </div>
  )
}

const sizeOf = (exchange: Exchange): string => {
  const said = headerOf(exchange.resHeaders, 'content-length')
  return exchange.resBody ? bytes(bodySize(exchange.resBody)) : said ? bytes(Number(said)) : 'no body'
}

/** The path is what is read; the host and the query are there when they are wanted. */
export function Address({ url }: { url: string }) {
  const parsed = URL.parse(url)
  if (!parsed) return url
  return (
    <>
      <span className="subtle">{parsed.host}</span>
      {readable(parsed.pathname)}
      <span className="muted">{readable(parsed.search)}</span>
    </>
  )
}

function CopyMenu({ exchange }: { exchange: Exchange }) {
  const { capsule } = useOpenSession()
  const [copied, setCopied] = useState<string | null>(null)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(null), 1800)
    return () => clearTimeout(timer)
  }, [copied])
  const copy = (name: string, text: () => string) => ({
    label: name,
    onSelect: () =>
      void copyText(text()).then(
        () => setCopied(`Copied ${name}`),
        (error: unknown) => {
          console.warn('[playbug] the browser refused the copy:', error)
          setCopied('Could not copy')
        },
      ),
  })
  return (
    <DropdownMenu
      align="start"
      trigger={
        <Button size="sm">
          {copied ? <Check className="size-3.5 text-leaf" /> : <Copy className="size-3.5" />}
          <span aria-live="polite">{copied ?? 'Copy'}</span>
          <ChevronDown className="size-3 subtle" />
        </Button>
      }
      items={[
        { ...copy('cURL', () => toCurl(exchange)), hint: 'Runs in a terminal' },
        { ...copy('fetch', () => toFetch(exchange)), hint: 'Runs in the browser console, with your own cookies' },
        'separator',
        copy('Response', () => prettyJson(exchange.resBody).code),
        copy('Address', () => exchange.url),
        copy('Link to this request', () => {
          const link = new URL(location.href)
          link.search = `?tab=network&req=${encodeURIComponent(exchange.id)}`
          return link.href
        }),
        {
          ...copy('HAR', () => JSON.stringify(toHar({ ...capsule, exchanges: [exchange] }), null, 2)),
          hint: 'Opens in any browser’s network tab',
        },
      ]}
    />
  )
}

/** JSON as a tree, anything else as it came. */
function Body({ text, reveal }: { text: string; reveal?: string }) {
  const { findOnPage } = useOpenSession()
  const json = useMemo(() => parseJson(text), [text])
  const [raw, setRaw] = useState(false)
  if (json === undefined || json === null || typeof json !== 'object') {
    return <Code code={text} lang={/^\s*</.test(text) ? 'html' : 'text'} maxHeight="min(34rem, 60dvh)" />
  }
  return (
    <div className="grid grid-shrink gap-1.5">
      {raw ? (
        <Code code={prettyJson(text).code} lang="json" maxHeight="min(34rem, 60dvh)" />
      ) : (
        <JsonTree value={json} reveal={reveal} onFind={findOnPage} />
      )}
      <button
        type="button"
        onClick={() => setRaw(current => !current)}
        className="w-fit text-2xs text-accent hover:underline"
      >
        {raw ? 'Show as a tree' : 'Show as text'}
      </button>
    </div>
  )
}

function ResponseView({ exchange, reveal }: { exchange: Exchange; reveal?: string }) {
  if (exchange.failed) {
    return (
      <Notice tone="error">
        This request never got an answer. The connection was refused or dropped, the browser blocked it for CORS, the
        page cancelled it, or it was still waiting when the recording stopped.
      </Notice>
    )
  }
  if (exchange.truncated) {
    return (
      <Notice tone="warning">
        This body was larger than Playbug records, so it is not in the session. The status and headers are real. A
        replay answers it with an empty body, unless you write one under Edit.
      </Notice>
    )
  }
  if (!exchange.resBody) {
    return (
      <p className="rounded-[var(--radius-control)] border border-dashed border-line px-3 py-3 text-xs muted">
        {exchange.status === 204 || exchange.status === 304
          ? `A ${exchange.status} never has a body.`
          : 'The server sent no body.'}
      </p>
    )
  }
  return <Body text={exchange.resBody} reveal={reveal} />
}

function SentView({ exchange, params }: { exchange: Exchange; params: [string, string][] }) {
  const type = headerOf(exchange.reqHeaders, 'content-type')
  const body = exchange.reqBody ?? ''
  const pairs = useMemo(() => formPairs(body, type), [body, type])
  return (
    <div className="grid grid-shrink gap-3">
      {params.length ? (
        <div className="grid grid-shrink gap-1.5">
          <p className="eyebrow">In the address</p>
          <Pairs pairs={params} />
        </div>
      ) : null}
      {body ? (
        <div className="grid grid-shrink gap-1.5">
          <p className="flex flex-wrap items-center justify-between gap-2">
            <span className="eyebrow">Body</span>
            {type ? <span className="font-mono text-2xs muted">{type}</span> : null}
          </p>
          {pairs ? <Pairs pairs={pairs} /> : <Body text={body} />}
        </div>
      ) : null}
    </div>
  )
}

function HeadersView({ exchange }: { exchange: Exchange }) {
  const sorted = (headers: Record<string, string>) =>
    Object.entries(headers).sort(([a], [b]) => a.localeCompare(b)) as [string, string][]
  return (
    <div className="grid grid-shrink gap-3">
      <HeaderBlock title="Response" pairs={sorted(exchange.resHeaders)} />
      <HeaderBlock title="Request" pairs={sorted(exchange.reqHeaders)} />
      <p className="text-2xs leading-relaxed muted">
        These are the ones the app set. The browser adds cookies after the app lets a request go, so no recording has
        them. Credentials read «redacted»: they were taken out before the session left the browser.
      </p>
    </div>
  )
}

function HeaderBlock({ title, pairs }: { title: string; pairs: [string, string][] }) {
  return (
    <div className="grid grid-shrink gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <p className="eyebrow">
          {title} <span className="tabular-nums subtle">{pairs.length}</span>
        </p>
        {pairs.length ? <CopyButton value={pairs.map(([name, value]) => `${name}: ${value}`).join('\n')} /> : null}
      </div>
      {pairs.length ? <Pairs pairs={pairs} mono /> : <p className="text-xs muted">None were recorded.</p>}
    </div>
  )
}

function Pairs({ pairs, mono }: { pairs: [string, string][]; mono?: boolean }) {
  return (
    <dl className="overflow-hidden rounded-[var(--radius-control)] border border-line text-2xs">
      {pairs.map(([name, value], index) => (
        <div
          // oxlint-disable-next-line react/no-array-index-key -- a query string can repeat a name, and a recording never reorders.
          key={`${name}-${index}`}
          className={cn(
            'grid grid-cols-[minmax(6rem,12rem)_minmax(0,1fr)] gap-3 px-3 py-1.5',
            index > 0 && 'border-t border-line',
          )}
        >
          <dt className="truncate font-mono muted" data-cut={name}>
            {name}
          </dt>
          <dd className={cn('min-w-0 break-all', mono && 'font-mono')} dir="auto">
            {value || <span className="subtle">empty</span>}
          </dd>
        </div>
      ))}
    </dl>
  )
}

/** This answer beside another one from the same endpoint, as what changed. */
function CompareView({
  exchange,
  others,
  against,
  onAgainst,
}: {
  exchange: Exchange
  others: Exchange[]
  against?: string
  onAgainst: (id: string) => void
}) {
  // The last time it was right, or else the nearest there is.
  const usual = [...others].reverse().find(other => other.t < exchange.t && !broke(other)) ?? others[0]
  const other = others.find(entry => entry.id === against) ?? usual
  if (!other) return null
  return (
    <div className="grid grid-shrink gap-3">
      <label className="flex flex-wrap items-center gap-2 text-xs">
        <span className="muted">Compared with the one at</span>
        <Select
          size="sm"
          aria-label="Compare with"
          value={other.id}
          onChange={onAgainst}
          className="min-w-48"
          options={others.map(entry => ({
            value: entry.id,
            label: `${clock(entry.t)} · ${entry.failed ? 'no answer' : entry.status} · ${duration(entry.duration)}`,
            hint: entry.url === exchange.url ? undefined : readable(entry.url).replace(/^https?:\/\/[^/]+/, ''),
          }))}
        />
      </label>
      {other.status !== exchange.status || Boolean(other.failed) !== Boolean(exchange.failed) ? (
        <p className="font-mono text-xs">
          <span className={statusTone(other)}>{statusLine(other)}</span> <span className="subtle">then, now</span>{' '}
          <span className={statusTone(exchange)}>{statusLine(exchange)}</span>
        </p>
      ) : null}
      <Changes before={other.resBody} after={exchange.resBody} />
    </div>
  )
}

const changeWords: Record<JsonChange['kind'], { word: string; tone: string }> = {
  missing: { word: 'Gone', tone: 'text-danger' },
  null: { word: 'Now null', tone: 'text-danger' },
  type: { word: 'Another type', tone: 'text-warning' },
  added: { word: 'New', tone: 'text-leaf' },
  value: { word: 'Changed', tone: 'muted' },
}
const LOUDEST: JsonChange['kind'][] = ['missing', 'null', 'type', 'added', 'value']

export function Changes({ before, after }: { before?: string; after?: string }) {
  const [a, b] = useMemo(() => [parseJson(before), parseJson(after)], [before, after])
  const changes = useMemo(
    () =>
      a === undefined || b === undefined
        ? null
        : diffJson(a, b).sort((x, y) => LOUDEST.indexOf(x.kind) - LOUDEST.indexOf(y.kind)),
    [a, b],
  )
  if (!changes) {
    return (
      <p className="text-xs muted">
        {before === after
          ? 'The two bodies are the same.'
          : 'One of the two is not JSON, so there are no fields to compare.'}
      </p>
    )
  }
  if (!changes.length) return <p className="text-xs muted">The two bodies are the same.</p>
  return (
    <div className="overflow-x-auto rounded-[var(--radius-control)] border border-line">
      <table className="w-full text-left text-xs">
        <thead className="bg-sunken muted">
          <tr>
            <th className="px-3 py-1.5 font-medium">Field</th>
            <th className="px-3 py-1.5 font-medium">Then</th>
            <th className="px-3 py-1.5 font-medium">Now</th>
          </tr>
        </thead>
        <tbody>
          {changes.map(change => (
            <tr key={change.path} className="border-t border-line align-top">
              <td className="px-3 py-1.5">
                <span className="font-mono break-all">{change.path || 'the whole body'}</span>
                <span className={cn('block text-2xs', changeWords[change.kind].tone)}>
                  {changeWords[change.kind].word}
                </span>
              </td>
              <td className="max-w-56 px-3 py-1.5 font-mono break-words muted" dir="auto">
                {brief(change.before)}
              </td>
              <td
                className={cn('max-w-56 px-3 py-1.5 font-mono break-words', changeWords[change.kind].tone)}
                dir="auto"
              >
                {brief(change.after)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** A type written from what the server really answers, for the file somebody has open. */
function TypeView({ exchange }: { exchange: Exchange }) {
  const { capsule } = useOpenSession()
  const endpoint = endpointOf(exchange)
  const { code, from } = useMemo(() => {
    const answers = answersFrom(capsule.exchanges, endpoint)
    const own = parseJson(exchange.resBody)
    const all = answers.length ? answers : own === undefined ? [] : [own]
    return { code: toTypeScript(all, typeName(endpoint)), from: all.length }
  }, [capsule.exchanges, endpoint, exchange.resBody])
  return (
    <div className="grid grid-shrink gap-2">
      <p className="text-xs muted">
        Written from {from === 1 ? 'the one answer' : `${from} answers`} this endpoint gave in the session. A field that
        was sometimes missing is optional.{' '}
        <Link
          to={`/endpoints?${new URLSearchParams({ ...(capsule.projectId ? { project: capsule.projectId } : {}), e: endpoint })}`}
          className="text-accent hover:underline"
        >
          What every session saw it answer
        </Link>
      </p>
      <Code code={code} lang="typescript" maxHeight="min(34rem, 60dvh)" />
    </div>
  )
}

/** One request on one line. */
export function ExchangeSummary({ exchange, className }: { exchange: Exchange; className?: string }) {
  return (
    <span className={cn('flex min-w-0 items-center gap-2 font-mono text-xs', className)}>
      <span className={methodTone(exchange.method)}>{exchange.method}</span>
      <span className="min-w-0 truncate" data-cut={exchange.url}>
        {readable(exchange.url).replace(/^https?:\/\/[^/]+/, '')}
      </span>
      <span className={cn('shrink-0 tabular-nums', statusTone(exchange))}>
        {exchange.failed ? 'failed' : exchange.status}
      </span>
      <span className="shrink-0 tabular-nums subtle">{duration(exchange.duration)}</span>
    </span>
  )
}
