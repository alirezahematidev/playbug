// The published package carries the built agent, dashboard and extension so `npx playbug`
// needs nothing else on disk.
//
// `@playbug/agent`, `@playbug/dashboard` and `extension` are devDependencies of this package for
// this file's sake and no other: it copies their `dist/`, `pnpm -r build` runs
// the workspace concurrently, and without the edge pnpm has no reason to build
// them first. It bundled the previous dashboard that way — the served app was one
// build behind the source, which is the exact failure the Traps section in
// CLAUDE.md describes, arrived at without anybody forgetting a step.
import { copyFileSync, cpSync, mkdirSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const publicDir = `${root}public`
rmSync(publicDir, { recursive: true, force: true })
mkdirSync(publicDir, { recursive: true })

cpSync(`${root}../agent/dist/b.js`, `${publicDir}/b.js`)
cpSync(`${root}../dashboard/dist`, `${publicDir}/dashboard`, { recursive: true })
// Unpacked, because that is what Chrome loads. `playbug` copies it beside its data.
cpSync(`${root}../../extension/dist`, `${publicDir}/extension`, { recursive: true })
// npm publishes only what is in this folder.
copyFileSync(`${root}../../LICENSE`, `${root}LICENSE`)
// The bundle reads these from `../migrations`, as the server's own build does.
rmSync(`${root}migrations`, { recursive: true, force: true })
cpSync(`${root}../server/migrations`, `${root}migrations`, { recursive: true })
console.log('  bundled agent, dashboard and extension into public/, and the migrations')
