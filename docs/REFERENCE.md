# Hermes Workstation OS: Technical Reference

For agents and developers. The [README](../README.md) is the short introduction for people. To install, update, repair or remove the app, follow
[`AGENT_INSTALL.md`](../AGENT_INSTALL.md). Before changing source code, read [`AGENTS.md`](../AGENTS.md). Release history is in [`CHANGELOG.md`](../CHANGELOG.md).

## Documentation Index

| Document | Purpose |
|---|---|
| [`AGENT_INSTALL.md`](../AGENT_INSTALL.md) | Step-by-step installation, safe upgrading, personalization, plugin setup, sync, verification, and troubleshooting runbook |
| [`docs/FEATURES.md`](FEATURES.md) | Master feature, component, and capability catalog with version-added history and native `hermes-desktop` comparison |
| [`CHANGELOG.md`](../CHANGELOG.md) | Release-by-release upgrade notes (`v1.0.0` through `v1.1.8`) |
| [`hermes-pack.yaml`](../hermes-pack.yaml) | Five pinned Hermes integration plugins (optional; core shell runs without them) |
| [`docs/TOUR.md`](TOUR.md) | Full size screenshots of the main surfaces, with the short promo video |
| [`docs/PROMPTS.md`](PROMPTS.md) | Copy-paste prompts for guided installation, quick install, customization, voice setup, and doctor runs |
| [`docs/CHECKLIST.md`](CHECKLIST.md) | Complete human and agent verification checklist |
| [`docs/ARCHITECTURE.md`](ARCHITECTURE.md) | Process topology, OpenRPC contract, and security boundaries |
| [`docs/agent-usage.md`](agent-usage.md) | `[workstation-ui]` surface prompt tag and `canvas` CLI reference |
| [`docs/areas/`](areas) | Per-area engineering contracts (browser dock, canvas, tabs bridge, sessions, transcript, settings, surfaces, globe, menus, terminal, models, packaged app, backend maintenance, dev probes, daily use, and the [design system](areas/design-system.md)) |
| [`docs/protocol-notes.md`](protocol-notes.md) & [`docs/protocol/`](protocol) | Gateway protocol facts: wire, turn events, sessions, prompts, models, config and keys, voice and cron, canvas bridge |
| [`docs/local-enhancements.md`](local-enhancements.md) | Optional environment switches, local files, and tool names the app recognizes |
| [`harness-skills/README.md`](../harness-skills/README.md) & [`plugins/workstation-companion/README.md`](../plugins/workstation-companion/README.md) | Optional general harness skills and optional backend companion plugin |
| [`AGENTS.md`](../AGENTS.md) | Developer operating contract for customizing or extending this repository |
| [`SECURITY.md`](../SECURITY.md) & [`CONTRIBUTING.md`](../CONTRIBUTING.md) | Vulnerability reporting, machine boundaries, and contribution guidelines |
| [`THIRD-PARTY.md`](../THIRD-PARTY.md) & [`LICENSE`](../LICENSE) | MITNC-1.0 license and third-party attributions (Nous Research `hermes-shared` MIT, Geist & Geist Mono SIL OFL 1.1) |

---

## Requirements and Caveats

| Requirement | Details |
|---|---|
| **Operating System** | **Windows 11 (x64) required.** Built around Windows DPAPI credential encryption, PowerShell 5.1 PTY terminals, Win32 FFI (`koffi`) desktop control, and Windows-native Electron packaging. Launching on macOS or Linux exits with a clear notice. |
| **Display** | **Built for widescreen monitors** (1920x1080 minimum; shines on 2560px to 3840px ultrawides and multi-monitor desks where the 2x2 Session Metrics grid sits beside the Thinking Orb). Minimum supported window size is 1100x640. |
| **AI Provider Stack** | **Optimized for OpenRouter and Nous Portal**, with full support for active Hermes providers and custom local OpenAI-compatible endpoints. Individual pricing, cache, and reasoning controls depend on the active gateway and model. |
| **Existing Hermes Install** | Requires a working local **Hermes Agent** installation (`hermes --version` on PATH). Shares the exact same local Hermes gateway and SQLite session ledger as native Hermes Desktop and **never modifies native Hermes Desktop**. |
| **Never Run as Administrator** | Always install and launch in a normal (non-elevated) Windows 11 user session. Elevated Electron windows and standard Hermes gateway processes cannot pair over Windows UIPI and gateway tickets. |
| **Toolchain** | Node.js `^22.22.2` or `^24.15.0` or `>=26.0.0`, npm, and Git for Windows (installed automatically by `scripts/setup.ps1 -InstallDeps` via `winget` when missing). |

