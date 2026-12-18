# Doctor workflow: phases, sync, parity and repair

The detailed procedure behind the `/hermes-workstation-doctor` hub. Work from the OS checkout root (`<repo>`) against the intended Hermes profile. Each phase ends with a completion criterion. Do not move to the next phase on guessed claims.

## Phase 1: Automated diagnostic triage (read-only)

Read `AGENT_INSTALL.md` sections 0, 1, 6 and 7 first. Then run from the repo root:

```bash
npm run doctor                                   # same as node scripts/doctor.mjs
node scripts/doctor.mjs --repo "<repo>" --json   # full machine-readable report
node scripts/doctor.mjs --repo "<repo>" --verify # also runs npm run verify
```

The installed skill copy under `<HERMES_HOME>/skills/workstation/hermes-workstation-doctor/scripts/` is identical to `scripts/doctor.mjs`; run it from the repo root, pass `--repo`, or set `HERMES_WORKSTATION_REPO`, because it finds the checkout by its `package.json` name, not by its own folder.

Read every section: `git`, `dependencies`, `upstream`, `contract` (including `liveSchemaAvailable`), `httpRoutes` (including `upstreamCount`), `desktopParity`, `runtime`, `skills` with `skillDifferences`, `plugins` with `pluginStates`, `optional` when present (state only, never a finding), and `logs`. The script exits nonzero for P0 only, so exit 0 is not a clean bill. Preserve user edits to skill files and plugins the user declined or pinned differently; a difference is something to reconcile, not to overwrite. Classify:

- **P0 (broken / crash / security):** used methods or events missing from the vendored or live schema, failed `npm run verify`, missing Electron or `node-pty` binaries, no `hermes` CLI, `HERMES_HOME` disagreeing with the CLI profile, open dev ports `9333`/`9229`, packaged `app.asar` older than the latest `src`/`cli`/`vendor` commit, packaged CLI differing from `cli/canvas.mjs`, missing tracked files, unverifiable inventory, any weakened trust boundary.
- **P1 (upstream drift and Desktop parity):** `vendor/hermes-shared/UPSTREAM.json` behind the source checkout, new upstream methods or events, unmatched `/api/*` routes, no readable live schema or route source (that is *unverified*, not passing), upstream `apps/desktop/src` fixes or features Workstation lacks, and any Desktop punt string from the `parity` finding that sends the user to native Desktop for something Workstation could support. Intentional fallback controls stay.
- **P2 (Workstation defects):** degraded Workstation-unique features: Work/Personal partitions, host-scoped UA rules, loadouts, Alt+Scroll zoom, movable modals, terminal loaders, the `canvas` CLI and bridge, voice/narrator/visualizer, Thinking Orbs, the review indicator, Knowledge Globe vault discovery, the Stream Deck bridge, two-click destructive guards. Also skill-file differences, plugin states other than `enabled-at-pin` and `disabled-at-pin`, and `main.log` error lines. A pinned plugin that waits for the user to enable it, and a branch other than `main`, are P3.
- **P3 (improvements):** new backend capabilities or quality-of-life wins worth adopting in the Workstation design system.

**Completion:** every finding is recorded with exact file paths, commit SHAs or log evidence. Keep diagnostics local; report counts and diagnoses, never raw logs, bridge files or local paths.

## Phase 2: Upstream Hermes and gateway sync

Run when the doctor reports `upstream.commitsBehind > 0` or contract/route drift, and after any `hermes update`, gateway change or native Desktop update.

