import {
  environmentLabels,
  normalisePath,
  normaliseError,
  statusLabels,
  type Failure,
  type Shot,
  type Status,
} from '@playbug/core'
import {
  Camera,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Crosshair,
  ExternalLink,
  FileText,
  Gauge,
  History,
  type LucideIcon,
  UserRound,
} from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { api, type Summary } from '../api'
import type { Place, Project } from '../config'
import type { Note } from '../gathered'
import type { Waiting } from '../outbox'
import { ago, Body, Notice, plural, Spinner, Tag, type Tone } from './bits'
import { FailureLine, grouped } from './failures'
import { button, card, cx, problem, row } from './look'
import { Marks } from './marks'
import { Outbox } from './outbox'
import { Shots, TakeShot } from './shots'
import type { Agent } from './useAgent'
import { useAnswer } from './useAnswer'
import type { Keys } from './useKeys'
import type { Saved } from './useReport'
import type { Tray } from './useTray'

export const STATUS: Record<Status, Tone> = {
  open: 'info',
  triaged: 'plain',
  in_progress: 'info',
  fixed: 'leaf',
  verified: 'leaf',
  reopened: 'danger',
  wont_fix: 'plain',
  cannot_reproduce: 'plain',
}

export function Ready({
  agent,
  tray,
  place,
  url,
  notes,
  keys,
  waiting,
  saved,
  serverUrl,
  onOpen,
  onMarkUp,
  onAccounts,
  onEndpoints,
}: {
  agent: Agent
  tray: Tray
  place: Place
  url: string
  notes: Note[]
  keys: Keys
  waiting: Waiting[]
  saved: Saved[]
  serverUrl: string
  onOpen: (id: string) => void
  onMarkUp: (shot: Shot) => void
  onAccounts: () => void
  onEndpoints: () => void
}) {
  const { state, send, finish, pick, picking, error } = agent
  const [shooting, setShooting] = useState(false)
  /** Pressed Stop, and the panel closed or the page failed before it became a report. */
  const left = state.exchanges + state.domEvents + state.actions > 0
  const { failures } = state

  return (
    <Body>
      <Outbox waiting={waiting} />
      {left ? (
        <Notice tone="accent" title="A recording you stopped is still in this page">
          <p>It has not become a report yet.</p>
          <div className="mt-1 flex gap-2">
            <button type="button" onClick={() => finish('again')} className={button('plain', 'sm')}>
              Report it
            </button>
            <button type="button" onClick={() => send({ type: 'discard' })} className={button('ghost', 'sm')}>
              Throw it away
            </button>
          </div>
        </Notice>
      ) : (
        <div className="flex flex-col gap-2">
          <button type="button" onClick={() => finish('report')} className={cx(button('primary', 'hero'), 'gap-2.75')}>
            <History className="size-4.75 shrink-0" />
            <span className="min-w-0 flex-1 truncate text-start">Report what just happened</span>
            {keys.report ? <span className="font-mono text-xs opacity-80">{keys.report}</span> : null}
          </button>
          <p className="text-xs muted">
            {waiting.length ? 'You can keep reporting. New ones wait here too.' : kept(state)}
          </p>
          <button
            type="button"
            onClick={() => send({ type: 'start' })}
            className={cx(button('plain', 'big'), 'gap-2.75')}
          >
            <CircleDot className="size-4.75 shrink-0 text-danger" />
            <span className="flex-1 text-start">Start recording</span>
          </button>
        </div>
      )}
      {error ? (
        <p className={problem} role="alert">
          {error}
        </p>
      ) : null}

      {failures.length ? (
        <section className={cx(card, 'shrink-0 overflow-hidden')}>
          <div className="flex items-center gap-2 px-2.75 py-2.25">
            <h2 className="flex-1">Went wrong on this page</h2>
            <Tag tone="danger">{failures.length}</Tag>
          </div>
          <ul className="max-h-44 overflow-y-auto">
            {grouped(failures).map(({ failure, all }) => (
              <li
                key={`${all.at(-1)?.kind} ${all.at(-1)?.ref}`}
                className="flex items-center gap-2 border-t border-line px-2.75 py-2.25"
              >
                <FailureLine failure={failure} times={all.length} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <Marks notes={notes} since={null} />
      <Reported url={url} failures={failures} serverUrl={serverUrl} />

      {saved.length ? (
        <section>
          <h2 className="mb-1">Saved for later</h2>
          {saved.map(({ id, at, title }) => (
            <Row
              key={id}
              icon={FileText}
              onClick={() => onOpen(id)}
              end={<span className="shrink-0 text-xs text-muted">{ago(at)}</span>}
            >
              <span dir="auto">{title}</span>
            </Row>
          ))}
        </section>
      ) : null}

      <section>
        <h2 className="mb-1">On this page</h2>
        <Row
          icon={Camera}
          onClick={() => setShooting(!shooting)}
          expanded={shooting || tray.shots.length > 0}
          end={
            <>
              {keys.shot ? <span className="font-mono text-xs text-muted">{keys.shot}</span> : null}
              <ChevronDown
                className={cx('size-3.5 shrink-0 text-muted transition-transform', shooting && 'rotate-180')}
              />
            </>
          }
        >
          Take a screenshot
        </Row>
        {shooting || tray.shots.length || tray.dragging ? (
          <div className="flex flex-col gap-2 pb-2.5">
            <Shots tray={tray} onMarkUp={onMarkUp} />
            {shooting || tray.dragging ? <TakeShot agent={agent} tray={tray} /> : null}
          </div>
        ) : null}
        <Row
          icon={Crosshair}
          onClick={() => pick('point')}
          disabled={picking !== null}
          end={picking ? <Spinner className="size-3.5" /> : undefined}
        >
          {picking ? 'Click it on the page. Esc to cancel' : 'Point at what’s wrong'}
        </Row>
        <Row icon={UserRound} onClick={onAccounts}>
          Sign in as a test account
        </Row>
        {state.endpoints.length ? (
          <Row icon={Gauge} onClick={onEndpoints}>
            Make something slow, empty or broken
          </Row>
        ) : null}
        {elsewhere(place.project, place.site.pattern, url).map(({ label, href }) => (
          <Row key={href} icon={ExternalLink} href={href}>
            Open this page on {label}
          </Row>
        ))}
      </section>
    </Body>
  )
}

/** What a report made now would have in it. */
function kept(state: Agent['state']): string {
  if (!state.buffered) return 'Playbug kept what this page did and said since it loaded.'
  const seconds = Math.max(1, Math.round(state.bufferedMs / 1000))
  const span =
    seconds < 10 ? 'few seconds' : seconds < 90 ? plural(seconds, 'second') : plural(Math.round(seconds / 60), 'minute')
  return `Playbug already has the last ${span} of this page. You don’t need to do it again.`
}

export function Row({
  icon: Icon,
  children,
  end,
  expanded,
  disabled,
  href,
  onClick,
}: {
  icon: LucideIcon
  children: ReactNode
  end?: ReactNode
  expanded?: boolean
  disabled?: boolean
  href?: string
  onClick?: () => void
}) {
  const inside = (
    <>
      <Icon className="size-4 shrink-0 text-muted" />
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {end ?? <ChevronRight className="size-3.5 shrink-0 text-muted rtl:rotate-180" />}
    </>
  )
  const look = cx(row, 'transition-colors hover:bg-hover disabled:opacity-60')
  return href ? (
    <a href={href} target="_blank" rel="noreferrer" className={look}>
      {inside}
    </a>
  ) : (
    <button type="button" onClick={onClick} disabled={disabled} aria-expanded={expanded} className={look}>
      {inside}
    </button>
  )
}

/** The same page where the project runs somewhere else. A wildcard names no address to open. */
function elsewhere(project: Project, pattern: string, url: string): { label: string; href: string }[] {
  const { pathname, search, hash } = new URL(url)
  const others = project.sites.filter(site => site.pattern !== pattern && !site.pattern.startsWith('*.'))
  return others.slice(0, 3).map(site => ({
    label:
      others.filter(({ environment }) => environment === site.environment).length > 1
        ? site.pattern
        : environmentLabels[site.environment],
    href: `${/^(localhost|127\.|192\.168\.|10\.)/.test(site.pattern) ? 'http' : 'https'}://${site.pattern}${pathname}${search}${hash}`,
  }))
}

/** Open bugs on this page, so nobody writes one up twice. */
function Reported({ url, failures, serverUrl }: { url: string; failures: Failure[]; serverUrl: string }) {
  const { pathname, search } = new URL(url)
  const { data } = useAnswer(`known ${url}`, () => api.known(url, pathname + search))
  const here = data?.here ?? []
  if (!here.length) return null
  return (
    <section className="flex flex-col gap-1.5">
      <h2>Already reported here</h2>
      {here.slice(0, 3).map(session => (
        <SessionCard
          key={session.id}
          session={session}
          serverUrl={serverUrl}
          note={failures.some(failure => sameAs(session, failure)) ? 'Same as yours' : undefined}
        />
      ))}
    </section>
  )
}

/** A signature is a sentence about what failed. The page knows its half of it before there is a report. */
const sameAs = ({ signature }: Summary, { kind, label, status }: Failure): boolean =>
  Boolean(
    signature &&
    (kind === 'request'
      ? signature.includes(`${normalisePath(label)} → ${status}`)
      : signature.includes(normaliseError(label))),
  )

export function SessionCard({ session, serverUrl, note }: { session: Summary; serverUrl: string; note?: string }) {
  return (
    <a
      href={`${serverUrl}/c/${session.id}`}
      target="_blank"
      rel="noreferrer"
      className={cx(
        card,
        'flex flex-col gap-1.25 px-2.75 py-2.5 transition-colors hover:border-line-strong hover:bg-hover',
      )}
    >
      <span className="line-clamp-2 font-medium" dir="auto">
        {session.title}
      </span>
      <span className="flex items-center gap-2 text-xs">
        {session.jira ? <span className="font-mono text-accent">{session.jira.key}</span> : null}
        <Tag tone={STATUS[session.status]}>{statusLabels[session.status]}</Tag>
        {note ? <span className="muted">{note}</span> : null}
      </span>
    </a>
  )
}
