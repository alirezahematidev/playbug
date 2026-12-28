import { environmentLabels } from '@playbug/core/browser'
import { ExternalLink } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../api'
import { DEFAULT_SERVER, type ExtensionConfig, pointAt, saveName, type Workspace } from '../config'
import { Back, Body } from './bits'
import { button, card, cx, field, problem, quiet, row } from './look'
import { useKeys } from './useKeys'

export function SettingsView({
  config,
  workspace,
  onRefresh,
  onBack,
}: {
  config: ExtensionConfig
  workspace: Workspace | null
  /** Asks the server who this is again. */
  onRefresh: () => Promise<void>
  onBack: () => void
}) {
  return (
    <>
      <Back title="Settings" onBack={onBack} />
      <Body className="gap-6">
        {workspace ? <You key={workspace.user.name} workspace={workspace} onRefresh={onRefresh} /> : null}
        <Shortcuts />
        <Server config={config} onSaved={onBack} />
        {workspace ? <Sites workspace={workspace} serverUrl={config.serverUrl} /> : null}
        <Versions />
      </Body>
    </>
  )
}

/** What reports carry. The name in this browser changes with it, or the next request would be from a stranger. */
function You({ workspace, onRefresh }: { workspace: Workspace; onRefresh: () => Promise<void> }) {
  const { user } = workspace
  const [name, setName] = useState(user.name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      const renamed = await api.rename(name.trim())
      await saveName(renamed.user.name)
      await onRefresh()
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="grid gap-2"
      onSubmit={event => {
        event.preventDefault()
        void save()
      }}
    >
      <h2>Your name</h2>
      <div className="flex items-center gap-2">
        <input
          value={name}
          onChange={event => setName(event.target.value)}
          aria-label="Your name"
          className={field}
          maxLength={80}
          dir="auto"
          required
        />
        <button type="submit" disabled={busy || !name.trim() || name.trim() === user.name} className={button()}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
      {error ? (
        <p className={problem} role="alert">
          {error}
        </p>
      ) : null}
      <p className="text-xs muted">
        {user.owner
          ? 'Shown on what you report. This Playbug is yours, because it runs on this computer.'
          : 'Shown on what you report.'}
      </p>
    </form>
  )
}

function Server({ config, onSaved }: { config: ExtensionConfig; onSaved: () => void }) {
  const [url, setUrl] = useState(config.serverUrl)
  const [error, setError] = useState<string | null>(null)
  const changed = url.trim().replace(/\/+$/, '') !== config.serverUrl

  return (
    <form
      className="grid gap-2"
      onSubmit={event => {
        event.preventDefault()
        setError(null)
        void pointAt(url).then(onSaved, (failure: Error) => setError(failure.message))
      }}
    >
      <h2>Which Playbug</h2>
      <input
        value={url}
        onChange={event => setUrl(event.target.value)}
        aria-label="Playbug address"
        className={field}
        spellCheck={false}
      />
      <p className="text-xs muted">
        Reports go to this address. For the Playbug of somebody you work with, ask them for theirs.
      </p>
      {error ? (
        <p className={problem} role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex items-center gap-3">
        <button type="submit" disabled={!changed} className={button('primary')}>
          Use this one
        </button>
        {url !== DEFAULT_SERVER ? (
          <button type="button" onClick={() => setUrl(DEFAULT_SERVER)} className={quiet}>
            Back to this computer’s
          </button>
        ) : null}
      </div>
    </form>
  )
}

/** The keys as Chrome has them, which is not always what the extension asked for. */
function Shortcuts() {
  const keys = useKeys()
  const all = [
    { name: 'Report what just happened', key: keys.report },
    { name: 'Mark this moment', key: keys.mark },
    { name: 'Take a screenshot', key: keys.shot },
  ]
  return (
    <section>
      <h2 className="mb-1">Shortcuts</h2>
      <dl>
        {all.map(({ name, key }) => (
          <div key={name} className={row}>
            <dt className="flex-1">{name}</dt>
            <dd className="font-mono text-xs muted">{key ?? 'Not set'}</dd>
          </div>
        ))}
      </dl>
      <button
        type="button"
        onClick={() => void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' })}
        className={quiet}
      >
        Change them in Chrome
      </button>
    </section>
  )
}

/** Read-only: one list for everybody, so nobody records something different without knowing it. */
function Sites({ workspace, serverUrl }: { workspace: Workspace; serverUrl: string }) {
  return (
    <section className="grid gap-2">
      <h2>Where Playbug records</h2>
      {workspace.projects.map(project => (
        <div key={project.id} className={cx(card, 'px-2.75 py-2 text-xs')}>
          <p className="font-medium">{project.name}</p>
          {project.sites.length ? (
            <ul className="mt-1 grid gap-0.5 text-muted">
              {project.sites.map(site => (
                <li key={site.pattern} className="flex justify-between gap-2">
                  <span className="min-w-0 font-mono break-all">{site.pattern}</span>
                  <span className="shrink-0">{environmentLabels[site.environment]}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-muted">No sites yet.</p>
          )}
        </div>
      ))}
      {workspace.projects.length ? null : <p className="text-xs muted">No projects yet.</p>}
      {workspace.user.owner ? (
        <a
          href={`${serverUrl}/settings/projects`}
          target="_blank"
          rel="noreferrer"
          className={cx(quiet, 'inline-flex items-center gap-1')}
        >
          Edit projects and sites <ExternalLink className="size-3" />
        </a>
      ) : null}
    </section>
  )
}

/**
 * The two halves of this product, and which build each of them is. They are only ever
 * tested as a pair, so "are you on the current one" has to be a thing somebody can read.
 */
function Versions() {
  const [build, setBuild] = useState<{ value: string; detail?: string } | null>(null)

  useEffect(() => {
    let live = true
    void api
      .serverBuild()
      .then(value => live && setBuild({ value }))
      .catch((failure: Error) => live && setBuild({ value: 'unreachable', detail: failure.message }))
    return () => {
      live = false
    }
  }, [])

  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 border-t border-line pt-3 text-xs muted">
      <dt>Extension</dt>
      <dd className="font-mono break-all">{chrome.runtime.getManifest().version}</dd>
      <dt>Playbug</dt>
      <dd className="font-mono break-all" data-tip={build?.detail}>
        {build?.value ?? '…'}
      </dd>
    </dl>
  )
}
