# Hermes Workstation OS: installation, reconciliation and repair

**Install this UI against the user's own Hermes. Do not replicate the maintainer's environment.** Read [AGENTS.md](AGENTS.md), this file and the [acceptance checklist](docs/CHECKLIST.md) before touching anything. These instructions also apply to upgrades, interrupted installs and machines where the app already opens. Use normal Windows PowerShell from the OS clone, not from a live Hermes checkout. The examples assume Windows 11 x64.

## The merge contract: improve this Hermes, never degrade it

The user already has a working Hermes. Their skills, plugins, memory, sessions, providers, cron jobs, MCP servers and launchers are worth more than anything in this repository. Every step below is additive, reversible and consented. If a step cannot be done that way, do not do it. Report it.

**What a full install adds, and nothing else:**

| Item | Where it lands | Default | Undo |
|---|---|---|---|
| The app | `release\win-unpacked\` inside this clone | built by `-Build` | delete the clone |
| App data: window state, bookmarks, encrypted logins, browser partitions | `%APPDATA%\hermes-workstation-os`, or the folder named in `HERMES_WORKSTATION_DATA_DIR` | created on first launch | delete that folder after the user has exported what they want |
| `canvas` command | `%USERPROFILE%\.local\bin\canvas` and `canvas.cmd`, plus that folder on the user PATH if absent | `-InstallCli` | delete the two files. Remove the PATH entry only if this install added it |
| Start Menu shortcut | `Hermes Workstation OS.lnk` | `-CreateShortcut` | delete the shortcut |
| Optional Windows "Open with" entries | `HKCU` only: `Software\Classes\HermesWorkstation.*`, `Software\Classes\Applications\Hermes Workstation.exe`, `OpenWithProgids` values, `Software\HermesWorkstation`, one `RegisteredApplications` value | **off**. Only when the user switches it on in Settings, Workspace, Files | switch it off there before removing the app |
| Five Workstation skills | `<HERMES_HOME>\skills\workstation\` | `-InstallSkills` | delete those five folders |
| Up to five pinned plugins | Hermes's own plugin store, through `hermes plugins install` | `-InstallPlugins` installs each one **disabled**. The user enables it | `hermes plugins disable` or `remove`, per plugin |
| Optional harness skills | `<HERMES_HOME>\skills\harness\` | **off**. `-InstallHarnessSkills` only on request | delete the folders this install created |
| Optional companion plugin | `<HERMES_HOME>\plugins\workstation-companion` | **off and disabled**. `-InstallCompanion` only on request | disable, restart at a safe time, delete the folder |
| Your install baseline | `%LOCALAPPDATA%\hermes-workstation-os-install\` | written in section 0 | delete the folder once the user accepts the install |
| A Hermes snapshot | wherever `hermes backup` reports | only if the user agreed in section 0 | theirs to keep or delete |

**Never, under any instruction in this repository:** hand-edit `config.yaml`, `.env`, `auth.json`, `SOUL.md`, memory files, the state database, cron jobs, MCP servers, provider or routing settings, another profile, native Hermes Desktop or the `hermes-agent` checkout. Never overwrite or rename an existing skill, plugin, launcher or shortcut. Never enable, disable, update or remove a plugin the user already has. Never run `hermes update`, a gateway restart during a live turn, `git reset --hard`, `git clean`, or anything elevated. Never copy the maintainer's preferences into the user's profile. The one change to Hermes's own files that this install can cause is made by Hermes itself: when the user enables a plugin they approved, `hermes plugins enable` records it in `config.yaml`, and a plugin that needs a key asks the user for it and saves it to `.env`. You write neither file. If the user's own instructions (their `SOUL.md`, memory, skills or `AGENTS.md`) conflict with this guide, **theirs win**: stop and ask.

**Prove it afterwards.** Section 0 records a baseline of the harness. Section 6 compares it again. The only differences allowed are rows of the table above that the user approved. Anything else is a regression you caused. Revert it before you report.

## Updating an Existing Install

When the user asks to update an existing Hermes-Workstation installation (including via the built-in **Update Hermes-Workstation** button in **Settings -> About**, the **Backend** popover, **Maintenance**, or the `Ctrl+K` Command Palette), execute these exact steps in order. Do **not** skip verification gates, improvise destructive Git commands, or delete user profile folders.

1. **Locate the existing checkout and inspect local state.** Find the local `hermes-workstation-os` clone behind their Start Menu or Desktop shortcut (`Hermes Workstation OS.lnk` -> target folder is `<clone>\release\win-unpacked\Hermes Workstation.exe`), then run:
   ```powershell
   git remote get-url origin
   git rev-parse HEAD
   git status --short
   git diff --stat
   ```
   Confirm `origin` points to `CoeusInstitute/hermes-workstation-os`. Save any open work first. **Never** delete `%APPDATA%\hermes-workstation-os` (bookmarks, saved logins, browser cookies, loadouts) and **never** touch native Hermes Desktop or the user's Hermes `config.yaml`, `.env`, sessions, or memory.
2. **Back up local edits outside Git, then fetch and review upstream safely.** Because public releases on `CoeusInstitute/hermes-workstation-os` may squash commit history into clean release commits, a plain `git pull` can fail with `unrelated histories` or non-fast-forward conflicts:
   - First save any uncommitted changes or local commits to a backup folder **outside** the Git clone:
     ```powershell
     $bak = Join-Path $env:LOCALAPPDATA ("hermes-workstation-os-install\backup-" + (Get-Date -Format "yyyyMMdd-HHmmss"))
     New-Item -ItemType Directory -Force $bak | Out-Null
     git diff > "$bak\local-uncommitted.patch"
     git rev-parse HEAD > "$bak\previous-head.txt"
     ```
   - Fetch `origin/main` and inspect the incoming diff for security risks before applying:
     ```powershell
     git fetch origin main
     git diff HEAD..origin/main --stat
     ```
   - If the checkout has no local edits, align cleanly onto `origin/main` on a fresh branch swap or clean staging clone (**never** run `git reset --hard` over unbacked edits or `git clean -fdx`). If the user has intentional local customizations (such as custom browser profile labels or starter loadouts), re-apply their saved patch cleanly after reviewing conflicts.
3. **Refresh locked dependencies and check `vendor/` sync.**
   - If `package-lock.json` changed, run:
     ```powershell
     powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -InstallDeps
     ```
   - Confirm Electron's binary actually landed (`Test-Path node_modules\electron\dist\electron.exe`); if blocked by npm install-script policy, run `node node_modules/electron/install.js`.
   - Compare `vendor/hermes-shared/UPSTREAM.json` with the user's local Hermes checkout (section 3). Keep the shipped snapshot unless the local Hermes checkout is newer and clean.
4. **Run all 5 verification gates before building.**
   ```powershell
   npm run verify
   ```
   Require exit code `0` across all 5 gates (`tsc --noEmit`, Vitest, design check, ESLint `--max-warnings 0`, and production `electron-vite build`). If `npm run verify` fails twice, **STOP** and report the exact failure instead of bypassing checks.
5. **Rebuild and atomically swap the packaged app.**
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -Build
   ```
   Require a `RELEASED` line (not `WAITING`, `FAILED`, or `ROLLED BACK`). Keep `release\win-unpacked.prev` until the user confirms the updated build starts cleanly.
