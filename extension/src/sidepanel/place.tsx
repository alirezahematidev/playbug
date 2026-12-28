import { environmentLabels, environments, type Deployment } from '@playbug/core/browser'
import { CircleCheck, Clock, ExternalLink } from 'lucide-react'
import { type ReactNode, useState } from 'react'
import { api } from '../api'
import type { Workspace } from '../config'
import { Body, Captioned, Foot, Labelled, Notice, Spinner } from './bits'
import { button, cx, field, problem } from './look'
import { Select } from './ui/select'

const Intro = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="flex flex-col gap-2 pt-7">
    <h1>{title}</h1>
    <p className="muted">{children}</p>
  </div>
)

/** chrome://, the Web Store, a PDF viewer. Chrome keeps every extension out of these. */
export const Forbidden = ({ above }: { above?: ReactNode }) => (
  <Body>
    {above}
    <Intro title="Chrome doesn’t allow this page">
      Browser pages, the Web Store and local files are closed to every extension. Go to the page with the bug.
    </Intro>
  </Body>
)

/** The page is listed, and nothing in it answers: usually an error page, or one from before an update. */
export const NotRunning = ({
  above,
  children,
  onRetry,
}: {
  above?: ReactNode
  children?: ReactNode
  onRetry: () => Promise<void>
}) => (
  <>
    <Body>
      {above}
      <Intro title="Playbug isn’t running here yet">Reload the page, and Playbug starts with it.</Intro>
      {children}
    </Body>
    <Foot>
      <button type="button" onClick={() => void onRetry()} className={button('ghost')}>
        Try again
      </button>
      <button
        type="button"
        onClick={() =>
          void chrome.tabs
            .query({ active: true, currentWindow: true })
            .then(([tab]) => (tab?.id === undefined ? undefined : chrome.tabs.reload(tab.id)))
        }
        className={cx(button('primary', 'big'), 'flex-1')}
      >
        Reload the page
      </button>
    </Foot>
  </>
)

/**
 * No project lists this site. Always offers a way on, because the bug is on the screen
 * now: the owner turns the site on from here, and anybody else asks them to.
 */
export function NotEnabled({
  url,
  serverUrl,
  workspace,
  recording,
  above,
  onEnabled,
}: {
  url: string
  serverUrl: string
  workspace: Workspace
  recording: boolean
  above?: ReactNode
  onEnabled: () => Promise<void>
}) {
  const { host } = new URL(url)
  return (
    <Body>
      {above}
      {recording ? (
        <Notice tone="warning" title="Your recording is still running">
          <p>It carries on in the tabs Playbug knows. This page is not part of it.</p>
        </Notice>
      ) : null}
      <Intro title="Playbug is off on this site">
        Nothing here is watched or recorded, because no project lists{' '}
        <span className="font-mono text-xs break-all text-fg">{host}</span>.
      </Intro>
      {!workspace.user.owner ? (
        <Request url={url} />
      ) : workspace.projects.length ? (
        <Enable host={host} projects={workspace.projects} onEnabled={onEnabled} />
      ) : (
        <>
          <p className="muted">There is no project yet to put it in.</p>
          <a
            href={`${serverUrl}/settings/projects`}
            target="_blank"
            rel="noreferrer"
            className={button('primary', 'big')}
          >
            Create a project <ExternalLink className="size-3.5" />
          </a>
        </>
      )}
    </Body>
  )
}

const guess = (host: string): Deployment =>
  /^(127\.|192\.168\.|10\.|\[::1\])|(^|\.)localhost(:|$)/.test(host)
    ? 'local'
    : /stag/.test(host)
      ? 'staging'
      : 'production'

function Enable({
  host,
  projects,
  onEnabled,
}: {
  host: string
  projects: Workspace['projects']
  onEnabled: () => Promise<void>
}) {
  const [projectId, setProjectId] = useState(projects[0]?.id ?? '')
  const [environment, setEnvironment] = useState(() => guess(host))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const enable = async () => {
    setBusy(true)
    setError(null)
    try {
      await api.enableSite(projectId, { pattern: host, environment })
      await onEnabled()
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="grid grid-cols-2 gap-2.5">
        <Captioned label="Project">
          <Select
            value={projectId}
            onChange={setProjectId}
            aria-label="Project"
            className="w-full"
            options={projects.map(project => ({ value: project.id, label: project.name, hint: project.key }))}
          />
        </Captioned>
        <Captioned label="Environment">
          <Select
            value={environment}
            onChange={setEnvironment}
            aria-label="Environment"
            className="w-full"
            options={environments.map(value => ({ value, label: environmentLabels[value] }))}
          />
        </Captioned>
      </div>
      {error ? (
        <p className={problem} role="alert">
          {error}
        </p>
      ) : null}
      <button type="button" disabled={busy} onClick={() => void enable()} className={button('primary', 'big')}>
        {busy ? <Spinner /> : null} Turn Playbug on here
      </button>
      <p className="flex gap-2 text-xs muted">
        <Clock className="mt-0.5 size-3.75 shrink-0" />
        It starts on this page straight away. No reload needed.
      </p>
    </>
  )
}

function Request({ url }: { url: string }) {
  const [note, setNote] = useState('')
  const [asked, setAsked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (asked) {
    return (
      <div className="flex flex-col gap-2" role="status">
        <p className="flex items-center gap-2 font-medium text-leaf">
          <CircleCheck className="size-4 shrink-0" /> They have been asked
        </p>
        <p className="text-xs muted">You’ll see it here as soon as they say yes. No reload needed.</p>
      </div>
    )
  }
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={event => {
        event.preventDefault()
        setBusy(true)
        setError(null)
        void api
          .requestAccess(url, note.trim())
          .then(() => setAsked(true))
          .catch((failure: Error) => setError(failure.message))
          .finally(() => setBusy(false))
      }}
    >
      <Labelled label="Ask whoever runs this Playbug to add it">
        <textarea
          value={note}
          dir="auto"
          rows={3}
          maxLength={500}
          onChange={event => setNote(event.target.value)}
          placeholder="Why you need it here"
          className={field}
        />
      </Labelled>
      {error ? (
        <p className={problem} role="alert">
          {error}
        </p>
      ) : null}
      <button type="submit" disabled={busy} className={button('primary', 'big')}>
        {busy ? <Spinner /> : null} Ask to record this site
      </button>
      <p className="flex gap-2 text-xs muted">
        <Clock className="mt-0.5 size-3.75 shrink-0" />
        You’ll see it here as soon as they say yes. No reload needed.
      </p>
    </form>
  )
}
