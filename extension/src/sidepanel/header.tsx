import { environmentLabels } from '@playbug/core/browser'
import { TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import type { Connection, Place, Workspace } from '../config'
import { Tag, type Tone } from './bits'
import { button, cx, quiet } from './look'

const ENVIRONMENTS: Record<Place['site']['environment'], Tone> = {
  // The one where pressing things is not free.
  production: 'warning',
  staging: 'info',
  dev: 'plain',
  local: 'plain',
}

export type TabName = 'report' | 'queue'

export function Header({
  place,
  host,
  workspace,
  tab,
  onTab,
  queued,
  onSettings,
}: {
  place: Place | null
  host: string
  workspace: Workspace
  tab: TabName
  onTab: (tab: TabName) => void
  queued: number
  onSettings: () => void
}) {
  const tabs = [
    { id: 'report' as const, name: 'Report', count: 0 },
    { id: 'queue' as const, name: 'Queue', count: queued },
  ]
  return (
    <div className="shrink-0">
      <header className="flex items-center gap-2 px-3 pt-2.5">
        <img src="/playbug.png" alt="" width={24} height={24} className="size-6 shrink-0 rounded-md" />
        <span className="min-w-0 truncate font-semibold">
          {place?.project.name ?? (host || workspace.workspaceName)}
        </span>
        {place ? (
          <Tag tone={ENVIRONMENTS[place.site.environment]}>{environmentLabels[place.site.environment]}</Tag>
        ) : null}
        <span className="flex-1" />
        <button
          type="button"
          onClick={onSettings}
          className={button('ghost', 'icon')}
          aria-label={`${workspace.user.name}, settings`}
        >
          <span className="grid size-6.5 place-items-center rounded-full bg-leaf-wash text-xs font-medium text-leaf">
            {[...workspace.user.name][0]?.toUpperCase()}
          </span>
        </button>
      </header>
      <nav className="flex gap-4.5 border-b border-line px-3.5" aria-label="Playbug">
        {tabs.map(({ id, name, count }) => (
          <button
            key={id}
            type="button"
            onClick={() => onTab(id)}
            aria-current={id === tab ? 'page' : undefined}
            className={cx(
              '-mb-px border-b-2 pt-2 pb-2.25 font-medium transition-colors',
              id === tab ? 'border-accent' : 'border-transparent text-muted hover:text-fg',
            )}
          >
            {name}
            {count ? <span className="text-muted"> {count}</span> : null}
          </button>
        ))}
      </nav>
    </div>
  )
}

/** The server is out of reach, or wants a newer extension. Recording carries on with what is known. */
export function Trouble({ connection, onRetry }: { connection: Connection; onRetry: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  return (
    <div className="flex shrink-0 items-start gap-2 border-b border-line bg-warning-wash px-3.5 py-2 text-xs text-warning">
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0 flex-1" role="status">
        {connection.error}
      </span>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setBusy(true)
          void onRetry().finally(() => setBusy(false))
        }}
        className={cx(quiet, 'shrink-0')}
      >
        {busy ? 'Trying…' : 'Try again'}
      </button>
    </div>
  )
}
