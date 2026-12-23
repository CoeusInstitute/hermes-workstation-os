import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  // electron-vite turns `?modulePath` into the path of a built file; a test must never run the explorer's helper process by importing it.
  plugins: [{ name: 'module-path', enforce: 'pre', resolveId: id => (id.endsWith('?modulePath') ? '\0module-path' : null), load: id => (id === '\0module-path' ? "export default 'helper.js'" : null) }],
  resolve: { alias: { '@hermes/shared': resolve(import.meta.dirname, 'vendor/hermes-shared/src') } },
  test: { environment: 'node', testTimeout: 15_000, include: ['tests/**/*.test.{ts,tsx}'], setupFiles: ['tests/setup.ts'] }
})
