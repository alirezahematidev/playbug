import { defineConfig } from 'tsup'
import { serverUrl } from './server-url'

/** Content scripts cannot be ES modules, so both are self-contained IIFEs. */
export default defineConfig({
  entry: { background: 'src/background.ts', content: 'src/content.ts' },
  format: ['iife'],
  platform: 'browser',
  target: 'es2020',
  noExternal: [/.*/],
  define: { __PLAYBUG_SERVER_URL__: JSON.stringify(serverUrl()) },
  minify: true,
  clean: false,
  outDir: 'dist',
  outExtension: () => ({ js: '.js' }),
})
