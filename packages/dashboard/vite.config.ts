import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Relative, not absolute. This is served under whatever path the deploy mounts
  // it on — `/` for `playbug`, `/playbug/` behind a proxy that adds a path — and
  // an absolute `/assets/...` resolves against the *host* root, where it reaches
  // that deploy's own app and comes back as HTML. The server injects a `<base>`
  // tag built from PLAYBUG_PUBLIC_URL, which is what makes these resolve from any
  // route depth; `lib/mount.ts` reads the same tag for the API and the router.
  base: './',
  // The logo is shared with the extension, so assets/ is the one copy of it and
  // Vite emits it into dist rather than the repo carrying a second PNG.
  publicDir: fileURLToPath(new URL('../../assets', import.meta.url)),
  build: { outDir: 'dist', emptyOutDir: true },
  server: {
    port: 4478,
    proxy: { '/api': 'http://localhost:4477' },
  },
})
