import { defineConfig } from 'tsup'

/** Both entries are self-contained IIFEs: they run inside someone else's page. */
export default defineConfig({
  entry: { b: 'src/standalone.ts', injected: 'src/injected.ts' },
  format: ['iife'],
  platform: 'browser',
  target: 'es2020',
  noExternal: [/.*/],
  minify: true,
  clean: true,
  outExtension: () => ({ js: '.js' }),
})
