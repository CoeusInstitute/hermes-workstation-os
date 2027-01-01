# Hermes Workstation OS Health & Parity Checklist

Use this checklist during Phase 3 of `/hermes-workstation-doctor` alongside `scripts/doctor.mjs` to verify every core capability stays intact after Hermes Agent updates or shell changes. Every item is a Workstation capability that must never silently regress.

## 1. Gateway & Protocol Alignment
- **Model and voice presets (`voicePrefs.ts`, `voiceProviders.ts`):** check every preset ID against its vendor's deprecation page, including ones this upstream range did not touch; mark retiring IDs with the date and put a supported one first.
- [ ] `vendor/hermes-shared/UPSTREAM.json` SHA compared with `HEAD` of the selected source checkout (`hermes config path`, preflight `checkoutPath`). Follow `AGENT_INSTALL.md` sections 1 and 3. Record when absent.
- [ ] `tests/contract.test.ts` passes against both vendored and live `gateway-contract.openrpc.json` (`USED_METHODS`, `MAIN_METHODS`, `USED_EVENTS`).
- [ ] `vendor/hermes-help/help.json` regenerated together with the shared client using `scripts/setup.ps1 -Sync` only after reviewing a source difference. Skip on binary-only installs.
- [ ] Every `/api/*` route called in `src/main/*.ts` (`hermesHttp.ts`, `hermesApi.ts`, `settings.ts`, `voice.ts`, `ops.ts`) still exists in live Hermes routes (`hermes_cli/web_routers/`, `gateway/`, `tui_gateway/`) with matching request and response schemas.
- [ ] `hermesHttp.ts` mints tickets via `hermes gateway tickets --serve --json`, and its single-flight refresh recovers from a 401 after a gateway restart without reconnect storms.
- [ ] Native Desktop parity: upstream `apps/desktop/src` commits since the last sync reviewed for new settings fields, provider/model features, prompt, clarify, vault and OAuth flows, and bug fixes. No `"Hermes Desktop"` punt strings in `src/renderer/` except intentional fallback controls.
- [ ] Backend features a sync does not prove are checked separately (`compat/README.md`): ElevenLabs `voice_settings` forwarding in both file and streaming synthesis, and `status.update` with `review_start`/`review_end`. Record a stock backend that lacks them as a limit.
- [ ] Coexistence: running native Desktop and Workstation together does not steal session subscriptions, corrupt `state.db`, or break `declineAfterGrace` in `src/main/gateway.ts`.
- [ ] Never modifies native Hermes Desktop or writes directly into the selected profile’s config/state files.

## 2. Multi-Profile Daily-Driver Browser & Popouts
- [ ] Work (`persist:hw-browser`) and Personal (`persist:hw-browser-personal`) partitions stay strictly isolated; `file:` tabs stay locked in cookie-less `hw-file-pages` with no guest preload.
- [ ] OAuth popups, `target="_blank"`, bookmarks, page right-click menus, popout windows and tab loadouts all keep the tab's profile partition.
- [ ] Address bar displays profile pill (`Work` / `Personal`) with one-click switcher and clean mail/calendar quick-launch actions.
- [ ] User-Agent rules intact (`src/main/browser.ts`):
  - Google auth (`accounts.google.com`, `accounts.youtube.com`): honest unmodified `nativeUa` (no Chromium/Sec-CH spoofing). Post-auth Google pages get the normal UA.
  - Microsoft auth (`login.microsoftonline.com`, `login.live.com`) and Microsoft Teams (`teams.microsoft.com`, `teams.cloud.microsoft`, `teams.live.com`): `Electron/x` stripped so passkeys work and Teams does not serve a blank page.
  - All other sites, including Cloudflare Turnstile: `Electron/x` preserved and default headers intact, except a site whose filter answered with its refusal page (`refusing`, `isRefusalPage`), which is loaded again without it until the app closes.