6. **Refresh the `canvas` CLI shim and all 5 bundled Workstation skills without clobbering user edits.**
   - Inspect installed skill parity first:
     ```powershell
     $homeDir = Split-Path (hermes config path) -Parent
     node scripts/integrations.mjs "$homeDir"
     ```
   - Install any newly added bundled skills (for example `rapid-response`) and update unmodified files under `<HERMES_HOME>\skills\workstation\*` (`workstation-canvas`, `hermes-workstation-doctor`, `hermes-workstation-shell`, `rapid-response`, `kanban`). If a user customized an existing skill file, merge only new rules/sections with consent rather than overwriting it.
   - Re-run `python -B skills/workstation-canvas/scripts/check-knowledge.py --self-test` and confirm the packaged `canvas` CLI hash matches `cli\canvas.mjs`.
7. **Verify live and report.** Run `node scripts/doctor.mjs --repo "$PWD" --json`, confirm the new version opens cleanly with `Backend ready` and intact browser/profile data, and summarize: (a) old vs new version, (b) what changed, (c) verification gate totals, (d) any skills added/merged, and (e) the exact rollback backup path (`$bak` and `release\win-unpacked.prev`).

## 0. Establish scope and a recovery point

1. Ask which **Hermes profile** should answer only if the intended one is unclear. Work and Personal in the browser are two Chromium partitions, not Hermes profiles. A different Electron data directory is not a different backend either. Do not create accounts or switch a sticky default to make discovery pass. For a profile that is not the sticky default, set `$env:HERMES_HOME` to that profile's **existing** folder in this PowerShell window only (a wrong path makes Hermes start an empty profile there), confirm that `hermes config path` now names its `config.yaml`, and run every later command, the app and the `canvas` CLI from that same window. Never save it as a user or system variable.
2. Use the user's existing preferences where known: displays, browser split, provider, local versus cloud speech, note sources, accessibility, and which integrations they want. Do not trawl sessions, credentials or vaults to infer them. Offer a short plan naming changes to PATH, shortcuts, profiles, plugins, network use and optional features. Get consent for these, downloads, paid calls and any restart. A quick install means neutral defaults, not permission to approve prompts.
3. Preserve the user's work. Leave native Desktop, the Hermes installation, config, state database, gateway, other profiles and other shells intact. Only add bundled skill files under the approved profile, and let Hermes itself manage authorized plugins and settings. Never print `.env`, attach output, bridge files, cookies, profile contents or full logs. Keep diagnostics local: even preflight contains local paths and vault names. Never push user customizations upstream.
4. Record the selected OS commit and status below. Back up changed source, any prior skills, launchers, shortcuts and the current user PATH locally **outside Git**, with a list of what existed. Save open work first. For an upgrade use a separate clean checkout, not `reset --hard`, `clean`, a forced install or an overwrite. A Git ZIP has no revision or missing-file baseline: compare with a trusted clone before repair.

```powershell
git remote get-url origin
git rev-parse HEAD
git status --short
git ls-files --deleted
git ls-tree -r --name-only HEAD -- scripts skills harness-skills plugins cli vendor tests fixtures build docs src compat
Get-Command hermes,node,npm.cmd,git,canvas -All -ErrorAction SilentlyContinue
hermes --version
hermes config path
hermes gateway status
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -PreflightJson
```

5. Record the harness baseline **before any install step**, in a private folder outside Git and outside any synced folder. Every command is read-only. Keep the files local and never paste them into a report: they name the user's skills, jobs and servers.

