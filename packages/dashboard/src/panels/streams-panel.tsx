import { type StreamFrame, streamConnections } from '@playbug/core'
import { ArrowDownLeft, ArrowUpRight, ChevronRight, Plug, PlugZap, RadioTower, TriangleAlert } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useMemo, useState } from 'react'
import { Code } from '../components/code'
import { Badge, cn, Empty } from '../components/ui'
import { duration, pathOf, prettyJson } from '../lib/format'

const kindIcon: Record<StreamFrame['kind'], React.ReactNode> = {
  open: <PlugZap className="size-3 text-leaf" />,
  in: <ArrowDownLeft className="size-3 text-info" />,
  out: <ArrowUpRight className="size-3 muted" />,
  close: <Plug className="size-3 muted" />,
  error: <TriangleAlert className="size-3 text-danger" />,
}

const kindLabel: Record<StreamFrame['kind'], string> = {
  open: 'opened',
  in: 'received',
  out: 'sent',
  close: 'closed',
  error: 'error',
}

/**
 * WebSocket and EventSource traffic, one block per connection. Split by
 * connection rather than shown as one list because two sockets on the same
 * endpoint interleave into something nobody can read.
 */
export function StreamsPanel({ frames }: { frames: StreamFrame[] }) {
  const connections = useMemo(() => streamConnections(frames), [frames])
  const [openId, setOpenId] = useState<string | null>(connections[0]?.[0]?.c ?? null)

  if (!connections.length) {
    return (
      <Empty
        icon={<RadioTower className="size-5" />}
        title="No stream traffic recorded"
        body="WebSocket and server-sent events are recorded whenever the page opens one. This session opened none."
      />
    )
  }

  return (
    <div className="grid gap-2 p-4">
      {connections.map(connection => (
        <Connection
          key={connection[0]?.c}
          frames={connection}
          open={openId === connection[0]?.c}
          onToggle={() => setOpenId(openId === connection[0]?.c ? null : (connection[0]?.c ?? null))}
        />
      ))}
    </div>
  )
}

function Connection({ frames, open, onToggle }: { frames: StreamFrame[]; open: boolean; onToggle: () => void }) {
  const first = frames[0]
  if (!first) return null
  const last = frames[frames.length - 1]
  const received = frames.filter(frame => frame.kind === 'in').length
  const sent = frames.filter(frame => frame.kind === 'out').length
  const closed = frames.find(frame => frame.kind === 'close')
  const failed = frames.some(frame => frame.kind === 'error')

  return (
    <div className="overflow-hidden rounded-lg border border-[var(--border)]">
      <button
        type="button"
        onClick={onToggle}
        className="grid w-full grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1 px-3 py-2 text-left transition-colors hover:bg-[var(--surface-sunken)] sm:grid-cols-[auto_1fr_auto]"
      >
        <ChevronRight className={cn('size-3 shrink-0 transition-transform', open && 'rotate-90')} />
        <span className="grid gap-0.5">
          <span className="truncate font-mono text-xs" data-cut={first.url}>
            {pathOf(first.url)}
          </span>
          <span className="text-[11px] muted">
            {first.transport === 'websocket' ? 'WebSocket' : 'Server-sent events'} · {duration(first.t)} →{' '}
            {duration(last?.t ?? first.t)}
          </span>
        </span>
        <span className="col-span-2 flex items-center justify-end gap-1.5 text-[11px] tabular-nums muted sm:col-span-1">
          {failed ? <Badge tone="error">error</Badge> : null}
          {closed ? <Badge>closed {closed.code ?? ''}</Badge> : null}
          <span>↓{received}</span>
          {sent ? <span>↑{sent}</span> : null}
        </span>
      </button>

      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="overflow-hidden border-t border-[var(--border)] bg-[var(--surface-sunken)]"
          >
            <ul className="grid gap-1.5 p-3">
              {frames.map((frame, index) => (
                // oxlint-disable-next-line react/no-array-index-key -- a stored capsule is immutable, and frames carry no id.
                <Frame key={index} frame={frame} />
              ))}
            </ul>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}

function Frame({ frame }: { frame: StreamFrame }) {
  const payload = frame.data ? prettyJson(frame.data) : null
  return (
    <li className="grid grid-cols-[3.5rem_1rem_1fr] items-start gap-2 text-xs">
      <span className="pt-0.5 text-right tabular-nums muted">{duration(frame.t)}</span>
      <span className="pt-0.5" data-tip={kindLabel[frame.kind]}>
        {kindIcon[frame.kind]}
      </span>
      <span className="grid min-w-0 gap-1">
        {frame.event ? <span className="font-mono text-[11px] text-[var(--accent)]">{frame.event}</span> : null}
        {payload ? (
          <Code code={payload.code} lang={payload.lang} maxHeight="12rem" />
        ) : (
          <span className="muted">
            {kindLabel[frame.kind]}
            {frame.kind === 'close' && frame.code ? ` (${frame.code})` : ''}
            {frame.truncated ? ' — payload not recorded (binary, or over the frame cap)' : ''}
          </span>
        )}
      </span>
    </li>
  )
}