- [ ] `src/preload/guest.ts` exposes zero globals to pages and disables broken WebAuthn conditional mediation without disabling explicit passkeys.
- [ ] Bookmarks bar renders folders, links, and generous legible dropdown width.
- [ ] Hidden auto-peek bottom Browser Dock reveals cleanly on bottom hover, displays hover link URL (`[data-hover-url]`), History `Remove duplicates` (`removeDuplicates`), right-click context menus (`BarContextMenu`), and horizontal multi-column workbench grids.
- [ ] `Alt + Mouse Scroll` zooms the active webview (`guest:zoom-wheel`, plus `Ctrl+=`/`Ctrl+-`/`Ctrl+0`) with floating `%` HUD (`[data-zoom-hud]`) and persistent badge (`[data-zoom-badge]`).
- [ ] Site permissions and device pickers (`src/main/browserPermissions.ts`, `src/renderer/ui/BrowserPrompts.tsx`) are scoped per profile so an approval never crosses profiles. Window shortcuts pressed inside a page (Ctrl+T/W/F/L/R/P, F5, Escape) still reach the shell.
- [ ] `BookmarksBar` and `BrowserDock` mount only on the active tab (no state loss, no hidden-tab DOM bloat). A background tab with queued Annotate pins holds off Tab Sleep (`setTabSleepHold`).
- [ ] Tab Loadouts flush cookies, then save and restore main canvas tabs in their rail order after Graph, the active tab, and popped-out browser windows (geometry, maximized state, tabs, profiles).
- [ ] Drag-to-popout and drag-back-to-dock preserve session owner and browser profile.
- [ ] File explorer (`src/renderer/explorer/`, `src/main/{explorer,fxOps,fxMenu,picker}.ts`): folder tabs move and tear off; Extract all and zip, "More from Windows", chosen icons and sizes, and Open/Save windows with Windows' own as the fallback all work. Nothing is overwritten or deleted for good, and Hermes's own folder is refused.
- [ ] Windows of their own (`ui/floatWindow.tsx`, `viewport/TabFloat.tsx`, `src/main/floats.ts`): a terminal keeps its shell and keeps drawing over a move out and back; the border follows the rounded corners and is square only when maximised.
- [ ] Files opened from Windows (`src/main/fileTypes.ts`): listed for this user only, `UserChoice` never written, and not offered again after the user switched it off.

## 3. Agent Piloting (`canvas` CLI)
- [ ] `canvas --help` executes cleanly from PATH (`%USERPROFILE%\.local\bin\canvas.cmd`) with its `explorer`, `kanban` and `bookmarks` verbs, `workstation-canvas` references match it, and every part of the app has a row in that skill's `references/surface-map.md`.
- [ ] `canvas snap -t N` returns bounded main-content text plus numbered in-view controls in one call.
- [ ] `canvas look -t N --filter <text> --view --max <N>` filters accurately without token bloat.
- [ ] `canvas open <url> --profile work|personal` opens in the requested isolated partition; `outlook`, `gmail`, `gmail-work` open the dedicated mailbox tabs.
- [ ] `canvas files` reads the floating Session Files panel on demand without prompt-tag bloat; `canvas sites` reports cookies per profile without secrets.
- [ ] Tab numbers stay compact: the lowest free number is reused (`syncNumbers` in `src/renderer/viewport/bridgeHost.ts`).
- [ ] Popout windows stay connected (`popout:ask`, `popout:handoff`, `owner` carried across dock/popout moves).
- [ ] Foreground/background session ownership, 60-second claim lock, Settings invisibility, and login-vs-script separation remain enforced: a scripted page receives no saved-login fill until navigation, `canvas js` refuses while any secret input holds a value, and `canvas close` refuses a busy terminal or a file tab with unsaved edits.

