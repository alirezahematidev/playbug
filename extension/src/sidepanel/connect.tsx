import { type ReactNode, useState } from 'react'
import { type Connection, type ExtensionConfig, pointAt, saveName } from '../config'
import { Body, Labelled, Spinner, Waiting } from './bits'
import { button, caution, cx, field, problem, quiet } from './look'

const Top = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="flex flex-col items-center gap-2.5 pt-11 text-center">
    <img src="/playbug.png" alt="" width={64} height={64} className="size-16 rounded-2xl" />
    <h1>{title}</h1>
    <p className="muted">{children}</p>
  </div>
)

/**
 * The first screen of a new install, until a Playbug has answered once. On the computer Playbug
 * runs on it goes by itself. Anywhere else it takes the address, and then a name.
 */
export function Connect({
  config,
  connection,
  onRetry,
}: {
  config: ExtensionConfig
  connection: Connection
  onRetry: () => Promise<void>
}) {
  if (connection.state === 'nameless') return <YourName config={config} connection={connection} onRetry={onRetry} />
  if (connection.state === 'ok') {
    return (
      <Body>
        <Waiting>Looking for Playbug…</Waiting>
      </Body>
    )
  }
  return (
    <Body>
      <Top title="Connect to Playbug">Playbug runs on your computer, or on the computer of somebody you work with.</Top>
      <p className={caution} role="status">
        {connection.error}
      </p>
      <Address key={config.serverUrl} serverUrl={config.serverUrl} onRetry={onRetry} />
      <p className="text-xs muted">
        On your own computer, open a terminal and type <span className="font-mono text-fg">playbug</span>. For somebody
        else’s, ask them for the address. It looks like{' '}
        <span className="font-mono text-fg">http://sara-macbook.local:4477</span> or{' '}
        <span className="font-mono text-fg">http://192.168.1.20:4477</span>.
      </p>
    </Body>
  )
}

function Address({ serverUrl, onRetry }: { serverUrl: string; onRetry: () => Promise<void> }) {
  const [url, setUrl] = useState(serverUrl)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const connect = async () => {
    setBusy(true)
    setError(null)
    try {
      await pointAt(url)
      await onRetry()
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={event => {
        event.preventDefault()
        void connect()
      }}
    >
      <Labelled label="Address">
        <input
          value={url}
          onChange={event => setUrl(event.target.value)}
          aria-label="Playbug address"
          className={cx(field, 'font-mono')}
          spellCheck={false}
          autoCapitalize="none"
          required
        />
      </Labelled>
      {error ? (
        <p className={problem} role="alert">
          {error}
        </p>
      ) : null}
      <button type="submit" disabled={busy} className={button('primary', 'big')}>
        {busy ? <Spinner /> : null} Connect
      </button>
    </form>
  )
}

/** Asked once, of somebody on another computer. The person whose Playbug it is never sees this. */
function YourName({
  config,
  connection,
  onRetry,
}: {
  config: ExtensionConfig
  connection: Connection
  onRetry: () => Promise<void>
}) {
  const [name, setName] = useState(config.name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const refused = error ?? connection.error

  const join = async () => {
    setBusy(true)
    setError(null)
    try {
      await saveName(name)
      await onRetry()
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Body>
        <Top title="What is your name?">It is shown on what you report. There is no password.</Top>
        <form
          className="flex flex-col gap-4"
          onSubmit={event => {
            event.preventDefault()
            void join()
          }}
        >
          <Labelled label="Your name">
            <input
              value={name}
              onChange={event => setName(event.target.value)}
              className={field}
              autoComplete="name"
              maxLength={80}
              dir="auto"
              required
            />
          </Labelled>
          {refused && !busy ? (
            <p className={problem} role="alert">
              {refused}
            </p>
          ) : null}
          <button type="submit" disabled={busy || !name.trim()} className={button('primary', 'big')}>
            {busy ? <Spinner /> : null} Continue
          </button>
        </form>
      </Body>
      <div className="flex shrink-0 items-center gap-2 border-t border-line px-3.5 py-2 text-xs">
        <span className="muted">Playbug at</span>
        <span className="min-w-0 flex-1 truncate font-mono" data-cut={config.serverUrl}>
          {config.serverUrl.replace(/^https?:\/\//, '')}
        </span>
        <button
          type="button"
          onClick={() => void chrome.storage.local.set({ connection: ELSEWHERE })}
          className={quiet}
        >
          Change
        </button>
      </div>
    </>
  )
}

/** Not a fault: it is how the address is asked for again. */
const ELSEWHERE: Connection = { state: 'unreachable', error: 'Type the address of the Playbug you want to report to.' }