---

## Inside the 3-Column Command Center

Workstation organizes your desk into four coordinated surfaces connected to the exact same local Hermes gateway and SQLite session ledger as native `hermes-desktop`:

| Surface | Role | Key Controls |
|---|---|---|
| **Left Column** (`Ctrl+B`) | Sessions & Navigation | Pinned and grouped session history (Date / Folder / Source / Flat), sort by Activity / Cost / Messages, instant search, Artifacts, Project git diffs, Capabilities hub, Plugin rail (Memory, Memory Wiki, Security, Obsidian), Cron Jobs, and Settings. |
| **Center Column** | Multi-Tab Workspace Canvas | Live 3D Knowledge Globe, isolated `Work` and `Personal` Chromium browser tabs, Bookmarks bar, auto-peek Workbench Drawer, native `.pptx`/`.xlsx`/`.docx`/`.zip`/PDF/HTML/image/media viewers, CodeMirror 6 editor, Obsidian 3D vault spheres, Split Chat panes, PowerShell 5.1 PTY tabs, and drag-out multi-monitor popout windows. |
| **Right Column** (`Ctrl+Alt+B`) | Conversation, Orbs & Telemetry | Procedural 3D Thinking Orbs, clickable subagent mini-orbs with draggable inspection windows, 2x2 Session Metrics (`Cache %`, `Cost $`, `Calls`, `Speed t/s`) crossfading into the live 3D Matrix Sphere during speech, Context Breakdown bar, Model Route Rail, RAM-cached session tabs, draggable Floating Session Files window with 0.4s side hover previews, and Composer with provider/model/reasoning/`Flow`/`Voice` controls. |
| **Bottom Status Bar** (26px) | Global Command Rail | `Ctrl+K` Command Palette, Backend health & Maintenance, Clipboard History, Workspace actions, Active Agents popover, Canvas Tabs & saved multi-window Loadouts, Prompt Cache TTL countdown, live CPU/RAM/GPU telemetry, right-click item customization, and 4-theme appearance switcher (`Dark-Cool`, `Dark-Warm`, `Light-Cool`, `Light-Warm`). |

---

## What Hermes-Workstation Is Optimized For

Hermes-Workstation makes deliberate architectural tradeoffs instead of trying to be a generic cross-platform chat wrapper:

- **OpenRouter & Nous Portal Power Users:** Live OpenRouter model and endpoint pricing that refreshes while the window stays open, variable-rate price ranges, prompt-cache hit percentage and TTL countdown tracking, Main / Aux / Sub-agents cost breakdown on hover, reasoning effort controls (`none` through `max`), custom local GPU endpoints (such as Unsloth Studio or vLLM), and reported-charge accounting when paired with the optional companion plugin.
- **Widescreen & Multi-Monitor Windows 11 Desks:** Built for 2560px to 3840px ultrawides and multi-monitor workstations (1920x1080 minimum; 1100x640 window floor) so all three resizable columns, the 2x2 metrics grid beside the Thinking Orb, and up to 8 standalone popped-out windows sit side by side without cramped drawers.
- **Heavy Daily Hermes Operators:** Built for running dozens of concurrent or long-horizon sessions, parallel delegated subagents, deep local Obsidian vaults, recurring cron jobs, MCP servers, and custom skill libraries.
- **Agent-Piloted Web, Office & Knowledge Workflows:** Replaces juggling external browsers, Office apps, and manual screenshots with isolated `Work` and `Personal` Chromium partitions, DPAPI-encrypted logins, single-call `canvas snap` piloting, visual Inspect & Annotate pins, Browser Flow Capture into `/learn`, native `.pptx`/`.xlsx`/`.docx` viewing and editing, and zero-config 3D Obsidian discovery.
- **Voice-First Desk Operations:** Combines a unified 4-stage voice pipeline (`STT -> Voice Chat LLM -> Speech Tags LLM -> TTS`) with 5-lane `Left Alt` Fast Voice Control across Canvas tabs, bookmarks, File Explorer folders, installed Windows Start-menu apps, and multi-monitor window placement.
- **Zero-Disruption Coexistence:** Connects to your existing local Hermes gateway (`hermes --version` on PATH) and shares the exact same SQLite database without modifying native `hermes-desktop`, keeping native Desktop intact as your fallback at all times.

