/**
 * Builds the artefacts QA and an IT admin actually install:
 *
 *   extension/package/playbug-extension-<version>.zip   load unpacked, or upload to the Web Store
 *   extension/package/playbug-extension-<version>.crx   signed, for the enterprise-policy route
 *   extension/package/update.xml                            the update manifest that route needs
 *
 * Chrome does the signing. Hand-rolling CRX3 means hand-rolling a protobuf
 * header, and `--pack-extension` is the same code path as the "Pack extension"
 * button on chrome://extensions.
 *
 *     node scripts/package-extension.mjs [--base-url https://playbug.acme.com] [--zip-only]
 *
 * `--zip-only` is for where there is no Chrome and no key, which is how the npm package is made. That zip
 * loads by hand, and its id depends on the folder it was unzipped into.
 *
 * All of it is copied beside the built dashboard as well, which is where a server looks for
 * what Settings → Install offers. The next build of the CLI clears it from there, so a
 * server never hands out a package older than itself.
 *
 * The signing key lives at extension/playbug.pem and is gitignored. It is
 * generated on first run and must be kept: the extension's ID is derived from
 * it, and a new key means a new ID, which means every policy and allowlist
 * pointing at the old one stops matching.
 */
import { execFileSync } from 'node:child_process'
import { createHash, createPublicKey, generateKeyPairSync } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const DIST = path.join(ROOT, 'extension/dist')
const OUT = path.join(ROOT, 'extension/package')
const HOSTED = path.join(ROOT, 'packages/cli/public/dashboard')
const ZIP_ONLY = process.argv.includes('--zip-only')
const KEY = process.env.PLAYBUG_CRX_KEY ?? path.join(ROOT, 'extension/playbug.pem')

const baseUrlFlag = process.argv.indexOf('--base-url')
const BASE_URL = (baseUrlFlag === -1 ? 'https://example.invalid/playbug' : process.argv[baseUrlFlag + 1]).replace(
  /\/$/,
  '',
)

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH
  const candidates = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
  const cache = path.join(process.env.HOME ?? '', '.cache/puppeteer/chrome')
  if (existsSync(cache)) {
    for (const build of readdirSync(cache).sort().reverse()) {
      candidates.push(
        path.join(
          cache,
          build,
          'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        ),
        path.join(
          cache,
          build,
          'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
        ),
        path.join(cache, build, 'chrome-linux64/chrome'),
      )
    }
  }
  return candidates.find(existsSync) ?? null
}

/**
 * The ID is the first 128 bits of SHA-256 over the DER public key, written in
 * base16 with a–p instead of 0–f. Chrome prints it, but it is needed here for
 * update.xml and the install doc, so it is derived rather than scraped.
 */
function extensionId(keyPem) {
  const der = createPublicKey(keyPem).export({ type: 'spki', format: 'der' })
  const digest = createHash('sha256').update(der).digest('hex').slice(0, 32)
  return [...digest].map(c => String.fromCharCode(97 + Number.parseInt(c, 16))).join('')
}

if (!existsSync(path.join(DIST, 'manifest.json'))) {
  console.error('No built extension at extension/dist. Run `pnpm build` first.')
  process.exit(1)
}
const chrome = ZIP_ONLY ? null : findChrome()
if (!chrome && !ZIP_ONLY) {
  console.error('No Chrome found to sign with. Set CHROME_PATH, or pass --zip-only.')
  process.exit(1)
}

const manifest = JSON.parse(readFileSync(path.join(DIST, 'manifest.json'), 'utf8'))
const { version, name } = manifest
rmSync(OUT, { recursive: true, force: true })
mkdirSync(OUT, { recursive: true })

const fresh = !ZIP_ONLY && !existsSync(KEY)
if (fresh) {
  writeFileSync(
    KEY,
    generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }),
    { mode: 0o600 },
  )
}
const key = existsSync(KEY) ? readFileSync(KEY, 'utf8') : null
const id = key && extensionId(key)

// Both artefacts are built from one staged copy carrying the public key, so the
// zip loaded unpacked gets the same id as the signed crx. Without `key` an
// unpacked extension's id is derived from wherever it happens to sit on disk,
// and every install would answer to a different one.
const staged = path.join(OUT, 'playbug')
cpSync(DIST, staged, { recursive: true })
writeFileSync(
  path.join(staged, 'manifest.json'),
  `${JSON.stringify(
    key
      ? { ...manifest, key: createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64') }
      : manifest,
    null,
    2,
  )}\n`,
)

const zipName = `playbug-extension-${version}.zip`
try {
  execFileSync('zip', ['-qr', path.join(OUT, zipName), '.'], { cwd: staged })
} catch (error) {
  console.error(`Could not run \`zip\`: ${error.message}`)
  process.exit(1)
}

const host = () => {
  if (!existsSync(HOSTED)) return
  for (const file of readdirSync(OUT)) cpSync(path.join(OUT, file), path.join(HOSTED, file))
}

if (ZIP_ONLY) {
  rmSync(staged, { recursive: true, force: true })
  host()
  console.log(`  extension/package/${zipName}`)
  process.exit(0)
}

execFileSync(chrome, [`--pack-extension=${staged}`, `--pack-extension-key=${KEY}`, '--no-message-box'], {
  stdio: 'ignore',
})
const crxName = `playbug-extension-${version}.crx`
renameSync(`${staged}.crx`, path.join(OUT, crxName))
rmSync(staged, { recursive: true, force: true })

writeFileSync(
  path.join(OUT, 'update.xml'),
  `<?xml version='1.0' encoding='UTF-8'?>
<gupdate xmlns='http://www.google.com/update2/response' protocol='2.0'>
  <app appid='${id}'>
    <updatecheck codebase='${BASE_URL}/${crxName}' version='${version}' />
  </app>
</gupdate>
`,
)

host()

console.log(`
  ${name} ${version}

  extension id   ${id}
  zip            extension/package/${zipName}
  crx            extension/package/${crxName}
  update.xml     extension/package/update.xml  (codebase ${BASE_URL}/${crxName})
  signing key    ${path.relative(ROOT, KEY)}${fresh ? '  ← generated just now. Keep it: the id above depends on it.' : ''}

  Install steps for QA: docs/install-extension.md
`)
