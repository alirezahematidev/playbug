/**
 * Renders assets/playbug.svg into the raster marks the product actually ships.
 *
 *     node scripts/make-icons.mjs
 *
 * Run it after changing the logo. `assets/` is the only copy of the mark — the
 * dashboard reaches it through Vite's publicDir and extension/scripts/pack.mjs
 * copies it into extension/dist/icons — so everything here is generated from the
 * one SVG and never drawn twice.
 *
 * Chrome is the rasteriser. It is already a dependency of the smoke tests, it is
 * the renderer these icons are actually displayed in, and no image library is
 * worth adding to the tree for five files.
 *
 * **The smallest one has no legs.** At 16px they are half a pixel wide and read as dirt around
 * the bug. What is left there is the play button and the bug around it.
 */
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { findChrome, launch, wait } from './lib/cdp.mjs'

const ASSETS = fileURLToPath(new URL('../assets/', import.meta.url))
// Written next to the SVG rather than passed as a data: URL — a data: URL is its
// own opaque origin and cannot load a file:// image, which renders a broken-image
// glyph and looks for all the world like it worked.
const HARNESS = `${ASSETS}.icons.html`

const ICONS = [
  { out: 'playbug-16', size: 16, legs: false },
  { out: 'playbug-32', size: 32 },
  { out: 'playbug-48', size: 48 },
  { out: 'playbug-128', size: 128 },
  // The mark both UIs render inline and both favicons, with pixels to spare on a retina screen.
  { out: 'playbug', size: 512 },
]

const svg = readFileSync(`${ASSETS}playbug.svg`, 'utf8')
const browser = await launch(findChrome())

try {
  for (const { out, size, legs = true } of ICONS) {
    const drawing = (legs ? svg : svg.replace(/<g id="legs"[\s\S]*?<\/g>/, '')).replace(
      /^<svg width="\d+" height="\d+"/,
      '<svg',
    )
    writeFileSync(
      HARNESS,
      `<!doctype html><style>html,body{margin:0;background:transparent}
body{width:${size}px;height:${size}px;display:grid;place-items:center;overflow:hidden}
svg{width:100%;height:100%;display:block}</style>${drawing}`,
    )
    const tab = await browser.newTab(`file://${HARNESS}`)
    await tab.send('Page.enable')
    await tab.send('Emulation.setDeviceMetricsOverride', {
      width: size,
      height: size,
      deviceScaleFactor: 1,
      mobile: false,
    })
    // Without this every icon comes back on a white square instead of transparent.
    await tab.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })
    await wait(800)
    // An SVG that failed to parse leaves an empty document, and a blank 128px PNG
    // looks exactly like a successful run until somebody installs the extension.
    const drawn = await tab.evaluate('return document.querySelector("svg")?.getBoundingClientRect().width > 0')
    if (!drawn) throw new Error(`playbug.svg did not render at ${size}px`)
    const { data } = await tab.send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(`${ASSETS}${out}.png`, Buffer.from(data, 'base64'))
    console.log(`  ${out}.png  ${size}x${size}`)
  }
} finally {
  try {
    unlinkSync(HARNESS)
  } catch {}
  browser.close()
}
