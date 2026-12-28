import type { Shot } from '@playbug/core'
import { Crop } from 'lucide-react'
import { useState } from 'react'
import { Dialog, Empty } from '../components/ui'
import { duration } from '../lib/format'

/**
 * What replay cannot reconstruct: a rendering bug, a canvas, a native control.
 * QA dragged a box around each of these, so every one is deliberate.
 */
export function ShotsPanel({ shots }: { shots: Shot[] }) {
  const [open, setOpen] = useState<number | null>(null)

  if (!shots.length) {
    return (
      <Empty
        icon={<Crop className="size-5" />}
        title="No screenshots"
        body="QA can drag a box around anything on the page from the extension panel — during a recording or on its own."
      />
    )
  }

  const shown = open === null ? null : shots[open]

  return (
    <>
      <ul className="grid gap-3 p-4 sm:grid-cols-2">
        {shots.map((shot, index) => (
          <li key={shot.id}>
            <button
              type="button"
              onClick={() => setOpen(index)}
              className="group grid w-full gap-0 overflow-hidden rounded-[var(--radius-card)] border border-[var(--border)] bg-[var(--surface)] text-left transition-colors hover:border-[var(--accent)] focus-visible:border-[var(--accent)]"
            >
              {/* Fixed aspect box: the images vary wildly in shape and a grid of
                  raw <img> reflows the whole tab as each one decodes. */}
              <span className="block aspect-[16/10] overflow-hidden subtle">
                <img
                  src={shot.image}
                  alt={`Screenshot ${index + 1}`}
                  className="size-full object-contain transition-transform group-hover:scale-[1.02]"
                />
              </span>
              <span className="flex items-center gap-2 border-t border-[var(--border)] px-3 py-2 text-xs">
                <span className="font-medium">Screenshot {index + 1}</span>
                <span className="flex-1" />
                <span className="font-mono muted tabular-nums">
                  {shot.w}×{shot.h}
                </span>
                <span className="font-mono muted tabular-nums">{duration(shot.t)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>

      <Dialog
        open={shown !== null}
        onOpenChange={next => setOpen(next ? open : null)}
        title={open === null ? 'Screenshot' : `Screenshot ${open + 1}`}
        description={shown ? `${shown.w}×${shown.h}, taken ${duration(shown.t)} in` : undefined}
        wide
      >
        {/* w-auto, not w-full: a shot of one button is 90px wide and blowing it
            up to the dialog turns a crisp crop into mush. */}
        {shown ? (
          <img
            src={shown.image}
            alt={`Screenshot ${(open ?? 0) + 1}`}
            className="mx-auto block max-h-[70dvh] w-auto max-w-full rounded-lg object-contain"
          />
        ) : null}
      </Dialog>
    </>
  )
}
