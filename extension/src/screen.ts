import type { Shot } from '@playbug/core'

/** Wider than this and a 4K window becomes a megabyte of base64 for no more detail. */
const MAX_WIDTH = 1600
const SHOT_BUDGET = 400_000

/**
 * A screenshot of a window or a screen, taken through the picker Chrome shows.
 *
 * This is the only capture that can include anything outside the page: DevTools,
 * a second window, the whole desktop. `chrome.tabs.captureVisibleTab`
 * photographs the tab's viewport and nothing else — no browser UI, no DevTools,
 * by design — and no extension API can reach past it. `getDisplayMedia` can,
 * because the person picks what is shared and the picker *is* the consent.
 *
 * Runs in the side panel rather than the service worker: it needs a user gesture
 * and a `<video>` element to pull a frame out of, and a worker has neither.
 */
export async function captureDisplay(): Promise<Shot> {
  const stream = await pickSurface()

  try {
    const frame = await firstFrame(stream)
    const scale = Math.min(1, MAX_WIDTH / frame.videoWidth)
    const w = Math.max(1, Math.round(frame.videoWidth * scale))
    const h = Math.max(1, Math.round(frame.videoHeight * scale))

    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const context = canvas.getContext('2d')
    if (!context) throw new Error('This browser cannot read the captured frame.')
    context.drawImage(frame, 0, 0, w, h)

    let image = canvas.toDataURL('image/webp', 0.9)
    // Same budget as the other captures: eight shots have to fit one capsule, and
    // a base64 payload does not compress on the way up.
    if (image.length > SHOT_BUDGET) image = canvas.toDataURL('image/webp', 0.6)

    return { id: crypto.randomUUID(), t: 0, image, w, h }
  } finally {
    // Both tracks and the element, or Chrome keeps showing "sharing your screen"
    // over an app somebody is trying to reproduce a bug in.
    for (const track of stream.getTracks()) track.stop()
  }
}

/**
 * Chrome's own picker, by whichever route this build has.
 *
 * `chrome.desktopCapture` is the extension-native one: it is not subject to the
 * page-facing rules `getDisplayMedia` carries, it can be told which kinds of
 * surface to offer, and it does not depend on the panel counting as a focused
 * document. `getDisplayMedia` is the fallback — it needs no permission, and it is
 * what works if this ever runs somewhere `chrome.desktopCapture` does not exist.
 */
async function pickSurface(): Promise<MediaStream> {
  const streamId = await chooseDesktopMedia()
  if (streamId) {
    return navigator.mediaDevices.getUserMedia({
      // The constraint shape desktopCapture hands back a stream id for. It is not
      // standard `getUserMedia` and TypeScript's DOM types do not describe it.
      video: {
        mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: streamId },
      },
    } as unknown as MediaStreamConstraints)
  }

  return navigator.mediaDevices.getDisplayMedia({
    // One frame is all this needs, and asking for 60 makes Chrome allocate for a
    // recording nobody wants.
    video: { frameRate: 1 },
    audio: false,
  })
}

/** `null` when the API is absent; a cancelled picker throws, like the other route. */
function chooseDesktopMedia(): Promise<string | null> {
  if (!chrome.desktopCapture?.chooseDesktopMedia) return Promise.resolve(null)
  return new Promise((resolve, reject) => {
    chrome.desktopCapture.chooseDesktopMedia(['screen', 'window'], streamId => {
      // Dismissing the picker answers with an empty id. The caller treats
      // NotAllowedError as "they changed their mind", which is what this is.
      if (!streamId) {
        const cancelled = new Error('The screen picker was dismissed.')
        cancelled.name = 'NotAllowedError'
        return reject(cancelled)
      }
      resolve(streamId)
    })
  })
}

/**
 * A screenshot from somewhere else entirely — pasted, or dropped in.
 *
 * The OS screenshot tools are better at picking a region than anything a browser
 * can offer: macOS ⌘⇧⌃4 puts a precise selection on the clipboard, Windows has
 * Win+Shift+S. Taking those means QA never has to fight a picker for the shape
 * they wanted, and it costs no permission at all — a paste event carries the
 * image with it.
 */
export async function shotFromBlob(blob: Blob): Promise<Shot> {
  const bitmap = await createImageBitmap(blob)
  try {
    const scale = Math.min(1, MAX_WIDTH / bitmap.width)
    const w = Math.max(1, Math.round(bitmap.width * scale))
    const h = Math.max(1, Math.round(bitmap.height * scale))

    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const context = canvas.getContext('2d')
    if (!context) throw new Error('This browser cannot read the pasted image.')
    context.drawImage(bitmap, 0, 0, w, h)

    let image = canvas.toDataURL('image/webp', 0.9)
    if (image.length > SHOT_BUDGET) image = canvas.toDataURL('image/webp', 0.6)
    return { id: crypto.randomUUID(), t: 0, image, w, h }
  } finally {
    bitmap.close()
  }
}

/** The first image on a paste or a drop, if there is one. */
export function imageIn(transfer: DataTransfer | null): Blob | null {
  for (const item of transfer?.items ?? []) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile()
      if (file) return file
    }
  }
  return null
}

/**
 * The first frame with actual pixels in it. `loadedmetadata` fires before the
 * compositor has produced anything, and drawing then gives a black rectangle.
 */
function firstFrame(stream: MediaStream): Promise<HTMLVideoElement> {
  const video = document.createElement('video')
  video.srcObject = stream
  video.muted = true

  return new Promise((resolve, reject) => {
    const fail = setTimeout(() => reject(new Error('The screen capture produced no frame.')), 5000)
    video.onerror = () => {
      clearTimeout(fail)
      reject(new Error('The screen capture could not be read.'))
    }
    video.onloadedmetadata = () => {
      void video.play().then(() => {
        // requestVideoFrameCallback is the one that means "a frame is decoded";
        // where it is missing, two animation frames is the closest thing.
        const ready = () => {
          clearTimeout(fail)
          resolve(video)
        }
        if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(() => ready())
        else requestAnimationFrame(() => requestAnimationFrame(ready))
      }, reject)
    }
  })
}

/**
 * The captured screen, narrowed to the part that matters.
 *
 * Chrome's picker hands over a whole window or screen — it has no notion of a
 * region — so the region is chosen afterwards, on the frame itself. Without this,
 * a screenshot of DevTools is a screenshot of the entire monitor with DevTools
 * somewhere in it, which is the picture nobody can read in a Jira ticket.
 *
 * `box` is in the frame's own pixels. Absent, or too small to be a deliberate
 * drag, means keep the whole thing.
 */
export async function crop(shot: Shot, box?: { x: number; y: number; w: number; h: number }): Promise<Shot> {
  if (!box || box.w < 8 || box.h < 8) return shot

  const image = new Image()
  image.src = shot.image
  await image.decode()

  const w = Math.min(Math.round(box.w), image.naturalWidth)
  const h = Math.min(Math.round(box.h), image.naturalHeight)
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const context = canvas.getContext('2d')
  // A crop that cannot be drawn is not worth losing the capture over.
  if (!context) return shot
  context.drawImage(image, Math.round(box.x), Math.round(box.y), w, h, 0, 0, w, h)

  let cropped = canvas.toDataURL('image/webp', 0.9)
  if (cropped.length > SHOT_BUDGET) cropped = canvas.toDataURL('image/webp', 0.6)
  return { ...shot, image: cropped, w, h }
}
