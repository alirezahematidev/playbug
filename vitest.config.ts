import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, '**/.claude/**'],
    // The first test in a file pays for loading Postgres-in-WASM. That is a second
    // on an idle machine and several beside the browser suites, and neither number
    // is something these tests are about.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Each worker holds a whole Postgres. One per core starves them all, and is no faster.
    maxWorkers: '50%',
  },
})
