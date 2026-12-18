# Hermes Workstation OS Installation & Verification Checklist

Work through every section in order. Do not mark setup complete until every required box is verified with live command output.

## 1. Pre-Flight Environment
- [ ] Running **Windows 11 (x64)** (`buildNumber >= 22000` in `npm run preflight`).
- [ ] Running in a **normal (non-elevated)** user session (`isElevated: false`).
- [ ] Cloned outside OneDrive-synced folders (recommended: `C:\Projects\hermes-workstation-os`).
- [ ] Widescreen display confirmed (`1920px+` recommended; minimum window `1100x640`).
- [ ] `hermes --version` works on PATH and `<HERMES_HOME>` exists.
- [ ] Configured provider confirmed in the live UI. File presence is not proof of auth.
- [ ] Read the merge contract at the top of `AGENT_INSTALL.md`. Harness baseline recorded (section 0 step 5) before any install step, and a recovery snapshot offered to the user.

## 2. Dependencies & Native Binaries
- [ ] Node.js matching `package.json` engines and Git installed.
- [ ] `scripts/setup.ps1 -InstallDeps` completed with exit code `0`.
- [ ] `node_modules\electron\dist\electron.exe` exists on disk.
- [ ] `node_modules\node-pty\prebuilds\win32-x64\pty.node` exists on disk.

## 3. Upstream Hermes Sync & Contract Parity
- [ ] Matched the checkout to the gateway. If differing and approved, `-Sync` printed both `SYNC OK` and `HELP OK`.
- [ ] `npx vitest run tests/contract.test.ts` passed against vendor and available local source. Record missing source or skipped checks.
- [ ] Native Hermes Desktop remains unmodified as fallback.

## 4. User Personalization (Optional, Recommended)
- [ ] Work and Personal browser profile display hints reviewed (`src/shared/browserProfiles.ts`, `src/renderer/viewport/mail.ts`, `src/renderer/viewport/BrowserTab.tsx`).
- [ ] Favorite daily web apps added to `HOST_RULES` in `src/renderer/viewport/tabCompact.ts`.
- [ ] Starter Tab Loadout tailored in `src/renderer/viewport/loadouts.ts` (and `tests/rev42-tab-loadouts.test.ts` updated if count/name changed).
- [ ] Obsidian vaults verified in `npm run preflight` (or `HERMES_WORKSTATION_VAULTS` set for custom vault paths).
- [ ] Optional Voice Pipeline (local CUDA `faster-whisper` or cloud STT + ElevenLabs/Gemini/Edge TTS) reviewed.
- [ ] Optional Stream Deck loopback bridge left off unless `HERMES_WORKSTATION_STREAMDECK=1` is desired.

## 5. Automated 5-Gate Build Verification
- [ ] `npm run verify` exited `0` across all 5 gates:
  - [ ] `tsc --noEmit` (0 errors)
  - [ ] `vitest run` (all test suites green)
  - [ ] `node scripts/design/check-design.mjs` (`DESIGN CHECK PASS`)
  - [ ] `eslint src --max-warnings 0` (0 warnings, 0 errors)
  - [ ] `electron-vite build` (`out/main`, `out/preload`, `out/renderer` built)

## 6. Packaging, CLI, Skills & Pinned Plugins Wiring
- [ ] `scripts/setup.ps1 -Build` built `release\win-unpacked\Hermes Workstation.exe` and printed `RELEASED`.
- [ ] `scripts/setup.ps1 -InstallCli` created `%USERPROFILE%\.local\bin\canvas` and `canvas.cmd` and ensured `.local\bin` is on User PATH.
- [ ] `scripts/setup.ps1 -InstallSkills` installed `workstation-canvas`, `hermes-workstation-doctor`, and `hermes-workstation-shell` into `<HERMES_HOME>\skills\workstation\`.
- [ ] `scripts/setup.ps1 -InstallPlugins` offered missing pins. Verified enabled receipts, marked any declined or unconfirmed integration partial (`workflow-record`, `hermes-memory-ui`, `hermes-memory-wiki`, `hermes-security`, `obsidian-memory`).
- [ ] `python skills/workstation-canvas/scripts/check-knowledge.py --self-test` passed with a verified Python 3 interpreter (absolute path if needed).
- [ ] `scripts/setup.ps1 -CreateShortcut` created and verified `Hermes Workstation OS.lnk`, or verified a local launcher preserving required process overrides.
- [ ] Optional harness skills offered one by one (section 5a). For each: installed at the user's request, declined, or kept the user's existing skill and offered a merge. None installed silently, none overwritten.
- [ ] Optional companion plugin decided from evidence (section 5b): not wanted, native support present, unsupported on this version, or copied with self-check passed and enabled by the user. Never enabled by the installer.

## 7. Live Consumer-Surface Verification
- [ ] `npm run doctor` reported **0 P0 findings**, and its JSON shows both dev ports closed (`runtime.devPort9333Open` and `runtime.devPort9229Open` are `false`).
- [ ] Packaged `Hermes Workstation.exe` launched cleanly and connected (`Backend ready` in bottom status bar).
- [ ] `canvas tabs` returned exit code `0` and matched the intended window and packaged CLI.
- [ ] Non-destructive piloting smoke test succeeded (`canvas open https://example.com --new --bg`, `canvas snap`, `canvas close`).
- [ ] `%APPDATA%\hermes-workstation-os\main.log` checked: zero `uncaughtException`, zero `unhandledRejection`, zero repeating 401 loops.
- [ ] One live message sent inside Workstation arrived at Hermes with `[workstation-ui: surface=hermes-workstation ...]`.

- [ ] Checked review events separately from summaries, both ElevenLabs paths separately from saved sliders, and the actual engine separately from a CUDA probe. See [compatibility notes](../compat/README.md).
- [ ] Confirmed Globe and Obsidian scopes separately and a Flow draft that names Canvas.

## 8. Reconciliation and cold restart

- [ ] Follow [sections 6 and 7](../AGENT_INSTALL.md). No unexplained missing files, disabled or different plugins, mismatched skill references, stale CLI or shadowing commands. Classify each exception.
- [ ] Test enabled plugin tabs, capture handoff, popouts, annotation, saved loadouts, terminal, Files, voice if selected, settings, appearance and provider metrics. Distinguish a stub or disk check from a working interaction.
- [ ] Reopen from the actual launcher. Check the selected profile, vault scope and an agent-driven tab. Confirm recovery is available, user changes remain intact, and report untested and declined items.
- [ ] Baseline compared again (section 6 step 4): config hash, cron list and MCP list unchanged; no skill file of the user's missing or changed; plugin and PATH differences are only the approved ones. The report lists the installed footprint and the undo steps for this machine.
