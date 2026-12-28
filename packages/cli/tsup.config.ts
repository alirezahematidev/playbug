import { defineConfig } from 'tsup'

/**
 * The workspace packages are bundled in, so `npx playbug` is a single
 * published package with no @playbug/* dependencies to publish alongside it.
 */
export default defineConfig({
  entry: { cli: 'src/cli.ts', vite: 'src/vite.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node20',
  dts: true,
  clean: true,
  noExternal: [/^@playbug\//],
  external: [/^node:/],
  // The shebang lives here, not in the source, so it survives bundling exactly once.
  banner: { js: '#!/usr/bin/env node' },
})
