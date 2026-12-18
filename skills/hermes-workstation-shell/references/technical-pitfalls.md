# Technical Pitfalls & Engineering Invariants

Distilled root-cause lessons for modifying Hermes Workstation OS safely on Windows 11.

## 1. Electron, npm & Packaging
- **Blocked postinstall scripts:** newer npm versions can skip postinstall scripts for `electron`, `esbuild`, and `node-pty`. After `npm ci`, verify `node_modules/electron/dist/electron.exe` and `node_modules/node-pty/prebuilds/win32-x64/pty.node` exist; if missing, run `node node_modules/electron/install.js` and `node node_modules/esbuild/install.js` (automated in `scripts/setup.ps1 -InstallDeps`).
- **Keep `"type": "commonjs"` in `package.json`:** sandboxed Electron preloads (`out/preload/index.js`, `out/preload/guest.js`) must emit as CommonJS. Use `.mts`/`.mjs` for ESM configs and scripts.
- **Keep bundled packages in `devDependencies`:** `electron-vite` bundles main and renderer code into `out/`. Only native runtime addons (`node-pty`) belong in `dependencies` so `electron-builder` does not bloat `app.asar`.
- **Never run elevated (Admin):** Windows UIPI and Hermes gateway tickets prevent elevated Electron apps and non-elevated `hermes` CLI processes from pairing cleanly.
- **Line endings:** keep `src/`, `tests/`, `scripts/`, and `cli/` in LF (`\n`). Source regex assertions in `tests/audit33-A.test.ts` expect `\n`.

## 2. Embedded Browser & Authentication Rules
- **Host-scoped User-Agent handling:** never strip `Electron/x` globally.
  - Cloudflare Turnstile and bot checks break when `Electron/x` is stripped globally or `Sec-CH-UA` headers are altered inconsistently.
  - Google sign-in (`accounts.google.com`, `accounts.youtube.com`) requires the unmodified `nativeUa` so Chromium's own client hints match.
  - Microsoft Teams (`teams.microsoft.com`, `teams.cloud.microsoft`, `teams.live.com`) and Microsoft auth strip `Electron/x` only on those hosts so Teams renders normally instead of serving a blank page.
- **Partition isolation:** `work` (`persist:hw-browser`), `personal` (`persist:hw-browser-personal`), and local `file:` tabs (`hw-file-pages`, cookie-less) must never bleed across boundaries.
- **Login vs. script lifetime separation:** once `canvas login` fills a saved credential on a page, `js`/`insert`/`annotate` are intentionally blocked until the page navigates or reloads, and vice versa. Never bypass or weaken this boundary.
- **Mount per-tab chrome on the active tab only:** keep `<webview>` elements alive inside hidden `[role="tabpanel"]` containers, but mount heavy chrome (`BookmarksBar`, `BrowserDock`) only on the active tab so DOM node count and listener memory stay flat with 15+ open tabs.

## 3. Gateway & Settings Contract
- **Explicit allowlist (`src/shared/used-contract.ts`):** every OpenRPC method and event used by main or renderer must be declared in `USED_METHODS`, `MAIN_METHODS`, or `USED_EVENTS`. `tests/contract.test.ts` checks them against both vendored and live `gateway-contract.openrpc.json` (`methods` + `x-canonical-methods` and `x-notifications`).
- **Never hand-edit `vendor/`:** always regenerate via `npm run sync` (`scripts/sync-upstream.mjs` + `scripts/sync-help.mjs`). `sync-help.mjs` supports both Hermes PM-managed Python (`tools/python-*/python.exe` + `PYTHONPATH=<checkout>`) and legacy `venv`.
- **Secret isolation (`tests/boundaries.test.ts`):** only `src/main/graph/honcho.ts` reads `<HERMES_HOME>/.env` (the active profile's home) directly (for read-only Honcho graph nodes). Every other key/config operation goes through Hermes's own gateway/HTTP APIs, and `isSecret()` withholds any pasted secret value from renderer state.

## 4. UI, Design Tokens, Modals & Tests
- **Strict token discipline:** never add hex, `rgb()`, `hsl()`, or `oklch()` literals outside `src/renderer/styles/tokens.css`, `shell-tokens.css`, and the explicit allowlist in `scripts/design/check-design.mjs`.
- **Portaled modals:** `Modal.tsx` portals to `document.body`. In React Testing Library tests, query `document.body` / `screen` rather than `container`.
- **Two-click destructive guards (`useTwoClick`):** destructive actions arm on first click and confirm on second click after `ARM_MS`; advance fake timers in tests rather than bypassing the guard.
- **Guard browser-only DOM APIs in async callbacks:** wrap `el?.scrollIntoView?.(...)` inside timers/RAF with optional chaining so `jsdom` tests do not throw unhandled exceptions across suites.
- **WebGL & WebGPU resilience:** both the 3D Knowledge Globe (`frameloop="demand"`) and Thinking Orbs must recover cleanly on context/device loss and fall back cleanly (Canvas 2D for orbs) without freezing the renderer.