## 4. Conversation, Slash Commands, Review & UX Polish
- [ ] Right-panel SessionTabs cache rendered turns and scroll in RAM only (`tabCache`, `scrollCache`): instant switches, live background accumulation, eviction on close. Unsent drafts persist per session (`src/renderer/chat/drafts.ts`).
- [ ] `/` slash-command picker completes at the caret and arms skills as `/skill-name` pill chips with description tooltips (`detectLoadedSlashes`, `removeLoadedSlash`).
- [ ] Clarify prompt cards render choices cleanly with interactive submit and cancel; settled Q&A renders as a card (`parseSettledClarify`).
- [ ] Transcript inline media renders local image/media paths via read-only `hw-file://` protocol; image and file-type thumbnails stay on user messages.
- [ ] Session Files floating panel lists uploaded and generated files (not web sources), stays hidden when empty, shows no hover tooltips (`data-no-tooltip`), and offers a hover preview pane.
- [ ] Movable modals (`src/renderer/ui/Modal.tsx`, portaled to `document.body`) support drag-to-move (`useModalDrag`), focus trap and restore (`useModalFocus`), drag-out protection on the scrim (`useScrimClose`), keyboard escape, and two-click destructive safety (`useTwoClick`). `ContextBreakdown` has drag and close; `.menu-panel` clamps its height inside the viewport.
- [ ] `TerminalLoader`/`TerminalSpinner` show on slow async work (session delete/rename, cron saves, maintenance runs, loadout capture/restore, context compression).
- [ ] Thinking Orbs stay animated at a steady capped frame rate (`maxFps`) even when the window is unfocused, follow live `prefers-reduced-motion`, with WebGPU device-loss recovery and Canvas 2D fallback.
- [ ] Post-turn review indicator animates from `review_start` to `review_end` without getting stuck across tab switches.
- [ ] Obsidian tab opens each vault on its 3D graph (`VaultGraph3D.tsx`): single-click opens a note (orbit drags ignored), Back/Esc returns, notes render through `prose-hw` and `safeMarkdownUrl`.
- [ ] `CronPanel` formats multi-day and weekday schedules and shows full failure messages.
- [ ] Voice pipeline: Push-to-Talk (`Left Alt`), local or cloud STT, ElevenLabs/Gemini/Edge/Piper TTS, streaming narrator (cooldown in `src/renderer/chat/narrator.ts`), and 3D Matrix Sphere visualizer, without overlapping audio.

## 5. 3D Knowledge Globe & Plugins
- [ ] Dynamic Obsidian vault auto-discovery reads `%APPDATA%/obsidian/obsidian.json` or `HERMES_WORKSTATION_VAULTS` with zero hardcoded user paths, and falls back cleanly when Obsidian is absent.
- [ ] Privacy title redaction (`hidePrivate`) masks sensitive/finance vault titles cleanly for screen sharing.
- [ ] Canvas plugin tabs (Capabilities, Memory, Memory Wiki, Security, Obsidian + 3D Vault Graph, Artifacts, Project) gate cleanly on backend availability.

## 6. Design System, Packaging & Security Hygiene
- [ ] `node scripts/design/check-design.mjs` (`npm run check:design`) passes with zero hardcoded colour literals outside `tokens.css` / `shell-tokens.css` allowlist.
- [ ] `eslint src --max-warnings 0` and `tsc --noEmit` pass cleanly.
- [ ] Every destructive control uses `useTwoClick` or a confirmation modal. `AGENTS.md` stays under 20,000 characters.
- [ ] The opt-in Stream Deck bridge (`src/main/streamdeck.ts`) stays aligned with its separate companion service when the user has one and the bridge is on. Skip when absent.
- [ ] Dev debug ports `9333` and `9229` are confirmed closed after testing (`scripts/dev-restart.ps1 -Stop`).
- [ ] Packaged app (`release/win-unpacked/Hermes Workstation.exe`) builds cleanly via `npm run release`, its `resources/app.asar` is not older than the latest source commit, and it starts with zero new errors or error storms in `userData/main.log`.
  - `wrapUpdateHandoff` launches via System32 `cmd.exe` + `.\WindowsPowerShell\v1.0\powershell.exe -EncodedCommand` + `HERMES_UPDATE_HANDOFF` JSON (`detached: false`, `windowsHide: true`), preserving spaces in `RelaunchExe` and refusing live markers before anything is closed.
  - `src/main/updateGate.ts` still gets its list from `/api/hermes/update/active-work`, waits while anything is listed, never reads a failed answer as idle, and polls only while an update waits. The window closes when the gateway stops answering, not on a timer or a dropped socket.
  - Native Desktop is matched as `Hermes.exe` with case and ended by process number; `hermes.exe` is the command line and this app's own ticket service.
  - An update that ends without a result, or fails, is said in the window with the reason from `logs/update.log`.
- **Native Desktop parity & cohesion (`apps/desktop/src`):** all upstream fixes and high-value capabilities since last sync have been reviewed and adopted only where they fit an existing surface. Zero unintended `"Hermes Desktop"` punt strings in `src/renderer/`. Never enable Desktop's Portal redesign flag.
