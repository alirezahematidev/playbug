import type { Shot } from '@playbug/core'
import { useCallback, useEffect, useRef, useState } from 'react'
import { dropShot, keepShot, SHOTS } from '../gathered'
import { captureDisplay, crop, imageIn, shotFromBlob } from '../screen'
import type { Agent } from './useAgent'
import { useStored } from './useStored'

const NONE: Shot[] = []

/**
 * The screenshots for the next report. On disk rather than in here, because the panel
 * closes whenever its window loses it, and the OS screenshot tool is one of the things
 * that takes it.
 */
export function useTray({ connected, send, setError, setCapturing }: Agent) {
  const shots = useStored<Shot[]>(SHOTS, NONE)
  /** A captured screen, or a pasted picture, waiting to be cropped or kept. */
  const [pending, setPending] = useState<Shot | null>(null)
  /** Something is being dragged over the panel, so the drop target can say so. */
  const [dragging, setDragging] = useState(false)

  const failed = useCallback(
    (what: string) => (error: unknown) => {
      console.warn(`[playbug] ${what}:`, error)
      setError(`${what}: ${(error as Error).message}`)
    },
    [setError],
  )

  const take = useCallback(
    (blob: Blob | null) => {
      if (!blob) return
      setError(null)
      void shotFromBlob(blob).then(setPending).catch(failed('That image could not be read'))
    },
    [failed, setError],
  )

  /**
   * A window or a screen, so DevTools and anything else outside the page can be in it. It
   * arrives whole, because Chrome's picker hands over a surface and not a region, so it
   * goes through the crop step.
   */
  const screen = useCallback(async () => {
    setError(null)
    setCapturing(true)
    try {
      setPending(await captureDisplay())
    } catch (error) {
      // Dismissing Chrome's picker is a decision and not a failure, and it arrives as the
      // same rejection as a real problem.
      const { name } = error as Error
      if (name !== 'NotAllowedError' && name !== 'AbortError') failed('The screen could not be captured')(error)
    } finally {
      setCapturing(false)
    }
  }, [failed, setCapturing, setError])

  // The OS screenshot tools pick a region better than any browser API can, and a paste
  // carries the picture with it, so this needs no permission and no picker.
  const taking = useRef(take)
  taking.current = take
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const image = imageIn(event.clipboardData)
      if (!image) return
      event.preventDefault()
      taking.current(image)
    }
    // dragenter and dragleave both fire when the pointer crosses a child element, so a
    // plain boolean flickers while somebody is still holding the file. Counted instead.
    let depth = 0
    const onDrop = (event: DragEvent) => {
      // Always, or the browser opens the dropped file in the panel.
      event.preventDefault()
      depth = 0
      setDragging(false)
      taking.current(imageIn(event.dataTransfer))
    }
    const onEnter = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes('Files')) return
      depth++
      setDragging(true)
    }
    const onLeave = () => {
      depth = Math.max(0, depth - 1)
      if (!depth) setDragging(false)
    }
    const allow = (event: DragEvent) => event.preventDefault()
    document.addEventListener('paste', onPaste)
    document.addEventListener('drop', onDrop)
    document.addEventListener('dragover', allow)
    document.addEventListener('dragenter', onEnter)
    document.addEventListener('dragleave', onLeave)
    return () => {
      document.removeEventListener('paste', onPaste)
      document.removeEventListener('drop', onDrop)
      document.removeEventListener('dragover', allow)
      document.removeEventListener('dragenter', onEnter)
      document.removeEventListener('dragleave', onLeave)
    }
  }, [])

  return {
    shots,
    pending,
    dragging,
    take,
    screen,
    remove: useCallback((id: string) => void dropShot(id).catch(failed('It could not be removed')), [failed]),
    replace: useCallback((shot: Shot) => void keepShot(shot).catch(failed('The marks were not kept')), [failed]),
    /**
     * Marks one up over the page, when there is a page to open over: 360px is a thumbnail
     * to aim at and the tab is not. False when it has to be done in here.
     */
    markUp: useCallback(
      (shot: Shot): boolean => {
        if (connected) send({ type: 'edit', shot })
        return connected
      },
      [connected, send],
    ),
    /** Keeps the pending one, cropped to `box` in its own pixels, or whole. */
    keepPending: useCallback(
      (box?: { x: number; y: number; w: number; h: number }) => {
        if (!pending) return
        setPending(null)
        void crop(pending, box).then(keepShot).catch(failed('The screenshot was not kept'))
      },
      [failed, pending],
    ),
    dropPending: useCallback(() => setPending(null), []),
  }
}

export type Tray = ReturnType<typeof useTray>