---

## Workstation vs. Native `hermes-desktop`

Both apps connect to the exact same local Hermes backend and share your sessions, config, skills, and plugins. Native `hermes-desktop` excels as Nous Research's official cross-platform client (macOS, Windows, Linux, WebApp) with features like Quick Entry, Starmap, Pet overlay, Radio, and Marketplace Themes. **Hermes-Workstation OS** is purpose-built for Windows 11 widescreen operators and leaves native `hermes-desktop` completely untouched alongside it as a fallback.

| Domain | Native `hermes-desktop` | Hermes-Workstation OS (`v1.1.8`) |
|---|---|---|
| **Layout & Multi-Session** | Single-column chat focus + cross-platform support + Quick Entry / Starmap / Pet / Radio | 3-column widescreen command center, RAM-cached Session Tabs + Split Chat, up to 8 multi-monitor popouts + Tab Loadouts, **Connected Instances** panel (`v1.1.5`), standalone **Rapid Response** window (`v1.1.5`), **Five-Column Kanban Workbench** (`v1.1.6`), and movable multi-monitor popups & dialogs (`v1.1.6`) |
| **Embedded Browser & Agent Piloting** | Single-page preview pane & annotation | Multi-tab `Work`/`Personal` Chromium browser, DPAPI logins, Workbench Drawer, `canvas` CLI, Inspect & Annotate, Flow `/learn`, Notes-Vault clipping (`v1.1.4`), active agent badge + **Take Over** shield + Shadow DOM/iframe traversal (`v1.1.5`) |
| **Office, Files & Terminals** | External apps / basic preview / terminal drawer | Native `.pptx`, editable `.xlsx`/`.csv`/`.docx`, CodeMirror 6, `.zip`, media players, Floating Session Files + Hover Preview, **Floating File Explorer & Workspaces** (`v1.1.6`, system file picker `v1.1.7`), `.ppsx` + PDF loading orb (`v1.1.6`), and embedded PowerShell 5.1 PTY tabs |
| **Intelligence, Lab & Knowledge** | Inline progress, token/cost indicators, Markdown views | 3D Thinking Orbs & Orbital loaders (`v1.1.5`), Sub-Agent windows, 2x2 Metrics, **Model Lab Arena** (`v1.1.4`–`v1.1.6`), **3D Knowledge Globe 2.0** (`v1.1.4`), 10-item Clipboard History (`v1.1.5`), solid elevated popup design language (`v1.1.5`) |
| **Voice & Windows Control** | Standard voice dictation / TTS settings | Unified 4-stage pipeline, 5-lane `Left Alt` Fast Voice Control, Win32 (`koffi`) desktop app & monitor snapping, and 11.6k-point 3D Matrix Sphere visualizer |
| **Settings, Skills & Updating** | Official Desktop settings & updater | 21-section Settings, starred OpenRouter & Nous providers (`v1.1.5`), 4 OKLCH themes, 5 bundled skills (including `rapid-response` and `kanban`), pinned 5-plugin pack, hardened Hermes update + auto Doctor (`v1.1.5`), and built-in Workstation UI updater |

> **Full capability catalog & version log:** See the [**Master Feature, Component & Capability List (`docs/FEATURES.md`)**](FEATURES.md) for the complete item-by-item comparison against native `hermes-desktop` with exact version-added tags (`v1.0.0`–`v1.1.8`), and [`CHANGELOG.md`](../CHANGELOG.md) for release notes.

---

## Skills and Plugins

### Pinned Hermes Plugin Pack (`hermes-pack.yaml`)

Hermes-Workstation ships with a pinned plugin pack ([`hermes-pack.yaml`](../hermes-pack.yaml)) and automated installer (`scripts/setup.ps1 -InstallPlugins`, included in `-All`) covering the 5 Hermes Agent plugins that power Workstation's built-in Canvas tabs and Browser Flow Capture:

