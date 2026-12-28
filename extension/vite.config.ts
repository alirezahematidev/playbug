import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { serverUrl } from './server-url'

/**
 * The two React pages. Background and content scripts are built by tsup as IIFE.
 *
 * `editor` is the markup step opened over the page being reported on — the panel
 * is 360px and aiming at a thumbnail is not marking up a screenshot. It is an
 * extension page injected as an iframe by `content.ts`, which is why it needs to
 * be a build entry and a `web_accessible_resource` rather than a component.
 */
export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: { __PLAYBUG_SERVER_URL__: JSON.stringify(serverUrl()) },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: { input: { sidepanel: 'sidepanel.html', editor: 'editor.html' } },
  },
})
