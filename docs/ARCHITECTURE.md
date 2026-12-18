# Hermes Workstation OS Architecture

Hermes Workstation OS is a companion Electron shell for the local Hermes Agent gateway on Windows 11. It owns zero conversation storage of its own: every session, turn, tool execution, approval, skill, MCP server, and configuration file stays owned by your local Hermes gateway.

## Process Topology

```text
+-------------------------------------------------------------------+
|  Electron Renderer (Sandboxed, React 19, Zustand, Three.js)       |
|  - Left: Sessions & Navigation   - Right: Chat, Orbs & Metrics    |
|  - Center: 3D Knowledge Globe, Multi-Profile Browser, Editors,    |
|            PowerShell Terminals, Capabilities, Settings, Plugins  |
+---------------------------+---------------------------------------+
                            | contextBridge (src/preload/index.ts)
                            v
+-------------------------------------------------------------------+
|  Electron Main Process (src/main/)                                |
|  - GatewayClient WS (vendor/hermes-shared, USED_METHODS allowlist)|
|  - Ticketed Loopback HTTP client (hermesHttp.ts, native-http)     |
|  - Tab Bridge loopback server (tabs-bridge.json -> cli/canvas.mjs)|
|  - DPAPI Credential Store (logins.ts, never returns passwords)    |
|  - Dynamic Obsidian Vault Scanner (sources.ts, scan.ts, honcho.ts)|
|  - Hardened Webviews (Work, Personal, cookie-less file: sandbox)  |
|  - Read-only hw-file:// media, favicon & catalog artwork protocol |
+-------------+-----------------------------------+-----------------+
              |                                   |
              | hermes gateway attach --json      | loopback HTTP (tabs-bridge.json)
              v                                   v
+------------------------------+      +-----------------------------+
|  Local Hermes Agent Gateway  |      |  cli/canvas.mjs (PATH shim) |
|  - OpenRPC WebSocket         |      |  Called by Hermes sessions  |
|  - Loopback /api/* HTTP      |      |  for visible/signed-in work |
|  - SQLite session store      |      +-----------------------------+
+------------------------------+
```

## Security & Trust Boundaries

1. **Renderer isolation:** `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`. Only the main Workstation window may invoke gateway, settings, terminal, and file IPC channels (`fromMainWindow`); popped-out browser windows are restricted to browser-only channels (`fromAppWindow`).
2. **Gateway method allowlist:** `src/shared/used-contract.ts` explicitly enumerates every OpenRPC method (`USED_METHODS`, `MAIN_METHODS`) and notification (`USED_EVENTS`). `tests/contract.test.ts` checks the allowlist against both vendored and live `gateway-contract.openrpc.json`.
3. **Browser partition isolation:**
   - `work`: `persist:hw-browser`
   - `personal`: `persist:hw-browser-personal`
   - Local `file:` tabs: `hw-file-pages` (strictly cookie-less, zero access to browser logins)
4. **Host-scoped User-Agent policy (`src/main/browser.ts`):**
   - Google sign-in hosts (`accounts.google.com`, `accounts.youtube.com`) keep unmodified `nativeUa` so Chromium's own client hints remain consistent.
   - Microsoft Teams and Microsoft auth hosts strip `Electron/x` strictly on those hosts so Teams renders normally.
   - Every other host, Cloudflare's included, keeps `Electron/x` in the user agent (`cleanUa`): Cloudflare's check fails without it.
5. **Credential protection:**
   - Saved browser passwords are encrypted at rest with Windows DPAPI (`safeStorage`), filled directly into guest pages from main (`logins.ts`), and never returned to renderer state or `canvas` CLI output.
   - Page script/login separation blocks `js`, `insert`, and `annotate` on a page after `canvas login` fills credentials (and blocks `canvas login` after scripting) until the page navigates or reloads.
   - Settings IPCs (`src/main/settings.ts`) withhold pasted secrets (`isSecret()`) and never reveal raw `.env` values to the renderer. Only `src/main/graph/honcho.ts` reads `<HERMES_HOME>\.env` directly (verified by `tests/boundaries.test.ts`).
6. **Settings invisibility:** The Settings tab is excluded from the `[workstation-ui]` prompt tag and refused over `tabs-bridge.json`.
7. **Local path safety:** `assertSafeLocalPath` rejects UNC/network paths (`\\server\share`) and relative paths before main touches disk.
8. **Project tab self-protection:** The Project git tab refuses to stage, commit, or push any repository that contains `HERMES_HOME`.
9. **Opt-in hardware bridge:** The loopback Stream Deck bridge (`ws://127.0.0.1:47321`) is disabled by default unless `HERMES_WORKSTATION_STREAMDECK=1` or `HERMES_STREAMDECK_URL` is configured.