| Plugin (Catalog Name) | Tier | What It Unlocks in Hermes-Workstation |
|---|---|---|
| **`workflow-record`** | Community (`NousResearch/hermes-labs-plugins`) | **Browser Flow Capture -> `/learn`:** turns recorded browser demonstrations from Workstation's `Flow` button into replayable Hermes skills |
| **`hermes-memory-ui`** | Community (`xraysight/hermes-memory-ui`) | **Memory Canvas Tab:** read-only viewer for `MEMORY.md`, `USER.md`, memory providers, and session search |
| **`hermes-memory-wiki`** | Official (`NousResearch/hermes-official-plugins`) | **Memory Wiki Canvas Tab:** browsable subject pages, daily logs, and persistent wiki memory derived from session history |
| **`hermes-security`** | Official (`NousResearch/hermes-official-plugins`) | **Security Scanner Canvas Tab:** local repository security scans, evidence-backed finding chains, and triage |
| **`obsidian-memory`** | Community (`kyssta-exe/hermes-obsidian-memory`) | **Obsidian Canvas Tab + 3D Single-Vault Sphere:** browse, search, edit notes with wikilinks, and explore any single vault in 3D |

These are pinned source references, not embedded copies. Review with `hermes plugins pack show hermes-pack.yaml`. The installer adds missing entries at their declared revisions and leaves them **disabled** until you run `hermes plugins enable <name>` between turns.

*Optional companions supported natively when installed:* **`honcho`** (populates the Honcho peer card and conclusions shell on the 3D Knowledge Globe), **`advanced-delegation`** (model-routed subagent delegation visible in the live subagent orb strip), and **`workstation-companion`** ([README](../plugins/workstation-companion/README.md), opt-in).

### Bundled Workstation Skills (`skills/`)

