import type { Shot } from '@playbug/core'
import { sayFailed } from '@playbug/core/browser'
import {
  ArrowRightLeft,
  Camera,
  EyeOff,
  Monitor,
  RadioTower,
  ShieldCheck,
  SquareTerminal,
  Target,
  TriangleAlert,
  X,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import type { Workspace } from '../config'
import { type Form, type Held, type Hide, hiddenCounts } from '../report'
import { Back, Body, clock, Foot, Notice, plural, Spinner } from './bits'
import { button, cx, field, problem, row } from './look'
import type { Agent } from './useAgent'
import { useFindings } from './useReport'

/** `authorization` is how it is stored. This is what it is. */
const hiddenName = (name: string, header: boolean): string => {
  if (header) return `${name[0]?.toUpperCase()}${name.slice(1)} header`
  return /^(password|passwd|pwd)$/i.test(name) ? 'Password field' : name
}

/** The last look before it leaves: what is missing, what goes, and what has been taken out. */
export function Review({
  held,
  form,
  onChange,
  workspace,
  agent,
  shots,
  busy,
  error,
  onBack,
  onSend,
}: {
  held: Held
  form: Form
  onChange: (patch: Partial<Form>) => void
  workspace: Workspace
  agent: Agent
  shots: Shot[]
  busy: boolean
  error: string | null
  onBack: () => void
  onSend: () => void
}) {
  const { capsule } = held
  const { failures, warnings } = useFindings(held, form, shots.length, workspace.capture.maxCapsuleBytes)
  const hidden = useMemo(() => hiddenCounts(capsule), [capsule])
  const failed = failures.filter(({ kind }) => kind === 'request').length
  const requests = capsule.exchanges.length || capsule.observed.length
  const parts = [
    {
      icon: Monitor,
      name: 'The page',
      detail: capsule.domEvents.length ? `${clock(capsule.durationMs)} of recording` : 'Not recorded',
    },
    {
      icon: ArrowRightLeft,
      name: 'What the server said',
      detail: requests
        ? `${plural(requests, 'answer')}${failed ? `, ${failed} failed` : ''}${capsule.exchanges.length ? '' : ' missing'}`
        : 'Nothing',
    },
    {
      icon: SquareTerminal,
      name: 'Messages from the page',
      detail: capsule.logs.length
        ? capsule.errorCount
          ? plural(capsule.errorCount, 'error')
          : String(capsule.logs.length)
        : 'None',
    },
    ...(capsule.frames.length
      ? [{ icon: RadioTower, name: 'Live updates', detail: plural(capsule.frames.length, 'message') }]
      : []),
    ...(capsule.pointed.length ? [{ icon: Target, name: 'Pointed at', detail: String(capsule.pointed.length) }] : []),
    {
      icon: Camera,
      name: shots.length === 1 ? 'Screenshot' : 'Screenshots',
      detail: shots.length ? String(shots.length) : 'None',
    },
  ]

  return (
    <>
      <Back title="Before it’s sent" step="2 of 2" onBack={onBack} />
      <Body>
        {warnings.map(({ id, title, text }) => (
          <Notice key={id} tone="warning" icon={TriangleAlert} title={title}>
            <p>{text}</p>
          </Notice>
        ))}

        <section>
          <h2 className="mb-1.5">What goes with it</h2>
          <ul>
            {parts.map(({ icon: Icon, name, detail }) => (
              <li key={name} className={row}>
                <Icon className="size-4 shrink-0 text-muted" />
                <span className="flex-1">{name}</span>
                <span className="muted">{detail}</span>
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h2>Hidden already</h2>
          <p className="mt-0.5 mb-1.5 text-xs muted">
            {hidden.length
              ? 'These never leave this browser.'
              : 'Playbug found no passwords, tokens or card numbers in it.'}
          </p>
          <ul>
            {hidden.map(({ name, times, header }) => (
              <li key={name} className={row}>
                <ShieldCheck className="size-4 shrink-0 text-leaf" />
                <span className="min-w-0 flex-1 truncate">{hiddenName(name, header)}</span>
                {times ? <span className="muted">{plural(times, 'time')}</span> : null}
              </li>
            ))}
          </ul>
        </section>

        <HideMore held={held} form={form} onChange={onChange} agent={agent} pictures={shots.length > 0} />
        {error ? (
          <p className={problem} role="alert">
            {error}
          </p>
        ) : null}
      </Body>
      <Foot>
        <button type="button" onClick={onBack} className={button()}>
          Back
        </button>
        <button type="button" disabled={busy} onClick={onSend} className={cx(button('primary', 'big'), 'flex-1')}>
          {busy ? <Spinner /> : null} Send report
        </button>
      </Foot>
    </>
  )
}

/** Taking out more. It never puts anything back that the recorder took out. */
function HideMore({
  held,
  form,
  onChange,
  agent,
  pictures,
}: {
  held: Held
  form: Form
  onChange: (patch: Partial<Form>) => void
  agent: Agent
  pictures: boolean
}) {
  const [open, setOpen] = useState<'text' | 'request' | null>(null)
  const [typed, setTyped] = useState('')
  const add = (hide: Hide) => {
    onChange({ hides: [...form.hides, hide] })
    setOpen(null)
  }
  const hideText = (label: string, texts: string[]) => {
    if (texts.length) add({ id: crypto.randomUUID(), kind: 'text', label, texts })
  }
  const bodies = held.capsule.exchanges.filter(
    ({ id, reqBody, resBody }) =>
      (reqBody || resBody) && !form.hides.some(hide => hide.kind === 'request' && hide.exchangeId === id),
  )
  const picking = agent.picking === 'text'

  return (
    <section className="flex flex-col gap-2">
      <h2>Hide something else</h2>
      {form.hides.length ? (
        <ul>
          {form.hides.map(hide => (
            <li key={hide.id} className={row}>
              <EyeOff className="size-4 shrink-0 text-leaf" />
              <span
                className={cx('min-w-0 flex-1 truncate', hide.kind === 'request' && 'font-mono text-xs')}
                dir="auto"
              >
                {hide.label}
              </span>
              <button
                type="button"
                onClick={() => onChange({ hides: form.hides.filter(({ id }) => id !== hide.id) })}
                className={button('ghost', 'iconSm')}
                aria-label={`Send ${hide.label} after all`}
              >
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          aria-expanded={open === 'text'}
          onClick={() => setOpen(open === 'text' ? null : 'text')}
          className={button()}
        >
          Something on the page
        </button>
        <span data-tip={bodies.length ? undefined : 'Nothing was sent or answered in this report'} className="grid">
          <button
            type="button"
            aria-expanded={open === 'request'}
            disabled={!bodies.length}
            onClick={() => setOpen(open === 'request' ? null : 'request')}
            className={button()}
          >
            Sent or answered data
          </button>
        </span>
      </div>

      {open === 'text' ? (
        <div className="flex flex-col gap-2">
          <button
            type="button"
            disabled={!agent.connected || picking}
            onClick={() => agent.pick('text', ({ label, texts }) => hideText(label, texts))}
            className={button('plain', 'sm')}
          >
            {picking ? 'Click it on the page. Esc to cancel' : 'Click it on the page'}
          </button>
          <div className="flex gap-2">
            <input
              value={typed}
              dir="auto"
              onChange={event => setTyped(event.target.value)}
              onKeyDown={event => {
                if (event.key !== 'Enter' || !typed.trim()) return
                hideText(typed.trim(), [typed])
                setTyped('')
              }}
              placeholder="Or type the words"
              aria-label="Words to hide"
              className={field}
            />
            <button
              type="button"
              disabled={!typed.trim()}
              onClick={() => {
                hideText(typed.trim(), [typed])
                setTyped('')
              }}
              className={button()}
            >
              Hide
            </button>
          </div>
          <p className="text-xs muted">
            Playbug takes the same words out of everywhere in the report.
            {pictures ? ' A screenshot is a picture, so cover it there with Mark up.' : ''}
          </p>
        </div>
      ) : null}
      {open === 'request' ? (
        <ul className="max-h-56 overflow-y-auto rounded-card border border-line bg-surface">
          {bodies.map(({ id, method, url, status }) => {
            const path = new URL(url, 'http://x').pathname
            return (
              <li key={id} className="border-t border-line first:border-t-0">
                <button
                  type="button"
                  onClick={() =>
                    add({ id: crypto.randomUUID(), kind: 'request', label: `${method} ${path}`, exchangeId: id })
                  }
                  className="flex w-full items-center gap-2 px-2.75 py-2 text-start hover:bg-hover"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{sayFailed({ kind: 'request', method, label: path })}</span>
                    <span className="block truncate font-mono text-xs text-muted" dir="ltr">
                      {method} {path} {status || ''}
                    </span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      ) : null}
    </section>
  )
}