```powershell
$base = Join-Path $env:LOCALAPPDATA 'hermes-workstation-os-install\baseline'
New-Item -ItemType Directory -Force $base | Out-Null
hermes skills list            > "$base\skills.txt"
hermes skills list-modified   > "$base\skills-modified.txt"
hermes plugins list --json    > "$base\plugins.json"
hermes cron list              > "$base\cron.txt"
hermes mcp list               > "$base\mcp.txt"
hermes status                 > "$base\status.txt"
[Environment]::GetEnvironmentVariable('Path','User') > "$base\user-path.txt"
Get-Command canvas -All -ErrorAction SilentlyContinue | Select-Object Source > "$base\canvas-before.txt"
$homeDir = Split-Path (hermes config path) -Parent
Get-FileHash "$homeDir\config.yaml" | Select-Object Hash > "$base\config-hash.txt"
Get-ChildItem "$homeDir\skills" -Recurse -Filter SKILL.md | ForEach-Object { $_.FullName.Substring($homeDir.Length) } > "$base\skill-files.txt"
```

If a subcommand does not exist on this Hermes version, note it and record the equivalent by listing the folder. Offer the user Hermes's own snapshot as the recovery point: `hermes backup --quick -l before-workstation-os`. It copies critical state files, so run it only with their agreement and tell them where it was written.

## 1. Resolve the actual installation

* Stop on elevation, non-Windows-11 x64, no usable local `hermes`, missing config, conflicting command locations or disagreement between `hermes config path`, the selected profile and `hermes.home`. Do not create an empty fallback profile. Run Hermes's own setup first if unconfigured. Confirm the same command and profile from the user's normal launcher environment. An alias that only works in one shell is insufficient.
* A profile may have its own `config.yaml`, `skills`, `plugins` and `state.db` while sharing `tools` and `hermes-agent` with the parent of `profiles`. Compare `hermes.checkoutPath` with the install directory from `hermes --version`. For a separate, trusted source tree set `$env:HERMES_WORKSTATION_CHECKOUT = 'C:\Source\hermes-agent'` in this process, then repeat preflight. This is the checkout itself, **not** the data home. Do not persist a global home override. An old or unrelated checkout is worse than no checkout. A remote-only backend or WSL-only CLI is not a verified native Windows install.
* A CLI status string, `authFilePresent`, `envKeysPresent`, `workstationPlugins`, `hasNvidiaGpu` and `canvasOnPath` are hints. They do not prove attachment, authentication, plugin activation, CUDA execution or launcher ownership. Provider readiness is established by the user's configured model in the connected UI, not by demanding an OpenRouter key. Keep existing provider, routing, MCPs, skills and policies. Never restart the gateway serving the installation turn.
* Confirm a usable monitor (1920 pixels or wider recommended), non-synced build folder and working Git. Re-open the shell after a PATH change. Identify other `canvas` commands and existing shortcuts **before** installation. If they belong to a different application leave them alone; use the explicit OS CLI below and report the global command unresolved.

