// Assembles the loadable extension: manifest, the page agent, and the icon set.
import { copyFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
copyFileSync(`${root}manifest.json`, `${root}dist/manifest.json`)
copyFileSync(`${root}../packages/agent/dist/injected.js`, `${root}dist/injected.js`)

// Chrome wants the toolbar/management/store sizes as real files; assets/ is the
// single source for them and for the dashboard, so they are copied, never forked.
mkdirSync(`${root}dist/icons`, { recursive: true })
for (const size of [16, 32, 48, 128]) {
  copyFileSync(`${root}../assets/playbug-${size}.png`, `${root}dist/icons/playbug-${size}.png`)
}
// The side panel renders the wordmark from this one.
copyFileSync(`${root}../assets/playbug.png`, `${root}dist/playbug.png`)
console.log('  extension packed into dist/')
