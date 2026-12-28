import { isReplayable, stormRuns, toPlaywright, walkPlan } from '@playbug/core'
import { CloudLightning, Download, ExternalLink, Footprints, Link2, Loader2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Code } from '../components/code'
import { Notice, Problem } from '../components/notice'
import { Button, cn, CopyButton, Field, Input, Select, Tabs } from '../components/ui'
import { Dialog } from '../components/ui/dialog'
import { useCreateReplayLink, useReplayLinks, useRevokeReplayLink } from '../lib/api'
import { relativeTime, replayUrl } from '../lib/format'
import { publicUrl } from '../lib/mount'
import { useDevServer } from '../lib/projects'
import { useReplayLink } from '../lib/replay'
import { ConnectAgent } from '../settings/agent'
import { useOpenSession } from './context'
import { RunResults } from './runs'

type Tab = 'browser' | 'test' | 'agent'

/** The session as something a developer can run: in their app, as a test, or by an agent. */
export function Reproduce({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [way, setWay] = useState<Tab>('browser')
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Reproduce locally" wide>
      <div className="grid grid-shrink gap-4">
        <Tabs<Tab>
          tabs={[
            { id: 'browser', label: 'In your app' },
            { id: 'test', label: 'As a test' },
            { id: 'agent', label: 'With a coding agent' },
          ]}
          value={way}
          onChange={setWay}
          className="px-0"
        />
        {way === 'browser' ? <InYourApp /> : way === 'test' ? <AsTest /> : <WithAgent />}
      </div>
    </Dialog>
  )
}

const LIFETIMES = [
  { value: '12', label: 'Works for 12 hours' },
  { value: '72', label: 'Works for 3 days' },
  { value: '720', label: 'Works for 30 days' },
]

