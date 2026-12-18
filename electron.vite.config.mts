import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

export default defineConfig({
  // Keep main and preload unminified so main.log stack traces remain readable; renderer is minified and code-split.
  main: {
    define: { __WORKSTATION_BUILD_DATE__: JSON.stringify(new Date().toISOString()) },
    resolve: { alias: { '@hermes/shared': resolve('vendor/hermes-shared/src') } }
  },
  preload: { build: { rollupOptions: { input: { index: resolve('src/preload/index.ts'), guest: resolve('src/preload/guest.ts') } } } },
  // The page's policy is the strict one the built app runs; only the dev server needs the React Refresh preamble (inline) and its HMR socket.
  renderer: {
    resolve: { alias: { '@hermes/shared': resolve('vendor/hermes-shared/src') } },
    build: { minify: true },
    plugins: [react(), { name: 'dev-csp', apply: 'serve', transformIndexHtml: html => html.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'").replace("connect-src 'self'", "connect-src 'self' ws://localhost:* http://localhost:*") }]
  }
})
