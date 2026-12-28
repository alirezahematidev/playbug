import { Ellipsis, TriangleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { OUTBOX, rescue, type Waiting } from '../outbox'
import { ago, plural, size } from './bits'
import { button, cx } from './look'
import { useStored } from './useStored'

const NONE: Waiting[] = []
export const useOutbox = (): Waiting[] => useStored<Waiting[]>(OUTBOX, NONE)

const seconds = (ms: number): string => {
  const left = Math.max(1, Math.round(ms / 1000))
  return left < 90 ? plural(left, 'second') : plural(Math.round(left / 60), 'minute')
}

/** Reports that have not arrived yet. Never folded away: a report nobody knows is stuck is a lost one. */
export function Outbox({ waiting }: { waiting: Waiting[] }) {
  const [now, setNow] = useState(Date.now)
  const [open, setOpen] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const sending = waiting.some(entry => entry.sending)
  useEffect(() => {
    if (!waiting.length) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [waiting.length])

  if (!waiting.length) return null
  const refused = waiting.filter(entry => entry.refused)
  const due = waiting.filter(entry => !entry.refused && !entry.foreign).map(entry => entry.nextAt)
  // The server is only what they wait for when somebody has tried it.
  const away = waiting.every(entry => entry.foreign)
  const next = due.length ? Math.min(...due) - now : 0

  const tell = (message: Record<string, unknown>) =>
    void chrome.runtime
      .sendMessage(message)
      .then((answer: { ok?: boolean; error?: string } | undefined) =>
        setError(answer?.ok ? null : (answer?.error ?? 'The extension did not answer.')),
      )
      .catch((failure: Error) => setError(failure.message))

  return (
    <section
      className="shrink-0 overflow-hidden rounded-card border border-warning bg-surface"
      aria-label="Reports waiting to be sent"
    >
      <div className="flex flex-col gap-1 bg-warning-wash p-3">
        <p className="flex items-center gap-2 font-semibold text-warning">
          <TriangleAlert className="size-4 shrink-0" />
          {waiting.length === 1 ? '1 report is waiting' : `${waiting.length} reports are waiting`}
        </p>
        <p>
          {away
            ? `${waiting.length === 1 ? 'It was' : 'They were'} written under another name, or for another Playbug. ${waiting.length === 1 ? 'It goes' : 'They go'} when that is back in Settings.`
            : refused.length === waiting.length
              ? `Playbug refused ${refused.length === 1 ? 'it' : 'them'}. ${refused.length === 1 ? 'It is' : 'They are'} safe in this browser until you decide.`
              : `Playbug isn’t answering. ${waiting.length === 1 ? 'It’s' : 'They’re'} safe in this browser, even if you close it.`}
        </p>
      </div>
      <ul>
        {waiting.map(entry => (
          <li key={entry.id} className="border-t border-line px-3 py-2.5">
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium" dir="auto">
                  {entry.title}
                </p>
                <p className="text-xs muted">
                  {entry.sending ? 'Sending…' : `${ago(entry.at)} · ${size(entry.bytes)}`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(open === entry.id ? null : entry.id)}
                className={button('ghost', 'icon')}
                aria-expanded={open === entry.id}
                aria-label={`More for ${entry.title}`}
              >
                <Ellipsis className="size-4" />
              </button>
            </div>
            {entry.foreign && !away ? (
              <p className="mt-1 text-xs muted">
                Written under another name, or for another Playbug. It goes when that is back in Settings.
              </p>
            ) : null}
            {entry.refused ? <p className="mt-1 text-xs text-danger">{entry.error}</p> : null}
            {open === entry.id ? (
              <div className="mt-2 flex flex-col gap-2">
                {entry.error && !entry.refused ? <p className="text-xs muted">{entry.error}</p> : null}
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={Boolean(entry.url)}
                    onClick={() => void save(entry.id).catch((failure: Error) => setError(failure.message))}
                    className={cx(button('plain', 'sm'), 'flex-1')}
                  >
                    Save as a file
                  </button>
                  <button
                    type="button"
                    disabled={entry.sending}
                    onClick={() => tell({ type: 'playbug:unqueue', id: entry.id })}
                    className={cx(button('danger', 'sm'), 'flex-1')}
                  >
                    Throw it away
                  </button>
                </div>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      <div className="flex items-center gap-2 border-t border-line px-3 py-2.5">
        <span className="min-w-0 flex-1 text-xs muted" role="status">
          {error ??
            (sending
              ? 'Trying now'
              : due.length
                ? `Trying again in ${seconds(next)}`
                : away
                  ? 'Waiting for them'
                  : 'Playbug stopped trying')}
        </span>
        <button
          type="button"
          disabled={sending || away}
          onClick={() => tell({ type: 'playbug:outbox', everything: true })}
          className={button('plain', 'sm')}
        >
          Send now
        </button>
      </div>
    </section>
  )
}

/** A way out for a report the server will not take: the file can be sent to somebody by hand. */
async function save(id: string): Promise<void> {
  const { body } = await rescue(id)
  const url = URL.createObjectURL(new Blob([body], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `playbug-${id}.json`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