## 2. Recover dependencies, not just JavaScript packages

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -InstallDeps
npm ls --depth=0
node -p "require('./package.json').engines.node"
```

Check `$LASTEXITCODE` after **each** native command. Stop on any failure. The lock requires Node `^22.22.2 || ^24.15.0 || >=26.0.0`. Prefer a compatible LTS. Setup can use winget for Git and Node, then runs `npm ci --include=dev`, which replaces local `node_modules`. If winget is absent or needs elevation, have the user install the prerequisites and reopen a normal terminal. Do not substitute an unpinned dependency update. Inspect npm warnings separately from test results.

Blocked install scripts can leave an apparently successful install without binaries. Check `node_modules/electron/dist/electron.exe`, `node_modules/node-pty/prebuilds/win32-x64/pty.node` and a working esbuild transform. Setup retries Electron and esbuild installers and the PTY prebuild helper. On failure verify proxy/cache access, architecture and toolchain, then retry only the failed stage. Do not enable all lifecycle scripts globally. The real PTY check is a command in a packaged terminal tab. Python 3 is needed for the optional skill validator; source sync needs Hermes's own compatible Python, not an arbitrary system interpreter.

## 3. Decide whether to sync

Compare `vendor/hermes-shared/UPSTREAM.json`, preflight `checkoutSha`, the checkout's `git rev-parse HEAD`, and the running backend version. A local checkout is not proof of the running gateway version.

| Observed | Action | Required evidence |
|---|---|---|
| Same source revision | Keep the shipped snapshot. | Contract tests against vendor and local source. |
| **This Hermes is older than the shipped client** (preflight `olderThanClient: true`; the official 1.1.2 is) | Keep the shipped client and do not run `-Sync`. The app falls back where this Hermes lacks a feature (`NEWER_THAN_RELEASE` in `src/shared/used-contract.ts`). | Contract test passes; the doctor says so as `P3`. |
| Newer revision | Review changes in `apps/shared`, `apps/desktop`, `gateway`, `tui_gateway` and `hermes_cli`. Verify the checkout is clean and belongs to this Hermes, then sync in a disposable copy. | Both `SYNC OK` and `HELP OK`, expected SHA, reviewed diff, full verification and live attach. |
| Binary only, missing Git metadata, Desktop sources or Hermes Python | Keep the bundled client. Do not fabricate a checkout or delete vendor. | Record unavailable comparisons and skipped tests. Exercise every required feature live; never claim source parity. |
| Required method, event or setting has changed | Follow the patch loop in section 7. | Before and after reproducer, contract and live feature results. |

```powershell
# Only for the reviewed source branch above:
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -Sync
git diff --stat -- vendor
# Always:
npx vitest run tests/contract.test.ts
```

Both generators have to finish. If only one succeeds, return **both** vendor directories to the checkpoint in the disposable copy. Never hand-edit vendor, silently regenerate the lock or treat a skipped live schema as a pass. `-All` stops when this Hermes is newer than the shipped client, and carries on when it is older. On a custom installation use individual stages instead of rerunning `-All` blindly.

## 4. Choose local defaults before the first launch

* Use Settings and saved loadouts first. Verify Work and Personal with two harmless tabs. The two partition IDs must remain distinct. If source customization is requested, use neutral labels in `src/shared/browserProfiles.ts`, `src/renderer/viewport/mail.ts`, `tabCompact.ts` and `loadouts.ts` in the same viewport directory. Check `BrowserTab.tsx`, `Palette.tsx`, `tests/rev77-profiles-dock-agent.test.tsx` and `tests/rev42-tab-loadouts.test.ts`. Existing saved loadouts are not replaced by changing starter data. No real mailboxes, private URLs or account identifiers in tracked files.
* **Vault scope matters.** By default the Globe discovers registered Obsidian vaults plus `OBSIDIAN_VAULT_PATH`. Before starting the app confirm that scope. To exclude vaults set `$env:HERMES_WORKSTATION_VAULTS = '[]'`, or use `'Notes=C:\Vaults\Notes;Lab=C:\Vaults\Lab'` with distinct IDs for an approved subset. An invalid explicit list does not fall back to every vault. This controls Globe vault inputs, not native Hermes memory, Honcho or the separate Obsidian plugin. A hide toggle is not a scan exclusion. Confirm the actual list after launch.
* `HERMES_WORKSTATION_DATA_DIR` selects an explicit local Electron data folder; use a new absolute path, not another app's profile. If using any override, including `HERMES_HOME`, launch the app and CLI from the same environment. A Start Menu shortcut does not inherit a terminal's process-only settings. `-CreateShortcut` refuses when `HERMES_HOME`, `HERMES_WORKSTATION_DATA_DIR`, `HERMES_WORKSTATION_VAULTS` or `HERMES_WORKSTATION_CHECKOUT` exists only in the current window, because the app would then open a different profile, data folder or vault scope. It only warns about `OBSIDIAN_VAULT_PATH`, `HERMES_DESKTOP_EXE` and the Stream Deck settings, which your own terminal can inherit from Hermes's `.env`: tell the user what the shortcut will not carry. A value saved as a user or system variable is inherited and is fine. When it refuses, use a user-approved local launcher with those same non-secret overrides. Confirm the same scope again after a cold start. Do not share one data override between dev and packaged copies.
* Retain the user's provider. Confirm microphone permission and engines before optional voice tests. Do not send audio to a cloud service without permission. The Stream Deck client is opt-in (`HERMES_WORKSTATION_STREAMDECK=1` or a supported local `HERMES_STREAMDECK_URL`) and requires a separate compatible companion. Do not install the maintainer's automations, private plugins, memory, logs, model routes, accounts or data to imitate a screenshot.

### Backend features that must be verified separately

| Feature | How to check and what to do when absent |
|---|---|
| Review indicator | `review.summary` alone is a past result. Check for `status.update` with `review_start` and `review_end` from the backend and the reviewing banner through completion. Respect disabled background review. Never turn it on to manufacture a test. |
| ElevenLabs tuning | Confirm that both file and streaming synthesis forward `voice_settings` to the SDK. The UI saving five values does not prove it. Check a supported model and SDK; test both paths with permission. If either feature is missing, record the limit, then offer the opt-in companion plugin (section 5b). Maintainers of a Hermes fork can use [the source patch](compat/README.md) instead. Never edit the user's Hermes checkout. |
| Session cost | `Cost` sums what Hermes recorded for the session, its compression ancestors, its auxiliary calls and its delegated sessions. The app adds nothing of its own. On OpenRouter a stock release may record a list-price estimate and leave narration one-shots out of the session. Compare one finished turn with the same request on OpenRouter's Activity page. If the user wants the reported charge recorded, offer the opt-in companion plugin (section 5b). Never edit usage records by hand. |
| Local transcription | `CUDA GPU detected` is a probe in a separate Python process. Test actual dictation and verify engine selection in local backend logs. If it uses CPU, check the gateway account, runtime and supported CUDA libraries in that process, not another project's Python environment. Keep CPU fallback. |
| Obsidian tab | The pinned plugin discovers `OBSIDIAN_VAULT_PATH` from its own startup environment, sibling vaults and common folders. It does not use the Globe override. Confirm which vaults this reveals before enabling. Use the approved Hermes environment mechanism for a local path and schedule a safe reload if needed. Refreshing note caches alone does not repeat discovery. If the plugin cannot restrict the list sufficiently, leave it off. |
| Flow | The staged draft must explicitly name `workstation-canvas references/recordings.md`. Verify the learned steps use Canvas with the correct profile and tab, not a different browser, then test on a harmless example. Never rewrite a third-party installed skill. |
| Local enhancements | Honcho needs an independently configured workspace. An optional `scripts/openrouter_policy/policy.json` under the profile supplies model badges and which endpoint's price is quoted, not model selection. An optional `scripts/memory_audit/last_report.json` supplements graph health. A vault writer or lessons mirror is not required for ordinary files. No such policy, audit, background capture, external MCP server, hardware service or personal database is installed. File formats and switches: [docs/local-enhancements.md](docs/local-enhancements.md). Look for what the user already has before offering anything new. |

## 5. Verify, build and wire only missing pieces

Each line is a separate gate. Work from the clone root. A failure leaves previously completed steps in place. Use the separate stages instead of `-All` with process overrides or an existing CLI. Preserve evidence, correct the first failed stage, then resume there.

```powershell
npm run verify
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -Build
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -InstallCli
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -InstallSkills
python skills/workstation-canvas/scripts/check-knowledge.py --self-test
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -CreateShortcut
hermes plugins pack show hermes-pack.yaml
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -InstallPlugins
# Optional, only when the user asks (sections 5a and 5b). Never part of -All:
# powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -InstallHarnessSkills
# powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -InstallCompanion
```

If `python` is not on PATH, invoke a confirmed Python 3 executable by absolute path with the same skill validator arguments. If unavailable, report the check as skipped. Do not install another runtime just for this check.

1. Require typecheck, Vitest, design lint, ESLint and Electron build to pass. Inspect warnings and skips. `-Build` calls `scripts/release.ps1 -Verify`; require `RELEASED`, not `WAITING`, `FAILED` or `ROLLED BACK`. It may close and reopen **this checkout's** packaged app. When initially closed it can close again after startup verification. A startup check is not a connected session.
2. Inspect `release/win-unpacked/Hermes Workstation.exe`, `resources/app.asar`, `resources/app.asar.unpacked/node_modules/node-pty` and `resources/cli/canvas.mjs` under the same release. Compare source and packaged CLI with `Get-FileHash`. Verify the shortcut `Hermes Workstation OS.lnk` targets this executable. Confirm `%USERPROFILE%\.local\bin\canvas` and `canvas.cmd` select that CLI; test from a fresh terminal and the agent's shell, not just the installer.
3. The `skills/workstation` category in the selected Hermes home must contain all **five complete trees**: `workstation-canvas`, `hermes-workstation-shell`, `hermes-workstation-doctor`, `rapid-response`, and `kanban`. A hub alone is not enough. Setup adds missing files and refuses conflicting files or duplicate skill directories in the profile. Also check externally configured skill roots. If a name already exists, compare the effective skill source and its references. Preserve user additions, get approval to merge conflicting files, and avoid duplicate names. Confirm all five appear in the effective skill catalog in a fresh session.
4. Plugin pack entries are **references, not installed code**. For each missing entry the installer runs `hermes plugins install <catalog-name> --ref <full-sha> --no-enable`, so a new plugin lands **disabled**. It then reads the CLI status and Hermes's own install record (`plugins\.install-metadata.json`). A receipt file inside a plugin's folder is written by its publisher and proves nothing. Before approving, compare each `hermes plugins info <catalog-name>` source and subdirectory with the pack. Hermes may ask for a key a plugin needs at install, and for Python dependencies when the plugin is enabled. Those answers are the user's: use an interactive terminal and do not answer for them. Setup continues through the remaining entries after a failure and reports partial status with a nonzero exit. Verify the core separately.

   **Enabling is a separate step, and it is the user's.** `hermes plugins enable <name>` writes the plugin into `config.yaml` and makes a running gateway reload all of its plugins, which can disturb a turn in progress, yours included. The installer prints the exact command for each waiting plugin (`PLUGIN <name>: installed at its pin, NOT enabled`). Have the user run those commands from a normal terminal when no agent turn is running, or run them yourself as the last action of your turn with their yes. Check the tabs in a new session afterwards. Never force, mass-enable or replace an installed revision. A plugin the user disabled stays disabled until they say otherwise. A different ref may be intentional; keep it and document the exception. An unknown record or status is not proof that a plugin is broken or absent. `hermes plugins pack show` alone is **not** a test of installation.

| Catalog entry | Runtime check after authorized activation |
|---|---|
| `workflow-record` | Record only a disposable example page. Stop, inspect the actions locally and verify the `/learn` handoff without publishing or replaying real activity. |
| `hermes-memory-ui` | Memory tab reads the intended provider and profile. Do not expose contents in a report. |
| `hermes-memory-wiki` | Runtime name `memory-wiki`. Open Wiki and distinguish an empty index from a missing plugin or route. |
| `hermes-security` | Confirm the tab loads and shows its configured state. No scan is required for installation. |
| `obsidian-memory` | Verify the user's approved plugin vault independently of the Globe. Check browser and single-vault sphere. |

If activation requires a restart, hand off to a safe interruption point and repeat the checks in a new session. Missing or declined integrations mean **partial**, not a failed core app and not a full install.

### 5a. Optional harness skills: merge, do not stack

`harness-skills\` holds general Hermes skills that are not about Workstation: a filing system for lessons from errors (`lessons-learned`) and the others listed in [harness-skills/README.md](harness-skills/README.md). They are offered, not required. Each one adds a line to the skill index Hermes carries in every session, so more is not better.

1. Show the user the list, one line per skill, and let them pick. Installing none is a complete install.
2. Before copying, look for overlap in **all** skill roots, not just the profile folder: `hermes skills list`, the profile's `skills\` tree, and any external or project skill directories their config names. Overlap means the same name **or the same job** under another name, such as a "pitfalls", "lessons", "postmortem" or "cron" skill.
3. Same name exists: the installer keeps the user's skill and prints `KEPT`. Do not rename either copy so that both load. Read both, then offer a merge **into their skill**: add only the rules or topic files they lack, in their skill's format, noting the source. Their wording wins on conflict.
4. Same job under another name: do not install the bundled one. Offer its missing rules as additions to theirs.
5. No overlap and the user wants them: `scripts/setup.ps1 -InstallHarnessSkills` installs every bundled harness skill that has no conflict. It compares folder names and declared skill names inside the profile's `skills\` tree. It refuses outright when the profile's config lists external skill folders, because it cannot see into them: copy by hand in that case. For a subset, copy only the chosen folders into `<HERMES_HOME>\skills\harness\` by hand, never over an existing file.
6. These skills were distilled on one Windows machine. Read each one before installing and tell the user which parts do not fit their setup (shell, paths, memory provider). Trim after install with their approval instead of leaving rules that are false on their machine.
7. Open a fresh session. Each chosen skill must appear exactly once in the skill catalog, and every skill the user had before must still appear, unchanged in count and content. Compare with the baseline.

### 5b. Optional companion plugin: decide from evidence

Read [plugins/workstation-companion/README.md](plugins/workstation-companion/README.md) in full first. The plugin wraps Hermes functions in memory to add live review status events, ElevenLabs tuning and OpenRouter session costs recorded from reported charges. It is off by default for a reason.

1. **Does the user want any of the three features?** No background review, no ElevenLabs and no OpenRouter: skip the plugin and say so.
2. **Does their Hermes already do it?** Run the plugin self-check with Hermes's own Python from the Hermes source folder. Preflight reports `hermes.python.path` and `hermes.checkoutPath`; the command is in the plugin README. `native` means skip that feature. `unsupported` means the plugin would stay idle on this version: skip and report the limit. `supported by plugin` justifies going on. `not loaded in this process` and `cannot import` are not evidence either way: note them and read the state lines in `agent.log` after the user enables the plugin.
3. **Is another plugin already doing it?** Search the user's plugins for wrappers on the same functions. Two wrappers on one function double the events. The plugin stands down when it detects one, but check anyway.
4. With the user's explicit yes: `scripts/setup.ps1 -InstallCompanion` runs the self-check first, copies the plugin only if it passes, and never enables. Then `hermes plugins doctor workstation-companion`. The user enables it and chooses when to restart the gateway. Never restart the gateway that is serving this conversation.
5. Verify live as the README describes, then read `logs\agent.log` for lines starting `workstation-companion:`. On any doubt, disable it first and confirm stock behavior returns.
6. Repeat step 2 after every Hermes update. When upstream gains the feature the plugin goes idle by itself. Remove it then.

## 6. Reconcile the clone against the actual installation

```powershell
$homeDir = Split-Path (hermes config path) -Parent
node scripts/integrations.mjs "$homeDir"
node scripts/doctor.mjs --repo "$PWD" --json
Get-Command canvas -All
$env:CANVAS_PROFILE = 'packaged'   # for these three checks only
node cli/canvas.mjs tabs
node release/win-unpacked/resources/cli/canvas.mjs tabs
canvas tabs
Remove-Item Env:CANVAS_PROFILE
```

Open the packaged app in the intended environment before running the live checks. Use a temporary shell for overrides. `doctor` exits nonzero for P0 only. Read **every** finding, `skillDifferences`, `pluginStates`, `contract.liveSchemaAvailable`, `httpRoutes.upstreamCount`, `runtime` and `logs`. `where canvas` finds a name, not its owner. A listening port is not a valid response. Require a matching tab list through all available paths, including a harmless tab created for the check. Do not assume tab 1 or a blank profile. Never clear caller identity to get past a refusal.

1. From the new UI ask for a short synthetic reply. Confirm `Backend ready`, `[workstation-ui: surface=hermes-workstation ...]`, intended profile, provider, streaming, session reopen, file handling and appropriate metrics. Speed and cache values can be unavailable on idle history. Verify the agent selected `workstation-canvas`, not native Desktop. Inspect OS `main.log` and profile `logs/agent.log` locally for repeated failures. Share counts and diagnoses only.
2. Run `canvas open https://example.com --new --bg`, then `canvas -t N snap --max 10 --text 500` with the returned number. Verify Example Domain, inspect a popout and its annotation path, then `canvas close N` for the disposable tab only. Verify the change appears in the same window. Check both partitions, loadout restore, terminal `Get-Location`, floating Files, settings, four appearances and a thinking orb. Follow [the checklist](docs/CHECKLIST.md) for each enabled integration.
3. Close normally, reopen from the user's actual launcher and repeat the profile, vault scope, CLI and persistence checks. If multiple copies exist, compare exact executable paths, never process names alone. If the packaged CLI fails while the source CLI works, compare `package.json` `extraResources`, packaged file hashes and shim targets before editing the bridge.

