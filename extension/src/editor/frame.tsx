import type { Shot } from '@playbug/core'
import { useEffect, useState } from 'react'
import { Annotate } from '../sidepanel/annotate'

/**
 * The markup step, opened over the page being reported on.
 *
 * The side panel is 360px of somebody's screen. Circling a broken total in a
 * preview that narrow is aiming at a thumbnail, and the point of marking a
 * screenshot is precision — so the editor is also an extension page, injected
 * into the tab as a full-viewport iframe by `content.ts`. Same component, same
 * theme, ten times the width, and the page it is describing is right there
 * behind it.
 *
 * The panel keeps its inline editor for the case this cannot cover: a screenshot
 * pasted while sitting on a tab Playbug does not run on has no page to open over.
 */
export function EditorFrame() {
  const [shot, setShot] = useState<Shot | null>(null)

  useEffect(() => {
    // The opener sends the picture rather than the URL carrying it: a screenshot
    // is megabytes of base64 and a query string is not the place for it.
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === 'playbug:edit' && event.data.shot) setShot(event.data.shot as Shot)
    }
    window.addEventListener('message', onMessage)
    // Announced rather than assumed: the iframe is created and the message is
    // posted from another world, and either can win the race.
    window.parent.postMessage({ type: 'playbug:editor-ready' }, '*')
    return () => window.removeEventListener('message', onMessage)
  }, [])

  const close = (marked?: Shot) => window.parent.postMessage({ type: 'playbug:edited', shot: marked ?? null }, '*')

  if (!shot) return null

  return (
    <div className="grid min-h-dvh place-items-center bg-(--overlay) p-4">
      {/* A sheet, not the whole viewport: the page behind it is the thing being
          described, and covering it entirely loses the context. Wide enough to aim
          at — the panel's 360px is what this exists to escape — and no wider,
          because a screenshot blown up past its own resolution is not easier to
          mark, just bigger. It scrolls rather than overflowing: a full-page
          stitch is several screens tall. */}
      <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-card border border-line-strong bg-raised shadow-(--shadow-pop)">
        <Annotate shot={shot} onSave={marked => close(marked)} onCancel={() => close()} />
      </div>
    </div>
  )
}
