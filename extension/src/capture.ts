import { ask } from './tabs'

/**
 * A screenshot is the one payload gzip cannot help with: base64 of already
 * compressed pixels only loses its own 33% overhead, so a PNG shot reaches the
 * server at roughly its file size — measured, a 1.1 MB capture arrives as 1.1 MB
 * and busts a 1 MiB proxy limit on its own. WebP at q0.9 is the same screenshot
 * at about a seventh of that (157 KB for the same capture), which is what lets a
 * bug report carry several attachments.
 *
 * No feature detection: convertToBlob falls back to PNG for a type a browser does
 * not know, so the worst case is what this did before.
 */
const SHOT_BUDGET = 400_000

/** FileReader does not exist in a service worker, so base64 is done by hand. */
async function toDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  // Chunked: String.fromCharCode is a spread, and a whole screenshot at once
  // overflows the argument limit.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return `data:${blob.type};base64,${btoa(binary)}`
}

/**
 * captureVisibleTab always hands back the whole viewport; the box QA dragged is
 * applied here so the pixels outside it never reach the panel, let alone the
 * server. The shot arrives in device pixels and the rect in CSS pixels, so the
 * scale comes from the image itself rather than from a devicePixelRatio the page
 * may have changed since.
 */
export async function cropShot(
  dataUrl: string,
  rect: { x: number; y: number; w: number; h: number; viewportWidth: number },
): Promise<{ image: string; w: number; h: number }> {
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob())
  const scale = bitmap.width / rect.viewportWidth
  const w = Math.max(1, Math.round(rect.w * scale))
  const h = Math.max(1, Math.round(rect.h * scale))
  const canvas = new OffscreenCanvas(w, h)
  const context = canvas.getContext('2d')
  if (!context) throw new Error('This browser cannot crop the screenshot.')
  context.drawImage(bitmap, Math.round(rect.x * scale), Math.round(rect.y * scale), w, h, 0, 0, w, h)
  bitmap.close()
  let blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.9 })
  // A shot still this big is a 4K viewport's worth of screen; quality is worth
  // less to the report than the upload getting there at all.
  if (blob.size > SHOT_BUDGET) blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.6 })
  return { image: await toDataUrl(blob), w, h }
}

/**
 * Chrome allows two `captureVisibleTab` calls a second and throws for the third,
 * so a stitched page is paced rather than raced. Eight viewport-heights at this
 * pace is about five seconds, which is the trade: a taller page is cut off at the
 * bottom rather than taking half a minute.
 */
const CAPTURE_INTERVAL_MS = 600
const MAX_STEPS = 8

/** A stitched page can be enormous; past this it is scaled down rather than dropped. */
const MAX_STITCH_HEIGHT = 6000

const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/**
 * The whole scrollable page, scrolled past the viewport and stitched.
 *
 * `chrome.tabs.captureVisibleTab` photographs the visible area and nothing else,
 * and the alternative — `Page.captureScreenshot` with `captureBeyondViewport` —
 * needs the `debugger` permission and puts a "DevTools is debugging this tab"
 * bar across the app QA is filing a bug about. So: scroll, capture, repeat,
 * compose.
 *
 * ponytail: a fixed header repeats once per slice and lazily loaded images may
 * arrive mid-stitch. Hiding fixed elements means editing the page under someone
 * who is mid-bug-report, which is worse than a repeated header — and the seam is
 * visible for what it is. Revisit only if QA complains about the header, not
 * because it is imperfect.
 */
export async function fullPageShot(tabId: number): Promise<{ image: string; w: number; h: number }> {
  // The capture is per window, and the panel knows the tab; asking Chrome which
  // window that tab is in beats trusting whichever window is focused.
  const { windowId } = await chrome.tabs.get(tabId)
  const metrics = await ask<{ scrollHeight: number; innerHeight: number; innerWidth: number; scrollY: number }>(tabId, {
    type: 'playbug:metrics',
  })
  if (!metrics) throw new Error('Playbug is not running on this page, so it cannot be scrolled.')

  const { scrollHeight, innerHeight, innerWidth, scrollY: startedAt } = metrics
  const steps = Math.min(Math.ceil(scrollHeight / innerHeight), MAX_STEPS)

  const slices: { bitmap: ImageBitmap; y: number }[] = []
  let scale = 1
  try {
    for (let step = 0; step < steps; step++) {
      const at = await ask<{ y: number }>(tabId, { type: 'playbug:scrollTo', y: step * innerHeight })
      if (step) await pause(CAPTURE_INTERVAL_MS)
      const shot = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' })
      const bitmap = await createImageBitmap(await (await fetch(shot)).blob())
      // From the image itself, so an emulated device or a zoomed page is right.
      scale = bitmap.width / innerWidth
      slices.push({ bitmap, y: at?.y ?? step * innerHeight })
      // The page ran out before the step count did.
      if ((at?.y ?? 0) + innerHeight >= scrollHeight) break
    }

    const captured = Math.min(scrollHeight, (slices.at(-1)?.y ?? 0) + innerHeight)
    const shrink = Math.min(1, MAX_STITCH_HEIGHT / (captured * scale))
    const w = Math.max(1, Math.round(innerWidth * scale * shrink))
    const h = Math.max(1, Math.round(captured * scale * shrink))
    const canvas = new OffscreenCanvas(w, h)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('This browser cannot stitch the screenshot.')
    for (const slice of slices) {
      // Later slices overlap earlier ones at the bottom of a short page; drawing
      // in order means the overlap is covered by the newer, correct pixels.
      context.drawImage(
        slice.bitmap,
        0,
        Math.round(slice.y * scale * shrink),
        w,
        Math.round(slice.bitmap.height * shrink),
      )
    }

    let blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.9 })
    if (blob.size > SHOT_BUDGET) blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.6 })
    return { image: await toDataUrl(blob), w, h }
  } finally {
    for (const slice of slices) slice.bitmap.close()
    // Put the page back where QA left it, whatever happened above.
    await ask(tabId, { type: 'playbug:scrollTo', y: startedAt })
  }
}
