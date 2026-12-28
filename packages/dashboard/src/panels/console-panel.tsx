import type { LogEntry } from '@playbug/core'
import { ArrowUpRight, TerminalSquare } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Highlighted } from '../components/highlighted'
import { Button, CopyButton, cn, Disclosure, Empty, SearchField } from '../components/ui'
import { useStacks } from '../lib/api'
import { useOpenSession } from '../session/context'
import { clock, usePlayback } from '../session/playback'

/**
 * `index-B4f2.js:1:48213` is not something anyone can act on. When the build's source maps
 * were uploaded the frames are rewritten to real files. The bundled trace stays one press
 * away, because now and then it is the one somebody wants.
 */
function Stack({ raw, mapped, open }: { raw: string; mapped?: string; open: boolean }) {
  const [bundled, setBundled] = useState(false)
  const text = mapped && !bundled ? mapped : raw
  return (
    <Disclosure
      open={open}
      className="mt-1"
      summaryClass="w-fit text-2xs muted"
      summary={<>Stack{mapped ? <span className="text-leaf">source-mapped</span> : null}</>}
    >
      <pre className="mt-1 overflow-auto rounded-[var(--radius-control)] bg-sunken p-2.5 text-2xs leading-relaxed muted">
        {text}
      </pre>
      <div className="mt-1 flex items-center gap-1">
        <CopyButton value={text} size="xs" />
        {mapped ? (
          <Button size="xs" variant="ghost" onClick={() => setBundled(current => !current)}>
            {bundled ? 'Show source-mapped' : 'Show the bundled trace'}
          </Button>
        ) : null}
      </div>
    </Disclosure>
  )
}

const tone: Record<LogEntry['level'], string> = {
  error: 'text-danger',
  warn: 'text-warning',
  info: 'text-info',
  log: 'subtle',
  debug: 'subtle',
}
const levels = ['error', 'warn', 'info', 'log', 'debug'] as const

export function ConsolePanel({ focus }: { focus?: number }) {
  const { capsule, causes, open } = useOpenSession()
  const { logs } = capsule
  const playback = usePlayback()
  const [level, setLevel] = useState<LogEntry['level'] | null>(null)
  const [text, setText] = useState('')
  const row = useRef<HTMLDivElement>(null)
  const { data: resolved } = useStacks(
    capsule.id,
    logs.some(log => Boolean(log.stack)),
  )
  // Keyed by its place in the whole console, which is what the server and a link go by.
  const rows = useMemo(() => {
    const needle = text.trim().toLowerCase()
    return logs
      .map((log, index) => ({ log, index }))
      .filter(({ log }) => (!level || log.level === level) && (!needle || log.text.toLowerCase().includes(needle)))
  }, [logs, level, text])

  useEffect(() => {
    if (focus !== undefined) row.current?.scrollIntoView({ block: 'center' })
  }, [focus])

  if (!logs.length) {
    return (
      <Empty
        icon={<TerminalSquare className="size-5" />}
        title="The console stayed quiet"
        body="The page logged nothing while this was recorded."
      />
    )
  }
  return (
    <>
      <div className="sticky top-0 z-[1] flex flex-wrap items-center gap-1.5 border-b border-line bg-canvas px-4 py-2">
        <SearchField size="sm" value={text} onChange={setText} label="Search the console" className="min-w-40 flex-1" />
        {levels.map(name => {
          const count = logs.filter(log => log.level === name).length
          return count ? (
            <button
              key={name}
              type="button"
              aria-pressed={level === name}
              onClick={() => setLevel(level === name ? null : name)}
              className={cn(
                'h-6 rounded-md border px-2 text-xs transition-colors',
                level === name ? 'border-accent bg-accent-wash text-accent' : 'border-line hover:bg-hover',
                level !== name && tone[name],
              )}
            >
              {name} <span className="tabular-nums opacity-70">{count}</span>
            </button>
          ) : null
        })}
      </div>
      <div className="font-mono text-xs">
        {rows.map(({ log, index }) => {
          const cause = causes.find(entry => entry.logIndex === index)
          return (
            <div
              key={index}
              ref={index === focus ? row : undefined}
              className={cn(
                'grid grid-cols-[2.75rem_minmax(0,1fr)] gap-3 border-b border-line px-4 py-2',
                log.level === 'error' && 'bg-danger-wash/60',
                index === focus && 'bg-accent-wash outline outline-1 -outline-offset-1 outline-accent',
              )}
            >
              <button
                type="button"
                data-tip="Show this moment"
                onClick={() => playback?.seek(log.t, false)}
                className="h-fit text-left tabular-nums subtle hover:text-accent hover:underline"
              >
                {clock(log.t)}
              </button>
              <div className="min-w-0">
                <p dir="auto" className={cn('break-words whitespace-pre-wrap', log.level !== 'log' && tone[log.level])}>
                  <Highlighted text={log.text} find={text.trim()} />
                </p>
                {cause ? (
                  <button
                    type="button"
                    disabled={!cause.exchangeId}
                    onClick={() => open('network', { req: cause.exchangeId, path: cause.path })}
                    className="group mt-1.5 flex items-start gap-1.5 text-left font-sans text-xs text-accent"
                  >
                    <ArrowUpRight className="mt-0.5 size-3.5 shrink-0" />
                    <span className="group-hover:underline">{cause.text}</span>
                  </button>
                ) : null}
                {log.stack ? (
                  <Stack
                    raw={log.stack}
                    mapped={resolved?.stacks[index]}
                    open={index === focus || log.level === 'error'}
                  />
                ) : null}
              </div>
            </div>
          )
        })}
        {rows.length ? null : <p className="px-4 py-8 text-center font-sans text-xs muted">Nothing here matches.</p>}
      </div>
    </>
  )
}
