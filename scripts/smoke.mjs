/**
 * Every browser loop: replay, mount, walk and dashboard at once, then the extension. Each starts
 * its own server, port and Chrome profile, so running them in a row only adds up their
 * waiting. The extension is apart because it and the dashboard each fill the machine by
 * themselves, and together their servers and browsers time out before anything is tested.
 *
 *     pnpm build && pnpm test:browser
 */
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url))

const run = name =>
  new Promise(resolve => {
    const started = Date.now()
    let output = ''
    const child = spawn(process.execPath, [path.join(ROOT, `scripts/${name}-smoke.mjs`)], { cwd: ROOT })
    child.stdout.on('data', chunk => (output += chunk))
    child.stderr.on('data', chunk => (output += chunk))
    child.on('close', code => {
      console.log(
        `${name}  ${code === 0 ? 'passed' : `FAILED (exit ${code})`} in ${((Date.now() - started) / 1000).toFixed(1)}s`,
      )
      console.log(output)
      resolve(code === 0)
    })
  })

const passed = [...(await Promise.all(['replay', 'mount', 'walk', 'dashboard'].map(run))), await run('extension')]
process.exit(passed.every(Boolean) ? 0 : 1)
