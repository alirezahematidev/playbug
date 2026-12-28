import { type AnswerChange, type Exchange, parseJson } from '@playbug/core'
import { useState } from 'react'
import { prettyJson } from '../lib/format'
import { useOpenSession } from '../session/context'
import { Notice } from './notice'
import { Button, Field, Input, Textarea } from './ui'

/**
 * "What if the total was null?" Answered by replaying the session with that answer in it.
 * The change goes into the next replay link and nowhere else: the recording is evidence.
 */
export function EditAnswer({ exchange }: { exchange: Exchange }) {
  const { edits, edit, reproduce } = useOpenSession()
  const saved = edits.get(exchange.id)
  const recorded = prettyJson(exchange.resBody).code
  const [status, setStatus] = useState(String(saved?.status ?? (exchange.failed ? 200 : exchange.status)))
  const [body, setBody] = useState(saved?.body ?? recorded)

  const wasJson = parseJson(recorded) !== undefined
  const broken = wasJson && body.trim() !== '' && parseJson(body) === undefined
  const code = Number(status)
  const wrongStatus = !Number.isInteger(code) || code < 200 || code > 599
  const save = (change: Omit<AnswerChange, 'exchangeId'>) => edit(exchange.id, { exchangeId: exchange.id, ...change })
  const preset = (nextStatus: number, nextBody: string) => {
    setStatus(String(nextStatus))
    setBody(nextBody)
    save({ status: nextStatus, body: nextBody })
  }
  // The one thing an empty answer must keep is being the same kind of thing.
  const empty = /^\s*\[/.test(recorded) ? '[]' : '{}'

  return (
    <div className="grid grid-shrink gap-3">
      <p className="text-xs leading-relaxed muted">
        Change what this request answers, then replay the session on your dev server with that answer. The recording
        stays as it is.
      </p>
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <span className="muted">Try</span>
        <Button size="sm" onClick={() => preset(500, '{"error":"Internal server error"}')}>
          500
        </Button>
        <Button size="sm" onClick={() => preset(401, '{"error":"Unauthorized"}')}>
          401
        </Button>
        <Button size="sm" onClick={() => preset(200, empty)}>
          Nothing in it
        </Button>
        <Button size="sm" onClick={() => save({ failed: true })}>
          No answer at all
        </Button>
      </div>
      {saved?.failed ? (
        <Notice tone="warning">In the next replay this request fails, as if the server were gone.</Notice>
      ) : (
        <>
          <Field label="Status" className="w-28">
            <Input
              value={status}
              inputMode="numeric"
              onChange={event => setStatus(event.target.value)}
              className="font-mono"
              aria-invalid={wrongStatus}
            />
          </Field>
          <Field
            label="Body"
            hint={
              broken ? (
                <span className="text-danger">This is not valid JSON, and the app will fail to read it.</span>
              ) : wrongStatus ? (
                <span className="text-danger">A status is a number from 200 to 599.</span>
              ) : undefined
            }
          >
            <Textarea
              value={body}
              onChange={event => setBody(event.target.value)}
              spellCheck={false}
              className="min-h-64 font-mono text-xs leading-relaxed"
            />
          </Field>
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {saved?.failed ? null : (
          <Button
            size="sm"
            variant="primary"
            disabled={wrongStatus || (saved?.body === body && saved.status === code)}
            onClick={() => save({ status: code, body })}
          >
            Use this answer
          </Button>
        )}
        {saved ? (
          <>
            <Button size="sm" variant={saved.failed ? 'primary' : 'default'} onClick={reproduce}>
              Replay with it
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                edit(exchange.id, null)
                setStatus(String(exchange.failed ? 200 : exchange.status))
                setBody(recorded)
              }}
            >
              Back to the recorded one
            </Button>
          </>
        ) : null}
      </div>
    </div>
  )
}