1. Read the commit log between the `UPSTREAM.json` `sha` and the source checkout `HEAD` for `apps/shared`, `apps/desktop`, `gateway/`, `tui_gateway/`, `hermes_cli/web_routers/` and `tools/`. A local checkout does not prove the running gateway version; compare the running backend too.
2. Decide with the table in `AGENT_INSTALL.md` section 3. For verified source drift, in a disposable copy with a clean `vendor/`, run `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -Sync` (it runs `npm run sync`: `scripts/sync-upstream.mjs` then `scripts/sync-help.mjs`). Require both `SYNC OK` and `HELP OK`, review `git diff --stat -- vendor`, then run `npx vitest run tests/contract.test.ts` to check every entry of `USED_METHODS`, `MAIN_METHODS` and `USED_EVENTS` in `src/shared/used-contract.ts`. If only one generator succeeded, restore both vendor directories.
3. Audit every new or modified OpenRPC method, event and `/api/*` route against `src/main/gateway.ts`, `src/main/hermesHttp.ts`, `src/main/hermesApi.ts`, `src/main/settings.ts`, `src/main/voice.ts`, `src/main/ops.ts` and their `src/renderer/` callers. Compare parameter and result schemas, not just names. Add a method to `src/shared/used-contract.ts` only when a caller really uses it.
4. Review upstream `apps/desktop/src` changes since the last sync for new settings fields, provider/model features, prompt, clarify, vault and OAuth flows, and bug fixes.
5. Re-check the two backend features a sync never proves: `voice_settings` forwarding in **both** ElevenLabs file and streaming synthesis, and `status.update` events carrying `review_start`/`review_end`. Follow step 1 of `compat/README.md`. Never patch the user's installed Hermes; `compat/check_backend.py` is only for an authorized disposable source fork.

**Completion:** `UPSTREAM.json` matches the source checkout `HEAD` (or a binary-only install is recorded as unverified), the contract test passes against vendored and live schemas, and every upstream delta is adopted, declined with a reason, or queued for Phase 4.

## Phase 3: Workstation subsystem inspection

Walk `references/workstation-checklist.md` against the code and the recent `%APPDATA%\hermes-workstation-os\main.log` (dev: `%APPDATA%\hermes-workstation-os-dev\main.log`):

- Browser daily driver: partitions, UA rules, bookmarks, bottom dock, zoom HUD, permissions, popout and rail loadouts.
- Agent piloting: `node cli/canvas.mjs --help`, `canvas snap`, `canvas look --filter --view`, `--profile`, and `workstation-canvas` references matching `canvas --help`.
- Chat and UX: session tab cache and drafts, slash chips, clarify cards, transcript media, movable modals and two-click safety, terminal loaders, unfocused orb animation, review cue, voice.
- After a major update, run the broad sweep from `hermes-workstation-shell` `references/probing-3.md` on the dev copy: `dom-audit.js`, `dom-sweep.js`, `clip-check.js` and `tooltip-audit.js` through `scripts/cdp-run.mjs`. Open Settings first so its subpages are swept.

**Completion:** every checklist subsystem is verified as passing or logged as a concrete P0/P2 item.

## Phase 4: Repair, align and improve

If the user asked only to check or review, stop after Phase 3 and present the prioritized P0 to P3 report. Code changes need the user's authorization.

1. Fix every P0, P1 and P2 item at its root cause with a minimal diff in the owning layer (`AGENT_INSTALL.md` section 7). Load the matching `hermes-workstation-shell` reference first for delicate subsystems: browser UA and passkeys, popouts, voice, gateway protocol.
2. Implement clear, low-risk P3 wins that serve the user's workflow in the Workstation design system: new Hermes settings fields, model/provider controls, tool and plugin UI parity, new gateway events. For an architectural tradeoff or a UI direction choice, ask or report a concrete recommendation instead of guessing.
3. Reproduce once with harmless input, then add or update a targeted Vitest test that fails before the fix, including a positive control proving each guard or validator can fail.
4. Keep `AGENTS.md` under 20,000 characters and `src/shared/used-contract.ts` aligned with real callers. Never remove a test, widen permissions or invent a capability to clear a warning. After two unsuccessful attempts stop and document the exact blocker.

**Completion:** all planned fixes and tests are in place with zero broken callers and no weakened trust boundary.

## Phase 5: Consumer-surface verification, release and closeout