function InYourApp() {
  const { capsule, edits } = useOpenSession()
  const server = useDevServer(capsule.projectId)
  const [devServer, setDevServer] = useState(server.devServer)
  const [hours, setHours] = useState('12')
  const [link, setLink] = useState<string | null>(null)
  const [failed, setFailed] = useState<unknown>(null)
  const replay = useReplayLink(capsule)
  const changes = useMemo(() => [...edits.values()], [edits])
  const create = useCreateReplayLink(capsule.id)
  /** The walk or the storm that was opened from here, whose result this is waiting for. */
  const [asked, setAsked] = useState<string | null>(null)
  const [starting, setStarting] = useState<'open' | 'walk' | 'storm' | null>(null)
  const { steps, runs } = useMemo(
    () => ({ steps: walkPlan(capsule).steps.length, runs: stormRuns(capsule).length }),
    [capsule],
  )

  if (!isReplayable(capsule)) {
    return (
      <Notice tone="warning">
        This session recorded no API calls, so there is nothing to answer your app with. Recording has to be running
        before the page makes its requests.
      </Notice>
    )
  }

  const make = async (): Promise<string | null> => {
    setFailed(null)
    try {
      const made = await replay.make(devServer, Number(hours), changes)
      setLink(made)
      return made
    } catch (error) {
      setFailed(error)
      return null
    }
  }
  const openIt = async () => {
    // Opened on the click itself: a window opened after waiting for the server is a popup
    // to the browser, and is blocked without a word.
    const tab = window.open('', '_blank')
    setStarting('open')
    const made = await make()
    setStarting(null)
    if (!made) return tab?.close()
    if (!tab) return setFailed(new Error('The browser blocked the new tab. Copy the link instead.'))
    tab.opener = null
    tab.location.href = made
  }
  /** Beside this window and not over it: what it finds is drawn here while it runs. */
  const run = async (mode: 'walk' | 'storm') => {
    const size = `width=${Math.min(1280, Math.round(screen.availWidth * 0.6))},height=${Math.round(screen.availHeight * 0.8)}`
    const tab = window.open('', '_blank', `popup,${size}`)
    setFailed(null)
    setStarting(mode)
    try {
      const made = await create.mutateAsync({ hours: 12, mode, changes: mode === 'walk' ? changes : [] })
      if (!tab) throw new Error('The browser blocked the new window. Allow windows from this page, then try again.')
      tab.opener = null
      tab.location.href = replayUrl(devServer, walkPlan(capsule).start, made.token)
      setAsked(made.id)
    } catch (error) {
      tab?.close()
      setFailed(error)
    } finally {
      setStarting(null)
    }
  }
  const ready = Boolean(devServer.trim())
  const recordedOn = URL.canParse(capsule.environment.url) ? new URL(capsule.environment.url).origin : null

  return (
    <div className="grid grid-shrink gap-3">
      <p className="text-xs leading-relaxed muted">
        Opens your own dev server with the recorded API answers, so you land in the same state with your breakpoints and
        source maps. No staging access needed.
      </p>
      <Field
        label="Your dev server"
        hint={
          recordedOn ? (
            <>
              This was recorded on <span className="font-mono">{recordedOn}</span>. Use the same app on your machine.
            </>
          ) : undefined
        }
      >
        <Input
          value={devServer}
          onChange={event => {
            setDevServer(event.target.value)
            setLink(null)
          }}
          onBlur={() => server.save(devServer.trim())}
          inputMode="url"
          spellCheck={false}
          className="font-mono"
        />
      </Field>
      <Problem error={server.error} />
      {changes.length ? (
        <Notice tone="warning">
          {changes.length === 1 ? 'One answer is' : `${changes.length} answers are`} edited in this replay, so it is not
          exactly what happened.
        </Notice>
      ) : null}
      <div className="grid grid-shrink gap-2 sm:grid-cols-3">
        <Way
          icon={Footprints}
          title="Walk me there"
          body={
            steps
              ? `Does the ${steps} recorded step${steps === 1 ? '' : 's'} by itself, and says if the bug still happens.`
              : 'No step was recorded, so there is nothing to walk.'
          }
          primary
          disabled={!ready || !steps || starting !== null}
          busy={starting === 'walk'}
          onClick={() => void run('walk')}
        />
        <Way
          icon={ExternalLink}
          title="Open the replay"
          body="Your page with the recorded answers. You take it from there."
          disabled={!ready || starting !== null}
          busy={starting === 'open'}
          onClick={() => void openIt()}
        />
        <Way
          icon={CloudLightning}
          title="Stress it"
          body={
            runs > 1
              ? `Breaks one answer at a time, ${runs} runs, and shows what your page cannot take.`
              : 'No answer worked in this session, so there is nothing to break.'
          }
          disabled={!ready || runs < 2 || starting !== null}
          busy={starting === 'storm'}
          onClick={() => void run('storm')}
        />
      </div>
      <Problem error={failed} />
      <RunResults asked={asked} />
      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <Button disabled={!ready || replay.pending} onClick={() => void make()}>
          <Link2 className="size-3.5" />
          Get a link
        </Button>
        <Select
          value={hours}
          onChange={next => {
            setHours(next)
            setLink(null)
          }}
          aria-label="How long the link works"
          className="w-44"
          options={LIFETIMES}
        />
      </div>
      {link ? (
        <div className="grid grid-shrink gap-2 rounded-[var(--radius-control)] bg-sunken px-3 py-2">
          <code className="font-mono text-2xs break-all muted">{link}</code>
          <div className="flex flex-wrap items-center gap-2">
            <CopyButton value={link} label="Copy link" variant="default" />
            <span className="text-2xs muted">Anybody with it can open these requests until it expires.</span>
          </div>
        </div>
      ) : null}
      <Expect />
      <Links
        capsuleId={capsule.id}
        onRevoked={() => {
          replay.forget()
          setLink(null)
        }}
      />
    </div>
  )
}

function Way({
  icon: Icon,
  title,
  body,
  primary,
  busy,
  disabled,
  onClick,
}: {
  icon: typeof Footprints
  title: string
  body: string
  primary?: boolean
  busy: boolean
  disabled: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'grid grid-shrink content-start gap-1.5 rounded-[var(--radius-card)] border p-3 text-left transition-[background-color,border-color,opacity] active:opacity-80 disabled:opacity-50',
        primary
          ? 'border-transparent bg-fill bg-[image:var(--sheen)] text-on-accent shadow-lift enabled:hover:bg-fill-hover'
          : 'border-line-strong bg-surface enabled:hover:border-accent enabled:hover:bg-hover',
      )}
    >
      <span className="flex items-center gap-2 text-sm font-semibold">
        {busy ? (
          <Loader2 className="size-4 shrink-0 animate-spin" />
        ) : (
          <Icon className={cn('size-4 shrink-0', !primary && 'text-accent')} />
        )}
        {title}
      </span>
      <span className={cn('text-2xs leading-relaxed', !primary && 'muted')}>{body}</span>
    </button>
  )
}

