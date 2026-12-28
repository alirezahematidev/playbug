/**
 * One version number, three manifests. release-it bumps the root; this pushes
 * that number into the two things a user actually installs.
 *
 *     node scripts/sync-version.mjs 1.4.0
 *
 * The extension is the reason this exists. `manifest.json` takes one to four
 * dot-separated integers and nothing else — no `v`, no `-rc.1` — and Chrome
 * refuses to load the extension at all if it sees one. So a prerelease keeps the
 * numeric part in `version` and the full string in `version_name`, which is what
 * the panel and every bug report show.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const read = file => JSON.parse(readFileSync(path.join(ROOT, file), 'utf8'))
const write = (file, value) => writeFileSync(path.join(ROOT, file), `${JSON.stringify(value, null, 2)}\n`)

const version = process.argv[2] ?? read('package.json').version
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error(`Not a version: ${version}`)
  process.exit(1)
}

const [numeric] = version.split('-')
for (const part of numeric.split('.')) {
  if (Number(part) > 65535) {
    console.error(`Chrome refuses a manifest version part over 65535: ${numeric}`)
    process.exit(1)
  }
}

const cli = read('packages/cli/package.json')
cli.version = version
write('packages/cli/package.json', cli)

const manifest = read('extension/manifest.json')
manifest.version = numeric
// Only set when they differ: a stray version_name equal to version is noise in
// chrome://extensions.
if (numeric === version) delete manifest.version_name
else manifest.version_name = version
write('extension/manifest.json', manifest)

console.log(`  ${cli.name} ${version}\n  extension ${numeric}${numeric === version ? '' : ` (${version})`}`)