Installed into `<HERMES_HOME>\skills\workstation\` by setup (never overwriting existing skills):

| Skill | Purpose |
|---|---|
| **`workstation-canvas`** | Complete agent operating manual for `canvas` CLI tabs, pages, native Office/media file viewers, PowerShell terminals, Inspect & Annotate comments, Flow recordings, and browser profiles |
| **`hermes-workstation-doctor`** | Automated triage, upstream gateway sync check, contract and `/api/*` route parity audit, plugin verification, and repair runbook |
| **`hermes-workstation-shell`** | Full development and patching manual: architecture map, CDP probing guide, DOM/contrast/clip/tooltip audit scripts, plugin lifecycle contract, and topic-split lesson library |
| **`rapid-response`** | Lets Hermes session agents read and reference saved standalone Rapid Response Q&A threads on demand (`v1.1.5`) |
| **`kanban`** | Governs durable multi-step Kanban queues, safe `--initial-status blocked` staging, `hermes kanban` CLI usage, and live `canvas kanban` controls (`v1.1.6`) |

### Optional General Harness Skills (`harness-skills/`)

Never installed by `-All`. General-purpose Hermes Agent skills refined while building Workstation (install only what you want via `scripts/setup.ps1 -InstallHarnessSkills`; see [`harness-skills/README.md`](../harness-skills/README.md)):

| Skill | What It Adds |
|---|---|
| **`lessons-learned`** | Distilled rule filing system + 10 topic references (Windows shell, verification, file edits, debugging, delegation, Node/npm, web reading, UI layout, pipelines, automation) |
| **`cron-autopilot`** | Decision procedure for creating, verifying, auditing, and retiring Hermes scheduled jobs |
| **`hermes-self-audit`** | Read-only method for measuring whether installed memory, skills, and plugins actually add value |
| **`repo-docs-audit`** | Procedure and audit script for keeping repository documentation aligned with source code |
| **`local-binary-patch-verify`** | Baseline, A/B verification, and rollback discipline for patching compiled Windows tools |

---

## Guided Agent Setup and Manual Install

### Guided Agent Installation (Recommended)

The fastest and safest setup path is to let **your own Hermes Agent** inspect your Windows 11 environment, install locked dependencies, install the 5 pinned plugins (disabled for you to enable), sync against your local Hermes gateway commit, run all 5 verification gates, and wire the `canvas` CLI and 5 bundled Workstation skills without touching your existing harness.

**1. Clone the repository** to a local non-OneDrive folder (for example `C:\Projects\hermes-workstation-os`):

```powershell
git clone https://github.com/CoeusInstitute/hermes-workstation-os.git C:\Projects\hermes-workstation-os
```

**2. Paste this prompt into your Hermes:**

```text
Read C:\Projects\hermes-workstation-os\AGENT_INSTALL.md from top to bottom and follow every section to install, personalize, verify, package, and wire Hermes Workstation OS for my setup (including the pinned Hermes plugins in hermes-pack.yaml, installed disabled for me to enable, and the bundled skills). Start with the merge contract and record the section 0 baseline of my Hermes before changing anything. Use what you already know about my environment, accounts, monitors, AI providers, and Obsidian vaults to propose sensible customizations before building, then reconcile all tracked components against my actual profile and launcher using sections 6 and 7 and prove the baseline is unchanged apart from what I approved. Offer the optional harness skills and companion plugin (sections 5a and 5b) but install none without my yes. Preserve my local changes and consent choices. Report missing, untested and blocked features separately.
```

- **Full Agent Runbook:** [`AGENT_INSTALL.md`](../AGENT_INSTALL.md)
- **Ready-to-Paste Prompts:** [`docs/PROMPTS.md`](PROMPTS.md)
- **Verification Checklist:** [`docs/CHECKLIST.md`](CHECKLIST.md)

### Manual One-Command Setup (Windows 11 PowerShell)

Open a normal (non-admin) PowerShell window inside the cloned folder:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -All
```

Use `-All` on a compatible fresh install after reviewing [the runbook](../AGENT_INSTALL.md). It checks prerequisites and stops if your Hermes is newer than the shipped client, installs locked dependencies, verifies, builds, wires the `canvas` CLI and five Workstation skills, creates the **Hermes Workstation OS** shortcut, and installs the pinned plugins disabled for you to enable. It never installs the optional harness skills or companion plugin, never hand-edits your Hermes config, and never overwrites an existing skill, launcher, or shortcut.

**Already installed?** Open the packaged app, run `node scripts/doctor.mjs --json`, then follow [the reconciliation and patch loop](../AGENT_INSTALL.md#7-find-what-was-missed-then-patch-the-smallest-responsible-layer).

---

## Updating Hermes-Workstation

Starting in **v1.1.0**, updating your local Workstation installation is built directly into the UI in four places:

1. **Settings -> About** (full **Hermes-Workstation UI Updates** card with version, commit SHA, status chip, **Check for updates**, and **Update Hermes-Workstation**)
2. **Backend Popover** (compact **Hermes-Workstation UI** check and update row right below Hermes backend status)
3. **Maintenance Modal** (**Workstation UI update** section alongside Doctor, Audit, Backup, and Hermes update)
4. **Command Palette (`Ctrl+K`)** (**Update Hermes-Workstation** action)

Clicking **Update Hermes-Workstation** expands the right conversation column if collapsed, opens a fresh **New Session** tab, and prefills clear upgrade instructions pointing your agent to the ["Updating an Existing Install"](../AGENT_INSTALL.md#updating-an-existing-install) section of [`AGENT_INSTALL.md`](../AGENT_INSTALL.md). Nothing is sent automatically, so you can change the model or customize the instructions before pressing Enter. If your New Session tab already holds an unsent draft, Workstation asks before replacing it.

---

## Runtime Notes and Optional Backend Hooks

Workstation supplies the UI, not a preconfigured Hermes profile. The Globe and the Obsidian plugin discover vaults independently; confirm both scopes before opening private notes.

Three features depend on backend behavior beyond some stock Hermes releases: live self-improvement review start/end events, forwarding ElevenLabs tuning sliders to the speech SDK, and session costs recorded from the exact charge OpenRouter reports. The opt-in [`workstation-companion`](../plugins/workstation-companion/README.md) plugin supplies all three without touching your Hermes checkout; maintainers of a Hermes fork can use [`compat/`](../compat/README.md) for the first two instead. Setup never patches Hermes and never enables the plugin automatically.

Optional Stream Deck hardware integration is off by default and activates only when `HERMES_WORKSTATION_STREAMDECK=1` or `HERMES_STREAMDECK_URL` is configured.
