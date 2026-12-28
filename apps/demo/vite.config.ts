import react from '@vitejs/plugin-react'
import playbug from 'playbug/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [
    react(),
    playbug({
      server: 'http://localhost:4477',
      // From Settings → Projects, for a project that lists localhost:5173.
      key: process.env.PLAYBUG_INGEST_KEY,
      build: 'demo-1.4.0',
    }),
  ],
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:5174' },
  },
})