1. **Static and unit gate:** `npm run verify` (`tsc --noEmit`, `vitest run`, design check, `eslint src --max-warnings 0`, `electron-vite build`). Inspect warnings and skips.
2. **Live check:** start the dev copy (`powershell -NoProfile -ExecutionPolicy Bypass -File scripts/dev-restart.ps1`), exercise every changed or repaired surface through CDP or the UI scoped to `[role="tabpanel"]:not([hidden])`, inspect screenshots with `vision_analyze`, and confirm no console errors (`node scripts/watch-console.mjs`). Stop with `scripts/dev-restart.ps1 -Stop` and read its `DEV STOPPED` line showing both ports closed.
3. **Commit and release:** commit on `main` only when the user authorized code changes and `npm run verify` passed. Never push user customizations upstream. Package with `npm run release` (`scripts/release.ps1 -Verify` when the app was closed) and require a `RELEASED` line, not `RELEASE ROLLED BACK` or a failure.
4. **Docs:** update the doc that owns the changed behavior (`AGENTS.md`, `docs/ARCHITECTURE.md`, `docs/CHECKLIST.md`, the matching file under `docs/areas/`) and any changed skill reference in `workstation-canvas` or `hermes-workstation-shell`.

**Completion:** the packaged app is released and startup-verified, the working tree is clean, dev ports are closed, and the final report separates verified items, adopted upstream changes, and anything untested or deferred.

## Pitfalls

- **Never assume `npm run sync` aligns everything.** Why: it only refreshes `vendor/hermes-shared` (writing `UPSTREAM.json`) and `vendor/hermes-help`. Fix: check new loopback routes under `hermes_cli/web_routers/` and `gateway/`, new Desktop features under `apps/desktop/src/`, and the backend features in Phase 2 step 5 separately.
- **Scan all route sources and strip comments before extracting called paths.** Why: Hermes registers most dashboard and native HTTP routes under `hermes_cli/web_routers/` (also `hermes_cli/dashboard_auth/`, `gateway/`, `tui_gateway/`), and comments naming forbidden routes such as `/api/env/reveal` create false unmatched-route alerts. Fix: the doctor strips comments in `src/main`; when matching by hand, also read Desktop's route strings in `apps/desktop/electron/connection-config.ts` of the Hermes checkout when present, and verify dynamic routers before calling a route broken.
- **Scope CDP browser probes to `[role="tabpanel"]:not([hidden])`.** Why: hidden tab panels keep their `<webview>` mounted, so a naive `document.querySelector` hits an invisible tab.
- **Always stop the dev copy.** Why: ports `9333` and `9229` left listening are a local security risk and a P0 finding. Fix: `scripts/dev-restart.ps1 -Stop` and read `DEV STOPPED`.
- **Never test or strip `Electron/x` globally.** Why: Cloudflare Turnstile fails without it, Google sign-in needs the unmodified native UA, and Microsoft sign-in and Teams need it stripped only on their verified hosts.
- **Inspect rendered screenshots in Dark, Light and open modals even when `dom-audit.js` and Vitest pass.** Why: DOM audits miss stacked titles and badges, truncated error text and missing close or drag affordances. Fix: re-capture and re-inspect after every visual fix.
- **Measure `Performance.getMetrics()` (`Nodes`, `JSEventListeners`, `JSHeapUsedSize`) during live sweeps.** Why: rendering per-tab chrome (`BookmarksBar`, `BrowserDock`) on hidden `<webview>` tabs duplicates thousands of nodes and listeners. Fix: mount that chrome only on the active tab; the `<webview>` stays alive and shared-store state is preserved.
- **Read the pinned regression tests before changing UX timing, wording or portal mounts.** Why: `useTwoClick`'s `ARM_MS` arming delay (tests advance fake timers), `Modal` portaling to `document.body` (query `document.body`, not the RTL `container`), compact tab-number reuse and lowercase `humanSchedule` strings are deliberate and covered by existing suites.
- **Guard browser-only DOM calls inside `requestAnimationFrame` callbacks or timers with optional chaining (`el?.scrollIntoView?.(...)`).** Why: jsdom omits methods such as `scrollIntoView`, and a late async callback throws an unhandled error that fails unrelated Vitest files.
- **Diagnose read-only first when asked to "check" or "review".** If the user says not to edit, stop after Phase 3 and present the P0 to P3 report; otherwise continue through Phase 5.
