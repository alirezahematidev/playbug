import type { ReactNode } from 'react'
import { mounted } from '../lib/mount'
import { Branch } from './branch'

/** The screens somebody sees before they are in: one form, and nothing to click past it. */
export function Door({ title, body, children }: { title: string; body?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[minmax(26rem,1fr)_minmax(0,1.15fr)]">
      <main className="relative grid place-items-center px-6 py-10">
        <div className="grid w-full max-w-xs gap-6">
          <header className="flex items-center gap-3">
            <img src={mounted('/playbug.png')} alt="" width={44} height={44} className="size-11 shrink-0 rounded-lg" />
            <div className="grid min-w-0 gap-0.5">
              <h1 className="text-xl leading-tight font-semibold" dir="auto">
                {title}
              </h1>
              {body ? <p className="text-xs leading-relaxed muted">{body}</p> : null}
            </div>
          </header>
          {children}
        </div>
      </main>
      <div className="relative hidden overflow-hidden border-l border-line bg-surface bg-[image:var(--sky)] lg:block">
        <Branch className="absolute inset-0 size-full" />
      </div>
    </div>
  )
}