const modes = { open: '', walk: 'Walks by itself. ', storm: 'Stress test. ' }
const transports = { websocket: 'a WebSocket', eventsource: 'server-sent events', serviceworker: 'a service worker' }

/** What a replay cannot do, said before somebody spends an afternoon on it. */
function Expect() {
  const { capsule } = useOpenSession()
  const days = Math.floor((Date.now() - capsule.createdAt) / 86_400_000)
  const lines = [
    days >= 7 &&
      `It is ${days} days old${capsule.environment.build ? `, from build ${capsule.environment.build}` : ''}. Your app may have changed since, so check that the bug still happens.`,
    capsule.untracked.length > 0 &&
      `The page also used ${[...new Set(capsule.untracked.map(entry => transports[entry.kind]))].join(' and ')}, which was not recorded. That part of it may stay empty.`,
    capsule.redacted.length > 0 &&
      `Credentials were removed before this was sent (${capsule.redacted.slice(0, 4).join(', ')}${capsule.redacted.length > 4 ? '…' : ''}), so you may have to sign in yourself.`,
  ].filter((line): line is string => typeof line === 'string')
  if (!lines.length) return null
  return (
    <Notice>
      <ul className="grid gap-1">
        {lines.map(line => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </Notice>
  )
}

/** Every link to this session that still works, and a way to stop one. */
function Links({ capsuleId, onRevoked }: { capsuleId: string; onRevoked: () => void }) {
  const { data, error } = useReplayLinks(capsuleId)
  const revoke = useRevokeReplayLink(capsuleId)
  if (error) return <Problem error={error} />
  if (!data?.length) return null
  return (
    <div className="grid gap-1.5 border-t border-line pt-3">
      <p className="text-xs font-medium">Links that work now</p>
      <ul className="grid gap-1">
        {data.map(link => (
          <li key={link.id} className="flex flex-wrap items-center gap-2 text-xs">
            <span className="min-w-0 flex-1 muted">
              {modes[link.mode]}
              {link.createdBy || 'Somebody'}, {relativeTime(link.createdAt)}. Expires {relativeTime(link.expiresAt)}
              {link.edited ? `, with ${link.edited} edited` : ''}.
            </span>
            <Button
              size="sm"
              disabled={revoke.isPending}
              onClick={() => revoke.mutate(link.id, { onSuccess: onRevoked })}
            >
              Revoke
            </Button>
          </li>
        ))}
      </ul>
      <Problem error={revoke.error} />
    </div>
  )
}

function AsTest() {
  const { capsule } = useOpenSession()
  const code = useMemo(() => toPlaywright(capsule, publicUrl(`/c/${capsule.id}`)), [capsule])
  const file = `playbug-${capsule.id}.spec.ts`
  const save = () => {
    const url = URL.createObjectURL(new Blob([code], { type: 'text/typescript' }))
    const link = document.createElement('a')
    link.href = url
    link.download = file
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 30_000)
  }
  return (
    <div className="grid grid-shrink gap-3">
      <p className="text-xs leading-relaxed muted">
        A Playwright test with the recorded answers in it. It repeats the steps and fails while the bug is there, so it
        is also the test that keeps it fixed.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <CopyButton value={code} label="Copy the test" size="md" variant="default" />
        <Button onClick={save}>
          <Download className="size-3.5" />
          {file}
        </Button>
      </div>
      <Code code={code} lang="typescript" maxHeight="22rem" copy={false} />
    </div>
  )
}

function WithAgent() {
  const { capsule } = useOpenSession()
  const prompt = `Read the Playbug bug session ${publicUrl(`/c/${capsule.id}`)}, find the cause in this repository and fix it. Start with a failing test.`
  return (
    <div className="grid grid-shrink gap-4">
      <p className="text-xs leading-relaxed muted">
        Claude Code, Cursor and other agents can read a session by themselves: the failing request, the console error
        with its source-mapped stack, the steps and a failing test.
      </p>
      <ConnectAgent />
      <div className="grid grid-shrink gap-1.5">
        <p className="text-xs font-medium">Then ask</p>
        <Code code={prompt} lang="text" />
      </div>
    </div>
  )
}