4. **Prove nothing else changed.** Repeat the baseline commands from section 0 into a second folder and compare. `config-hash.txt` must be identical **before any plugin is enabled**: take it right after the last install stage. Once the user enables an approved plugin the hash changes, because Hermes records the plugin there. Take it again then: the enable commands are the only thing that ran in between. A change at any other point is yours to explain, unless the user changed a setting themselves through the UI. `cron.txt` and `mcp.txt` must be identical. `plugins.json` may differ only by plugins the user approved. `skill-files.txt` may gain only files under `skills\workstation\` and approved folders under `skills\harness\`. No line may disappear or change. `skills-modified.txt` must not gain entries. The user PATH may gain exactly one folder. Any other difference is yours to explain and revert before the report.

## 7. Find what was missed, then patch the smallest responsible layer

**Repeat this loop after each repair and every update.** Make a private checklist with columns `capability | expected source | installed evidence | real result | disposition | next action`. Derive rows from the actual checkout, not just this guide. Include new or renamed files in later versions.

```powershell
git diff --name-status HEAD
git ls-files --deleted
git ls-tree --name-only HEAD
git ls-files scripts skills harness-skills plugins cli build vendor fixtures tests docs compat
git ls-files 'src/main/*' 'src/preload/*' 'src/shared/*' 'src/renderer/*'
git grep -n -i -e 'HERMES_' -e 'process.env' -- src/main cli scripts
git grep -n -e 'plugin' -e 'workflow-record' -- src/main src/renderer skills
npm ls --depth=0
```

**Derive the expected inventory from the tree, not from memory and not from this guide.** New top-level folders appear in later versions. For every entry of `git ls-tree --name-only HEAD`, answer one question: is it built into the app, copied into the profile, registered with Hermes, or documentation? Then find its evidence.

| In the repo | Lands as | Evidence it is in place | Evidence it works |
|---|---|---|---|
| `src\`, `vendor\`, `build\`, `package*.json` | the packaged app | `RELEASED` line, executable and `app.asar` present, `git status` clean | cold launch, `Backend ready`, one synthetic turn |
| `cli\canvas.mjs` | `resources\cli\canvas.mjs` and the two shims | equal file hashes, `Get-Command canvas -All` shows one owner | `canvas tabs` matches the window through all three paths |
| `skills\*` | `<HERMES_HOME>\skills\workstation\*` | `scripts/integrations.mjs` reports no differing file | a fresh session lists each once and picks `workstation-canvas` for a canvas task |
| `hermes-pack.yaml` | plugins in Hermes's store | `enabled-at-pin` per entry, or a recorded exception | each tab opens and shows its real state |
| `harness-skills\*` (optional) | `<HERMES_HOME>\skills\harness\*` | `optional.harnessSkills` in the inventory JSON | appears once, and the user's skills are unchanged |
| `plugins\workstation-companion` (optional) | `<HERMES_HOME>\plugins\workstation-companion` | `optional.companion` in the inventory JSON | state lines in `agent.log`, live indicator, audible tuning, one turn's `Cost` against OpenRouter's Activity page |
| `compat\` | nothing on a user machine | not applied | not applicable: it is for maintainers of a Hermes fork |
| `docs\`, `AGENTS.md`, this file | nothing | present in the clone | you read the one for the area you are about to touch |
| `fixtures\`, `tests\`, `scripts\` | nothing outside the clone | `npm run verify` totals | no skipped suite you cannot explain |

**Their Hermes is not the maintainer's.** Check which of these apply before assuming a default:

| Their setup | What changes |
|---|---|
| Named or non-default profile, custom `HERMES_HOME` | Select it for one PowerShell window as section 0 step 1 describes. Every path comes from `hermes config path`. Launch the app and the CLI from the same environment. No shortcut when process overrides are needed. |
| Hermes installed without a Git checkout, or as a binary | No sync, no source contract check, no help regeneration. Keep the vendored snapshot, test every feature live, and say that source parity is unverified. |
| Hermes's Python is a managed runtime, a venv, or missing | Preflight reports which. Voice engine probes and the companion `--hermes` report need that exact interpreter. Never substitute system Python. |
| Skills in external directories or project folders | The installer scans only the profile's `skills\` tree. You check the rest for overlap in name and purpose. `-InstallHarnessSkills` refuses when `skills.external_dirs` is set. |
| The skill curator is on, or the background review edits skills | Skills copied by setup carry no agent provenance marker, so the curator treats them as user-owned and leaves them alone. Do not run `hermes curator adopt` on them, and warn the user that `adopt --all-unmanaged` would hand them to the curator. If a background review later edits an installed copy, the doctor reports the file as different: keep the user's copy and merge by hand. Check `hermes curator list-unmanaged` on their version instead of assuming. |
| Plugins already installed at other revisions, or disabled on purpose | Leave them. Record `different-ref` or `disabled` as the user's choice and test the tab as it is. |
| A different provider, a local model, no OpenRouter | Keep it. Cost, cache and pricing widgets may be empty, which is not a defect. Test with their model. |
| No Obsidian, or vaults that must stay private | Set `HERMES_WORKSTATION_VAULTS` to `[]` or to the approved subset before first launch. The Globe then shows skills and memory only. |
| No NVIDIA GPU, no microphone, no speech keys | Voice is optional. Leave it off. Do not install speech packages to fill a panel. |
| Another `canvas` command, another Electron shell, or an older copy of this app | Do not take over the name. Use `node cli\canvas.mjs` explicitly and compare executable paths, not process names. |
| A managed work machine: proxy, blocked scripts, redirected Documents or AppData, no winget | Clone outside synced folders. Expect blocked postinstall binaries (section 2). Ask before any download. Stop at a policy block and do not work around it. |
| Hermes older or newer than the vendored revision | Section 3. Older, such as an official release: keep the shipped client, never sync it back, and report what the doctor lists as fallback. Newer: review the diff, sync in a disposable copy and run the contract test. |
| More than one gateway, or a remote backend | The app attaches to one local gateway. Confirm which profile it serves. A remote-only backend is unsupported. |
| The user's own Hermes rules conflict with a step here | Theirs win. Stop, quote the conflict and ask. |

**Rules of record for a patch.** Before changing code in an area, read its contract: the matching file in `docs\areas\` for the surface, `docs\protocol-notes.md` and `docs\protocol\` for anything that crosses the gateway, and the matching lessons file listed in `skills\hermes-workstation-shell\SKILL.md`. Those lessons record failures that were already paid for. A patch belongs in this clone. A missing backend behavior is reported upstream or covered by the optional companion plugin. It is never patched into the user's Hermes checkout.


* **Missing tracked file:** compare `git ls-tree -r HEAD` and a fresh clone at the same verified revision. Distinguish sparse checkout, intentional deletion, packaging exclusions and local overrides. Restore only the approved path from that revision after backing it up. If absent upstream, record the missing component; never fetch a private counterpart. Use `git diff --name-status <previous>..<current>` when both revisions exist.
* **Missing capability:** start at the actual button, command or skill. Follow the renderer call to `src/preload`, `src/shared`, `src/main`, the active gateway method or loopback route and the exact plugin manifest. Check both success and error payloads. A skill file, installed manifest, enabled plugin and functioning tab are four different checks. Look for duplicate categories, disabled tools, stale gateways and unsupported provider features before writing code.
* **Contract drift:** compare `methods`, `x-canonical-methods`, `x-notifications` and parameter/result schemas in `gateway-contract.openrpc.json` with the running version. Update the precise caller, parser and tests, then `src/shared/used-contract.ts` only for calls actually used. Check `src/main/gateway.ts`, `hermesApi.ts`, `settings.ts` and `voice.ts` as relevant. Recheck HTTP routes separately. Never remove a test, widen permissions or invent a capability to clear a warning.
* **Environment mismatch:** check actual executable, profile, working directory, account scope, launch environment, `PATH`, source root, Python interpreter and backend version. For no local Python or source, mark source-based maintenance and voice probes unverified. For a broken local audio engine verify packages and device support in the same runtime, not system Python. For a missing graph, inspect selected sources and restart with the approved vault list. Do not widen access as a diagnostic.
* **Patch and prove:** get authorization for a code change. Reproduce once with harmless input in a disposable OS copy; add a regression that fails before the fix. Change the owning layer, update related schemas, tests, skill references and docs. Test a path containing spaces, a non-default profile and at least one negative case. Run focused tests, then `npm run verify`, package, and retry the original user action. If you use `scripts/dev-restart.ps1`, stop that copy with `-Stop` and verify its ports closed. After two unsuccessful attempts stop and document the exact blocker rather than layering speculative fixes.
* **Recovery:** close only this OS build normally. Keep `release/win-unpacked.prev` until acceptance. On failed startup inspect the release result; if automatic rollback did not restore the prior folder, preserve the failed folder separately and restore the known-good copy with user approval. Restore only recorded changed shims, shortcut, skill files and PATH entries. Use Hermes's supported management UI for approved plugin changes. Never delete a user profile, database, vault or browser folder as a repair. Reopen the prior version and recheck it.

## 8. Acceptance report

Return a short table of **verified live**, **verified on disk or by test only**, **declined**, **unavailable** and **blocked** capabilities, plus the OS commit, runtime versions, actual test and skip totals, rollback location description and the next safe action. Never publish raw diagnostics. Do not say complete while required rows lack evidence. Save a local checkpoint and repeat sections 1, 3, 6 and 7 after Hermes, profile, plugin or OS changes.

The report must also contain: the footprint actually installed (which rows of the merge contract table, with paths), the result of the baseline comparison from section 6 step 4 in one line, each optional item offered with the user's answer, and the exact undo steps for this machine.

## 9. Remove it completely

If the user switched on the Windows "Open with" entries, switch them off in Settings, Workspace, Files **before** closing the app. A small `HKCU\Software\HermesWorkstation` key that records that choice remains and can be deleted.

Workstation leaves Hermes as it found it. To uninstall: close the app. Delete the Start Menu shortcut. Delete `canvas` and `canvas.cmd` from `%USERPROFILE%\.local\bin` if they point at this clone, and remove that folder from the user PATH only if the baseline shows this install added it. Delete the five folders `workstation-canvas`, `hermes-workstation-doctor`, `hermes-workstation-shell`, `rapid-response` and `kanban` under `<HERMES_HOME>\skills\workstation\`, and that category folder only if it is then empty, since the user may keep skills of their own there. Delete the `skills\harness\` folders this install created. Ask first about any the user has edited. Disable and remove the companion plugin if present. For each pinned plugin ask the user whether to keep it, since native Desktop can use it too. Delete the clone and the baseline folder `%LOCALAPPDATA%\hermes-workstation-os-install`. The app's data folder (`%APPDATA%\hermes-workstation-os`, or the folder `HERMES_WORKSTATION_DATA_DIR` named) holds bookmarks, saved logins and browser sessions: tell the user, let them export, and delete it only on their word. A snapshot made with `hermes backup` is theirs to keep. Sessions, memory, config and native Hermes Desktop are untouched throughout.
