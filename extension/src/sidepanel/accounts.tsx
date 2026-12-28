import { KeyRound, Plus, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../api'
import { type Place, type Preset, readPresets, writePresets } from '../config'
import { currentSignIn, signInAs } from '../signins'
import { Back, Body, Foot, Labelled, Spinner, Waiting } from './bits'
import { button, cx, field, problem, quiet, row } from './look'
import type { Agent } from './useAgent'
import { useAnswer } from './useAnswer'
import { useStored } from './useStored'

const NONE: Preset[] = []

/**
 * The bug is behind an account QA does not have. One press puts the app in that account:
 * its cookies and its localStorage, then a reload, because the app read them once at boot.
 *
 * Two kinds. The ones kept in Playbug are its owner's alone, and never used on a production page.
 * This browser's are nobody else's.
 */
export function Accounts({
  agent,
  place,
  owner,
  onEdit,
  onBack,
}: {
  agent: Agent
  place: Place
  /** Whether this is the person whose Playbug it is. Nobody else is given what is kept there. */
  owner: boolean
  onEdit: () => void
  onBack: () => void
}) {
  const presets = useStored<Preset[]>('presets', NONE)
  const shared = useAnswer(owner ? place.project.id : null, () => api.testAccounts(place.project.id))
  const [applying, setApplying] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const url = agent.tab?.url ?? ''

  const apply = async (key: string, read: () => Promise<Omit<Preset, 'name'>>) => {
    setApplying(key)
    setError(null)
    try {
      const { id } = agent.tab ?? {}
      if (id === undefined) throw new Error('There is no page to use it on.')
      await signInAs({ id, url }, await read())
      await chrome.tabs.reload(id)
      onBack()
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      setApplying(null)
    }
  }

  // The server's own rule: a production page is never signed in to from here.
  const usable = (shared.data ?? []).filter(({ pattern }) => pattern === place.site.pattern)
  // One kept from another site would put that site's cookies on this one.
  const { host } = new URL(url)
  const own = presets.filter(({ site }) => !site || site === host)
  const forget = (preset: Preset) => {
    writePresets(presets.filter(other => other !== preset)).catch((failure: Error) => setError(failure.message))
  }
  const line = (
    key: string,
    name: string,
    note: string,
    read: () => Promise<Omit<Preset, 'name'>>,
    end?: React.ReactNode,
  ) => (
    <li key={key} className="flex items-center border-t border-line">
      <button
        type="button"
        disabled={applying !== null || !agent.connected}
        onClick={() => void apply(key, read)}
        className={cx(row, 'min-w-0 flex-1 border-t-0 transition-colors hover:bg-hover disabled:opacity-60')}
      >
        {applying === key ? <Spinner /> : <KeyRound className="size-4 shrink-0 text-muted" />}
        <span className="min-w-0 flex-1">
          <span className="block truncate" dir="auto">
            {name}
          </span>
          {note ? (
            <span className="block truncate text-xs muted" dir="auto">
              {note}
            </span>
          ) : null}
        </span>
      </button>
      {end}
    </li>
  )

  return (
    <>
      <Back title="Sign in as a test account" onBack={onBack} />
      <Body>
        <p className="muted">The page reloads, signed in as whoever you pick.</p>
        {error ? (
          <p className={problem} role="alert">
            {error}
          </p>
        ) : null}
        {owner ? (
          <section>
            <h2 className="mb-1">Kept in Playbug</h2>
            {usable.length ? (
              <ul>{usable.map(({ id, name, note }) => line(id, name, note, () => api.useTestAccount(id, url)))}</ul>
            ) : shared.loading ? (
              <Waiting>Asking Playbug…</Waiting>
            ) : (
              <p className="text-xs muted">
                {shared.error ??
                  (place.site.environment === 'production'
                    ? 'These are never used on production.'
                    : 'None for this site yet. Add them in Settings, in Playbug.')}
              </p>
            )}
          </section>
        ) : null}
        <section>
          <div className="mb-1 flex items-center">
            <h2 className="flex-1">Only in this browser</h2>
            <button type="button" onClick={onEdit} className={quiet}>
              Edit as text
            </button>
          </div>
          {own.length ? (
            <ul className="mb-2.5">
              {own.map(preset =>
                line(
                  `own ${preset.name}`,
                  preset.name,
                  '',
                  async () => preset,
                  <button
                    type="button"
                    onClick={() => forget(preset)}
                    className={button('ghost', 'iconSm')}
                    aria-label={`Forget ${preset.name}`}
                    data-tip="Forget this account"
                  >
                    <Trash2 className="size-3.5" />
                  </button>,
                ),
              )}
            </ul>
          ) : (
            <p className="mb-2.5 text-xs muted">
              Keep the accounts you test with, and switch between them in one press. They stay in this browser.
            </p>
          )}
          <KeepThisOne tabId={agent.tab?.id} url={url} taken={presets} />
        </section>
      </Body>
    </>
  )
}

/** The account the page is in now, kept under a name. */
function KeepThisOne({ tabId, url, taken }: { tabId: number | undefined; url: string; taken: Preset[] }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async () => {
    if (tabId === undefined) return
    setBusy(true)
    setError(null)
    try {
      const preset = await currentSignIn({ id: tabId, url }, name.trim())
      // Saved again under the same name is the same account, signed in more recently.
      await writePresets([...taken.filter(other => other.name !== preset.name || other.site !== preset.site), preset])
      setOpen(false)
      setName('')
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className={cx(button(), 'w-full')}>
        <Plus className="size-4" /> Keep the account I’m in now
      </button>
    )
  }
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={event => {
        event.preventDefault()
        if (name.trim()) void save()
      }}
    >
      <Labelled label="What is this account?">
        <input
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- it opened because somebody pressed the button for it
          autoFocus
          value={name}
          dir="auto"
          maxLength={80}
          onChange={event => setName(event.target.value)}
          placeholder="Admin with 300 orders"
          className={field}
        />
      </Labelled>
      {error ? (
        <p className={problem} role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <button type="button" onClick={() => setOpen(false)} className={button('ghost')}>
          Cancel
        </button>
        <button type="submit" disabled={busy || !name.trim()} className={cx(button('primary'), 'flex-1')}>
          {busy ? <Spinner /> : null} Keep it
        </button>
      </div>
    </form>
  )
}

const EXAMPLE = JSON.stringify(
  [
    {
      name: 'Admin (staging)',
      cookies: [{ name: 'session', value: 'paste-a-real-session-cookie' }],
      storage: { 'auth.token': 'paste-a-real-token', 'onboarding.done': 'true' },
    },
    { name: 'Signed out', cookies: [], storage: { 'auth.token': null } },
  ],
  null,
  2,
)

/**
 * A JSON editor rather than a form. The shape is nested and open-ended, and JSON is also
 * how one of these is handed to a new starter, through whatever the team uses for secrets.
 */
export function EditAccounts({ onBack }: { onBack: () => void }) {
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    readPresets()
      .then(presets => setText(presets.length ? JSON.stringify(presets, null, 2) : EXAMPLE))
      .catch((failure: Error) => setError(failure.message))
  }, [])

  const save = async () => {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (failure) {
      return setError(`That is not valid JSON. ${(failure as Error).message}`)
    }
    if (!Array.isArray(parsed) || parsed.some(entry => typeof entry?.name !== 'string' || !entry.name)) {
      return setError('It has to be a list, and every entry needs a name.')
    }
    await writePresets(parsed as Preset[])
    onBack()
  }

  return (
    <>
      <Back title="Sign-ins in this browser" onBack={onBack} />
      <Body>
        <p className="muted">
          The cookies and localStorage that put the app into an account. They stay in this browser and Playbug never
          gets them, so share one the way you share any other password.
        </p>
        <textarea
          value={text}
          onChange={event => setText(event.target.value)}
          spellCheck={false}
          aria-label="Sign-ins as JSON"
          className={cx(field, 'min-h-64 flex-1 font-mono text-xs')}
        />
        {error ? (
          <p className={problem} role="alert">
            {error}
          </p>
        ) : null}
      </Body>
      <Foot>
        <button type="button" onClick={() => setText(EXAMPLE)} className={button('ghost')}>
          Show the example
        </button>
        <button
          type="button"
          onClick={() => void save().catch((failure: Error) => setError(failure.message))}
          className={cx(button('primary', 'big'), 'flex-1')}
        >
          Save
        </button>
      </Foot>
    </>
  )
}
