import { sayFailed } from '@playbug/core/browser'
import { Back, Body } from './bits'
import { row } from './look'
import { Select } from './ui/select'
import type { Agent } from './useAgent'

const FORCES = [
  { value: 'live', label: 'Normal', hint: 'As it is' },
  { value: 'slow', label: 'Slow', hint: 'Comes 3 seconds late' },
  { value: 'fail', label: 'Broken', hint: 'The server fails' },
  { value: 'empty', label: 'Empty', hint: 'Comes back with nothing in it' },
  { value: 'offline', label: 'Offline', hint: 'As if the internet dropped' },
] as const

/** `GET /api/products`, in words. */
const said = (key: string): string => {
  const [method = 'GET', ...address] = key.split(' ')
  return sayFailed({ kind: 'request', method, label: address.join(' ') })
}

type Force = (typeof FORCES)[number]['value']

/** What an app looks like when its server lets it down, without a developer to break it. */
export function Endpoints({ agent, onBack }: { agent: Agent; onBack: () => void }) {
  return (
    <>
      <Back title="Break something on purpose" onBack={onBack} />
      <Body>
        <p className="muted">
          See what the page does when its server is slow or broken. Only you see it, and it stops when the page reloads.
          Nothing on the server changes.
        </p>
        {agent.state.endpoints.length ? (
          <ul>
            {agent.state.endpoints.slice(0, 40).map(({ key, force }) => (
              <li key={key} className={row}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{said(key)}</span>
                  <code className="block truncate font-mono text-xs text-muted" data-cut={key}>
                    {key}
                  </code>
                </span>
                <Select<Force>
                  size="sm"
                  value={(force ?? 'live') as Force}
                  onChange={next => agent.send({ type: 'setForce', key, force: next === 'live' ? undefined : next })}
                  aria-label={`${said(key)}: what should happen`}
                  className="w-24 shrink-0"
                  options={FORCES.map(option => ({ ...option, tone: option.value === 'live' ? 'default' : 'warn' }))}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs muted">
            Playbug has seen nothing to change here yet. Use the page a little, and come back.
          </p>
        )}
      </Body>
    </>
  )
}
