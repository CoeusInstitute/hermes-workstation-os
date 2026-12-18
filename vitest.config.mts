import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@hermes/shared': resolve(import.meta.dirname, 'vendor/hermes-shared/src') } },
  test: { environment: 'node', testTimeout: 15_000, include: ['tests/**/*.test.{ts,tsx}'], setupFiles: ['tests/setup.ts'] }
})
