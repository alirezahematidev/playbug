import { CircleCheck, Copy, TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { api } from '../api'
import type { Delivered } from '../outbox'
import { Body, Foot, Notice, Spinner } from './bits'
import { button, cx } from './look'

/** The report on its way. Usually gone before anybody reads it, and it must not look finished while it is not. */
export const Sending = () => (
  <Body>
    <div className="flex flex-col gap-1.5 pt-5.5">
      <Spinner className="size-8.5 text-accent" />
      <h1>Sending your report</h1>
      <p className="muted">It is already safe in this browser. You can close the panel.</p>
    </div>
  </Body>
)

export function Sent({ delivered, onAnother }: { delivered: Delivered; onAnother: () => void }) {
  const { id, title, url, addedTo, problem, choices } = delivered
  const [ticket, setTicket] = useState(delivered.ticket)
  const [filing, setFiling] = useState(false)
  const [copied, setCopied] = useState<'done' | 'refused' | null>(null)
  const key = ticket?.state === 'filed' ? ticket.key : null

  const fileAgain = () => {
    if (!choices) return
    setFiling(true)
    api
      .fileTicket(id, choices)
      .then(filed =>
        setTicket(
          filed.state === 'filed' ? { state: 'filed', key: filed.ref.key, url: filed.ref.url } : { state: 'pending' },
        ),
      )
      .catch((error: Error) => setTicket({ state: 'failed', error: error.message }))
      .finally(() => setFiling(false))
  }

  return (
    <>
      <Body>
        <div className="flex flex-col gap-1.5 pt-5.5">
          <CircleCheck className="size-8.5 text-leaf" />
          <h1>
            {key ? (
              `Reported as ${key}`
            ) : addedTo ? (
              <>Added to {<span dir="auto">{addedTo.label}</span>}</>
            ) : (
              'Reported'
            )}
          </h1>
          <p className="muted" dir="auto">
            {title}
          </p>
        </div>

        {ticket?.state === 'pending' ? (
          <Notice tone="warning" icon={TriangleAlert} title="The ticket is waiting for Jira">
            <p>Jira isn’t answering. Playbug keeps trying, and the key appears on the session.</p>
          </Notice>
        ) : null}
        {ticket?.state === 'failed' ? (
          <Notice tone="warning" icon={TriangleAlert} title="The Jira ticket was not created">
            <p>The report is safe. {ticket.error}</p>
            <button
              type="button"
              disabled={filing}
              onClick={fileAgain}
              className={cx(button('plain', 'sm'), 'mt-1 self-start')}
            >
              {filing ? <Spinner className="size-3.5" /> : null} Try the ticket again
            </button>
          </Notice>
        ) : null}
        {problem ? (
          <Notice tone="warning" icon={TriangleAlert} title="Not everything worked">
            <p>{problem}</p>
          </Notice>
        ) : null}

        <div className="flex items-center gap-2 rounded-control border border-line bg-sunken p-1.5 ps-2.75">
          <span className="min-w-0 flex-1 truncate font-mono text-xs" data-cut={url}>
            {url.replace(/^https?:\/\//, '')}
          </span>
          <button
            type="button"
            onClick={() =>
              void navigator.clipboard.writeText(url).then(
                () => setCopied('done'),
                (error: unknown) => {
                  console.warn('[playbug] the browser refused the copy:', error)
                  setCopied('refused')
                },
              )
            }
            className={button('plain', 'sm')}
          >
            <Copy className="size-3.5" />
            {copied === 'done' ? 'Copied' : copied === 'refused' ? 'Not allowed' : 'Copy link'}
          </button>
        </div>
        <div className="flex gap-2">
          <a href={url} target="_blank" rel="noreferrer" className={cx(button(), 'flex-1')}>
            Open session
          </a>
          {ticket?.state === 'filed' ? (
            <a href={ticket.url} target="_blank" rel="noreferrer" className={cx(button(), 'flex-1')}>
              Open in Jira
            </a>
          ) : null}
        </div>
        <p className="text-xs muted">You’ll hear about it in Queue when somebody marks it fixed.</p>
      </Body>
      <Foot>
        <button type="button" onClick={onAnother} className={cx(button('primary', 'big'), 'flex-1')}>
          Report another
        </button>
      </Foot>
    </>
  )
}
