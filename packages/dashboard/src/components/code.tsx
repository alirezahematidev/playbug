import { useEffect, useState } from 'react'
import { highlight } from '../lib/highlight'
import { CopyButton, cn } from './ui'

export function Code({
  code,
  lang = 'json',
  maxHeight = '22rem',
  className,
  copy = true,
}: {
  code: string
  lang?: string
  maxHeight?: string
  className?: string
  copy?: boolean
}) {
  const [html, setHtml] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    // Very large bodies are not worth tokenising — nobody reads 400 kB of JSON.
    if (code.length > 120_000) {
      setHtml(null)
      return
    }
    highlight(code, lang)
      .then(result => live && setHtml(result))
      .catch(() => live && setHtml(null))
    return () => {
      live = false
    }
  }, [code, lang])

  if (!code) return <p className="px-3 py-2 text-xs muted">No body captured.</p>

  return (
    <div className={cn('group relative', className)}>
      {copy ? (
        <div className="absolute top-1.5 right-1.5 z-10 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 no-hover:opacity-100">
          <CopyButton value={code} />
        </div>
      ) : null}
      <div
        className="overflow-auto rounded-lg border border-[var(--border)] bg-[var(--surface-sunken)] p-3 font-mono text-xs leading-relaxed"
        style={{ maxHeight }}
      >
        {html ? (
          <div
            // oxlint-disable-next-line react/no-danger -- shiki returns highlighted markup and escapes the source it is given.
            dangerouslySetInnerHTML={{ __html: html }}
            // Prose, a sentence for an agent. Code keeps its lines, and scrolls.
            className={cn(lang === 'text' && '[&_pre]:whitespace-pre-wrap')}
          />
        ) : (
          <pre className="whitespace-pre-wrap break-all">{code}</pre>
        )}
      </div>
    </div>
  )
}
