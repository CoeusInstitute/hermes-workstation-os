<div align="center">

<h1>
  <a href="https://hermes-workstation.app">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/images/brand/wordmark-on-dark.svg" />
      <img src="docs/images/brand/wordmark-on-light.svg" alt="Hermes-Workstation" width="440" />
    </picture>
  </a>
</h1>

**Widescreen Operating System for [Hermes Agent](https://hermes-agent.nousresearch.com/docs) on Windows 11.**

### [hermes-workstation.app](https://hermes-workstation.app) &nbsp;&middot;&nbsp; [Watch the 20 minute walkthrough](https://hermes-workstation.app/#walkthrough)

[![Version](https://img.shields.io/badge/version-1.1.7-8f6b2c?style=for-the-badge&labelColor=1c1a19)](package.json)
[![GitHub Stars](https://img.shields.io/github/stars/CoeusInstitute/hermes-workstation-os?style=for-the-badge&logo=github&color=8f6b2c&labelColor=1c1a19&label=Stars)](https://github.com/CoeusInstitute/hermes-workstation-os/stargazers)
[![Platform](https://img.shields.io/badge/platform-Windows%2011%20x64-8f6b2c?style=for-the-badge&labelColor=1c1a19&logo=windows11&logoColor=white)](#requirements-and-caveats)
[![License: MITNC-1.0](https://img.shields.io/badge/license-MITNC--1.0-8f6b2c?style=for-the-badge&labelColor=1c1a19)](LICENSE)
[![Stack](https://img.shields.io/badge/Electron%2044-React%20%C2%B7%20Three.js%20%C2%B7%20WebGPU-8f6b2c?style=for-the-badge&labelColor=1c1a19)](docs/ARCHITECTURE.md)

<p>
  <a href="https://hermes-workstation.app">Website</a> &bull;
  <a href="#easy-install">Easy Install</a> &bull;
  <a href="#walkthrough">Walkthrough</a> &bull;
  <a href="#whats-new-in-v117">What's New (v1.1.7)</a> &bull;
  <a href="docs/FEATURES.md">Full Feature Catalog &amp; Desktop Comparison</a> &bull;
  <a href="CHANGELOG.md">Changelog</a> &bull;
  <a href="#visual-tour">Visual Tour</a> &bull;
  <a href="#skills-and-plugins">Skills &amp; Plugins</a> &bull;
  <a href="#updating-hermes-workstation">Updating</a>
</p>

</div>

---

Hermes-Workstation is a widescreen alternative to the narrow chat-first window of native `hermes-desktop`, built as a full 3-column desktop command center built for daily Windows 11 Hermes operators. Every part of your session stays visible and interactive in one frameless shell: sessions and navigation on the left, a multi-tab Chromium browser, 3D knowledge globe, Model Lab OpenRouter Arena, Obsidian vault explorer, native Office and media file viewers, and PowerShell terminals in the center, and live chat, Thinking Orbs, parallel subagents, 2x2 metrics, voice visualization, and floating session files on the right, anchored by a customizable bottom status bar.

## Easy Install

*Paste this directly into your Hermes Agent session:*

> "Please review and assess the repo https://github.com/CoeusInstitute/hermes-workstation-os . Develop an understanding of what it is, what it can solve for me, and how it works. Check for potential security risks and then carefully install it locally on my workstation. Patch any issues you discover during the installation. The objective is to use this new UI as my daily driver instead of the native Hermes-Desktop app'. Do not replace or remove the Hermes-desktop app - leave it as is - as my primary fallback and reference. Ensure hermes-workstation merges perfectly with my existing harness (hermes backend , gateway, and hermes-desktop). Use caution to not corrupt or override my existing configurations, plugins, skills, or knowledge pipeline. When complete and tested, create a shortcut on my desktop."

<a id="walkthrough"></a>

[![Hermes Workstation OS widescreen UI walkthrough preview showing Thinking Orbs, parallel subagents, live 3D Matrix Sphere voice visualization, OpenRouter provider and model menus, Floating Session Files hover previews, dual-profile browser tabs and workbench drawer, Inspect and Annotate, Flow capture, standalone popout windows, collapsible panels, Obsidian 3D vault spheres, 19-section Settings, Capabilities hub, Status Bar customization, and Dark/Light Warm/Cool themes](docs/media/hermes-workstation-os-promo.webp)](docs/media/hermes-workstation-os-promo.mp4)

> **[Watch the full narrated walkthrough on hermes-workstation.app](https://hermes-workstation.app/#walkthrough)** (20 minutes, with chapters and captions).
>
> **Short version** (real screen capture with synthetic demo data, Dark-Cool default). Click the preview above or [watch / download the full 2m 28s 1920x960 30fps H.264 MP4](docs/media/hermes-workstation-os-promo.mp4).

---

## Jump to Section

| Getting Started | Capabilities & Comparison | Ecosystem & Reference |
|---|---|---|
| [Easy Install](#easy-install) | [What's New in v1.1.7](#whats-new-in-v117) &amp; [Changelog](CHANGELOG.md) | [Skills and Plugins](#skills-and-plugins) |
| [Requirements and Caveats](#requirements-and-caveats) | [Inside the 3-Column Command Center](#inside-the-3-column-command-center) | [Updating Hermes-Workstation](#updating-hermes-workstation) |
| [Guided Agent Setup & Manual Install](#guided-agent-setup-and-manual-install) | [Master Feature Catalog &amp; Native Desktop Comparison](docs/FEATURES.md) | [Runtime Notes & Optional Backend Hooks](#runtime-notes-and-optional-backend-hooks) |
| [What Hermes-Workstation Is Optimized For](#what-hermes-workstation-is-optimized-for) | [Visual Tour](#visual-tour) | [Documentation Index](#documentation-index) &amp; [License](#license) |

---

<a id="whats-new-in-v116"></a>

## What's New in v1.1.7

- **The Workstation explorer is the file picker:** attach, website upload, download, save, export and import open in it, with a **Windows dialog** button and an automatic fallback to Windows' own window.
- **Tabs that tear off:** drag a canvas or folder tab off its strip to give it its own window, with the terminal, Kanban board, Model Lab or conversation still running.
- **Fuller explorer and right-click menus:** Extract all, zip, "More from Windows", Properties, chosen icons and sizes, plus new menus on messages, Project files, scheduled jobs, memory, notes and capability cards.
- **Browser:** sites that refuse Electron are recognised by their refusal page and reloaded without the name, and a Downloads button sits in the toolbar.
- **Peer jobs:** work sent by another Hermes instance stays listed after it finishes, and LAN peers running `peerlink-control` can be answered from the window.
- **Optional Windows "Open with":** off until you switch it on in Settings; no default program is changed.
- **Full history:** See [`CHANGELOG.md`](CHANGELOG.md) for all releases (`v1.0.0` through `v1.1.7`) and [`docs/FEATURES.md`](docs/FEATURES.md) for the version-tagged feature matrix.

<details>
<summary>Previous Release: What was added in v1.1.6</summary>

- **Floating File Explorer & Workspaces (`Ctrl+Shift+E`):** Up to 6 floating explorer windows with folder tabs (including drag-over-tab switching), split panes, sidebar pins, drive cards, recursive search DSL (`*.pdf`, `type:image`, `size:>10mb`, `modified:7d`), named auto-updating Workspaces, inline editing, non-destructive image crop/resize/convert (`gifenc`), Recycle Bin undo, and human-approved `canvas explorer propose` agent proposals.
- **Pop-Out Popups & Dialogs Across Monitors:** Rapid Response, File Explorer windows, the Sub-Agent inspector, Scheduled Jobs, Maintenance, Capabilities cards, and `Modal` dialogs can now drag or pop out onto any monitor while keeping typed drafts, scroll positions, and active state intact.
- **Five-Column Kanban Workbench & `kanban` Skill:** Rebuilt multi-agent Kanban board (**Plan / Ready / In progress / Needs you / Done**) + list view with live WS auto-reconnect, one-click AI **Specify** & **Decompose**, dependency editor, Active Workers & Fleet Diagnostics, **Discuss with Hermes**, right-click menus, `canvas kanban` bridge commands, and the 5th bundled **`kanban`** agent skill.
- **Model Lab 3-Zone Redesign & Persistent Standings:** Width-responsive `@container` layout with pixel-sized live charts, 7 `harness` prompt families, account-filtered `/api/v1/models/user` price map, blind JSON AI Judge with persisted thinking level, and auto-saved JSON / CSV / `SUMMARY.md` route standings.
- **Ask in Chat Everywhere, Full Panel Voice, PDF Orb, `.ppsx` & Long-Job Fixes:** Right-click **Ask in chat** across files, folders, tabs, drives, pages, links, selections, sessions, bookmarks, Kanban, Model Lab, terminals, and status bar; Left Alt voice control across Explorer, Rapid Response, Kanban, and Model Lab; centred PDF loading orb with deferred `file:pdf-ready` zoom locking; `.ppsx` slides up to 300 MB; unframed 40 px orbital wave loaders & Rule 12 even-hairline selection marks; and `node:http` `longFetch` so `Run now` jobs over 5 minutes no longer report premature `fetch failed` timeouts.

</details>

<details>
<summary>Previous Release: What was added in v1.1.5</summary>

- **Standalone Multi-Tab Rapid Response Window (`Ctrl+Shift+Q`):** Lightning button immediately right of Prompt Library opens a floating, resizable direct-OpenRouter side chat with its own saved multi-tab history, shared Model + Thinking selectors, Copy / To chat / Regenerate / Rename / Delete controls, a **Rapid Response** Settings card (`Settings -> Model -> Main`), and a new bundled **`rapid-response`** skill so Hermes agents can reference saved Q&As on demand — with zero impact on your main session cache or Sessions sidebar.
- **Connected Hermes Instances Panel:** New **Instances** section directly above **Sessions** in the left sidebar discovering `This device`, **Nous Cloud** machines (on-demand WebSocket preserving scale-to-zero), and home-network LAN `bot_peers`, with 1-click session switching and inline **Quick Send**.
- **Universal Elevated Solid Popup & Floating-Window Design Language:** Replaced translucent radial-gradient glass across all popups, menus, modals, tooltips, and floating windows with crisp, solid elevated surfaces (unified 6 px corners, real 1 px borders, thin accent border on Rapid Response), locked Model Picker price & policy-shield columns with recessed search, redesigned Hermes Status popover (Services grid + Disk bar + human-readable activity), and sharper Sub-Agent window hierarchy.
- **Active Agent Robot Badge, Take Over Click-Blocker & Shadow DOM / Iframe Traversal:** Pulsing robot badge on agent-active tabs, click-blocking shield with **Take Over** handback whenever an agent drives a browser tab, and deep open Shadow DOM + same-origin iframe traversal across `canvas` piloting verbs.
- **Starred OpenRouter & Nous Portal Providers, AI "Spell Check All", Deterministic `Ctrl+Z` & 10-Item Clipboard:** OpenRouter (#1) and Nous Portal (#2) pinned first on Providers with sign-up links and inline key editing; one-click **Spell check all** protecting code/URLs/paths/slash commands; reliable per-session `Ctrl+Z`/`Ctrl+Shift+Z`/`Ctrl+Y` undo/redo in the Composer; 10-item cycling right-aligned Clipboard History; Orbital Thinking Orb loaders; uncapped Model Lab runs + wide-table bars; Hermes 1.0.8 approval safety disclosures & inline Goal editing; hardened Hermes update handoff with auto Workstation Doctor; and a step-by-step guardrail-hardened **Update Hermes-Workstation** agent prompt.
</details>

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

<a id="workstation-vs-native-hermes-desktop"></a>

## Workstation vs. Native `hermes-desktop`

Both apps connect to the exact same local Hermes backend and share your sessions, config, skills, and plugins. Native `hermes-desktop` excels as Nous Research's official cross-platform client (macOS, Windows, Linux, WebApp) with features like Quick Entry, Starmap, Pet overlay, Radio, Messaging/Inbox, Routines, and Marketplace Themes. **Hermes-Workstation OS** is purpose-built for Windows 11 widescreen operators and leaves native `hermes-desktop` completely untouched alongside it as a fallback.

| Domain | Native `hermes-desktop` | Hermes-Workstation OS (`v1.1.7`) |
|---|---|---|
| **Layout & Multi-Session** | Single-column chat focus + cross-platform support + Quick Entry / Starmap / Pet / Radio / Inbox | 3-column widescreen command center, RAM-cached Session Tabs + Split Chat, up to 8 multi-monitor popouts + Tab Loadouts, **Connected Instances** panel (`v1.1.5`), standalone **Rapid Response** window (`v1.1.5`), **Five-Column Kanban Workbench** (`v1.1.6`), and movable multi-monitor popups & dialogs (`v1.1.6`) |
| **Embedded Browser & Agent Piloting** | Single-page preview pane & annotation | Multi-tab `Work`/`Personal` Chromium browser, DPAPI logins, Workbench Drawer, `canvas` CLI, Inspect & Annotate, Flow `/learn`, Notes-Vault clipping (`v1.1.4`), active agent badge + **Take Over** shield + Shadow DOM/iframe traversal (`v1.1.5`) |
| **Office, Files & Terminals** | External apps / basic preview / terminal drawer | Native `.pptx`, editable `.xlsx`/`.csv`/`.docx`, CodeMirror 6, `.zip`, media players, Floating Session Files + Hover Preview, **Floating File Explorer & Workspaces** (`v1.1.6`, system file picker `v1.1.7`), `.ppsx` + PDF loading orb (`v1.1.6`), and embedded PowerShell 5.1 PTY tabs |
| **Intelligence, Lab & Knowledge** | Inline progress, token/cost indicators, Markdown views | 3D Thinking Orbs & Orbital loaders (`v1.1.5`), Sub-Agent windows, 2x2 Metrics, **Model Lab Arena** (`v1.1.4`–`v1.1.6`), **3D Knowledge Globe 2.0** (`v1.1.4`), 10-item Clipboard History (`v1.1.5`), solid elevated popup design language (`v1.1.5`) |
| **Voice & Windows Control** | Standard voice dictation / TTS settings | Unified 4-stage pipeline, 5-lane `Left Alt` Fast Voice Control, Win32 (`koffi`) desktop app & monitor snapping, and 11.6k-point 3D Matrix Sphere visualizer |
| **Settings, Skills & Updating** | Official Desktop settings & updater | 19-section Settings, starred OpenRouter & Nous providers (`v1.1.5`), 4 OKLCH themes, 5 bundled skills (including `rapid-response` and `kanban`), pinned 5-plugin pack, hardened Hermes update + auto Doctor (`v1.1.5`), and built-in Workstation UI updater |

> **Full capability catalog & version log:** See the [**Master Feature, Component & Capability List (`docs/FEATURES.md`)**](docs/FEATURES.md) for the complete item-by-item comparison against native `hermes-desktop` with exact version-added tags (`v1.0.0`–`v1.1.7`), and [`CHANGELOG.md`](CHANGELOG.md) for release notes.

---

## Visual Tour

Synthetic demo sessions and data. Main window captures are 2560x1280; the standalone popout capture is 1680x1020.

### 1. Dark-Cool Workspace, Floating Session Files & Live Hover Preview

Switch immediately between **Cool** (Graphite + Steel Cobalt) and **Warm** (Graphite + Burnished Brass) in Dark or Light mode from the bottom status bar. Hover any file inside the draggable **Floating Session Files** window for 0.4 seconds to open a live side preview (rendered CSV/XLSX tables, Markdown, code, images, PDFs, DOCX, or PPTX slide cards) without leaving your conversation.

![Hermes Workstation OS 2560x1280 Dark-Cool theme showing Steel Cobalt accents, Floating Session Files panel, live side tabular CSV Hover Preview, 2x2 Session Metrics, Thinking Orb, and 3D Knowledge Globe](docs/images/cool-mode-workspace.png)

### 2. Dark-Warm Command Center & 3D Knowledge Globe

Graphite + Burnished Brass appearance showing the multi-vault 3D Knowledge Globe, active brass/cobalt turn traces, 14-day Knowledge Pulse telemetry, Thinking Orb, 2x2 Session Metrics, Context Breakdown bar, and Floating Session Files.

![Hermes Workstation OS 2560x1280 Dark-Warm Graphite and Brass command center showing 3D Knowledge Globe, Thinking Orb, 2x2 Cache Cost Calls Speed Session Metrics, Context bar, and Floating Session Files](docs/images/hero-dark-warm.png)

### 3. Embedded Multi-Profile Browser, Workbench Drawer, Inspect & Annotate & Flow Capture

Run bright web apps, cloud consoles, M365/Teams, Google Workspace, GitHub, OpenRouter, and local dev servers directly beside your agent inside isolated **`Work`** and **`Personal`** Chromium partitions. Hover the bottom edge to reveal the multi-column **Browser Workbench Drawer**, click **Annotate** (or let your agent place live `canvas annotate` highlight pins directly onto target DOM controls), and click **Flow** in the composer to capture repeatable browser workflows into `/learn` skills.

![Hermes Workstation OS 2560x1280 Dark-Warm showing a bright blue and white CloudScale Observatory web application inside the embedded Work browser tab, live agent highlight pin on Promote Canary button, populated Bookmarks bar, opened multi-column Workbench Drawer, staged Inspect and Annotate comment in composer, Flow and Voice buttons, and 2x2 Session Metrics](docs/images/browser-bright-site-dock.png)

### 4. Standalone Multi-Monitor Popout Browser Windows

Drag any browser or file tab out of the canvas tab strip (or open a dedicated browser window from the `+` menu) to run up to 8 independent frameless windows across your monitors. Each popped-out window preserves its **`Work`** or **`Personal`** profile isolation, full Workbench Drawer, **Annotate** bridge back to your main chat, cross-window tab drag & merge, `canvas` CLI pilotability, and full inclusion in saved **Tab Loadouts**.

![Standalone frameless Hermes Workstation OS popout browser window showing two named tabs, Personal profile pill, bright white and blue Gateway Docs page, populated Bookmarks bar, and horizontal Bookmarks Workbench Drawer](docs/images/popout-browser-window.png)

### 5. 19-Section Settings Navigation & Unified 4-Stage Voice Pipeline

Every Hermes setting, provider credential, model route, keybind, gateway control, and voice engine lives in one structured 19-section workspace with live search (`Search settings & keys...`) and a `Changed only` filter. Configure local CUDA `faster-whisper` or cloud STT, Voice Chat and Speech Tags auxiliary models, Fast Voice Control reflexes, and ElevenLabs / Gemini 3.1 Flash / Edge / Piper / OpenAI TTS with real-time studio sliders.

![Hermes Workstation OS 2560x1280 Dark-Warm Settings Voice Text-to-Speech tab showing 19-section Settings sidebar, ElevenLabs Ready badge, configured credentials pill, Stability Similarity Style Speed and Speaker Boost sliders, and 2x2 Session Metrics](docs/images/settings-voice-pipeline.png)

### 6. Live 3D Matrix Sphere Visualizer & Exact Theme Palette Matching

The **Visualizer** sub-tab pairs a real-time 11.6k-point 3D Matrix Sphere (`Body`, `Vowels`, `Clarity`, `Air` frequency bands) with 8 calibrated palettes (`Match Theme`, `Warm Brass`, `Warm Ember`, `Jade & Sage`, `Steel Cobalt`, `Arctic Frost`, `Aurora`, `Graphite Ink`). Whenever voice is speaking or listening, the right-side 2x2 Session Metrics slot crossfades into the live circular Matrix Sphere and returns once speech finishes.

![Hermes Workstation OS 2560x1280 Dark-Cool Settings Voice Visualizer showing live 3D cyan Matrix Sphere point cloud, 8 theme-matched palette swatches, point density and frame limit controls, 19-section Settings navigation, and 2x2 Session Metrics](docs/images/settings-visualizer-cool.png)

### 7. Light-Cool Appearance, Capabilities Hub & Plugin Ecosystem

All four appearances (`Dark-Cool`, `Dark-Warm`, `Light-Cool`, `Light-Warm`) maintain accessible contrast ratios across every card, badge, toggle, and table. Manage Skills (including official Skills Hub browse/install/update and per-skill locks), Plugins, MCP Connectors (with main-process stdio command consent dialogs), and Toolsets from the unified **Capabilities** tab.

![Hermes Workstation OS 2560x1280 Light-Cool appearance showing Capabilities Skills hub with 14 skill cards across DevOps Research and Workstation category chips, Connectors 3, Toolsets 5, steel cobalt toggles, and 2x2 Session Metrics](docs/images/light-mode-capabilities.png)

---

<a id="skills-and-plugins"></a>

## Skills and Plugins

### Pinned Hermes Plugin Pack (`hermes-pack.yaml`)

Hermes-Workstation ships with a pinned plugin pack ([`hermes-pack.yaml`](hermes-pack.yaml)) and automated installer (`scripts/setup.ps1 -InstallPlugins`, included in `-All`) covering the 5 Hermes Agent plugins that power Workstation's built-in Canvas tabs and Browser Flow Capture:

| Plugin (Catalog Name) | Tier | What It Unlocks in Hermes-Workstation |
|---|---|---|
| **`workflow-record`** | Community (`NousResearch/hermes-labs-plugins`) | **Browser Flow Capture -> `/learn`:** turns recorded browser demonstrations from Workstation's `Flow` button into replayable Hermes skills |
| **`hermes-memory-ui`** | Community (`xraysight/hermes-memory-ui`) | **Memory Canvas Tab:** read-only viewer for `MEMORY.md`, `USER.md`, memory providers, and session search |
| **`hermes-memory-wiki`** | Official (`NousResearch/hermes-official-plugins`) | **Memory Wiki Canvas Tab:** browsable subject pages, daily logs, and persistent wiki memory derived from session history |
| **`hermes-security`** | Official (`NousResearch/hermes-official-plugins`) | **Security Scanner Canvas Tab:** local repository security scans, evidence-backed finding chains, and triage |
| **`obsidian-memory`** | Community (`kyssta-exe/hermes-obsidian-memory`) | **Obsidian Canvas Tab + 3D Single-Vault Sphere:** browse, search, edit notes with wikilinks, and explore any single vault in 3D |

These are pinned source references, not embedded copies. Review with `hermes plugins pack show hermes-pack.yaml`. The installer adds missing entries at their declared revisions and leaves them **disabled** until you run `hermes plugins enable <name>` between turns.

*Optional companions supported natively when installed:* **`honcho`** (populates the Honcho peer card and conclusions shell on the 3D Knowledge Globe), **`advanced-delegation`** (model-routed subagent delegation visible in the live subagent orb strip), and **`workstation-companion`** ([README](plugins/workstation-companion/README.md), opt-in).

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

Never installed by `-All`. General-purpose Hermes Agent skills refined while building Workstation (install only what you want via `scripts/setup.ps1 -InstallHarnessSkills`; see [`harness-skills/README.md`](harness-skills/README.md)):

| Skill | What It Adds |
|---|---|
| **`lessons-learned`** | Distilled rule filing system + 10 topic references (Windows shell, verification, file edits, debugging, delegation, Node/npm, web reading, UI layout, pipelines, automation) |
| **`cron-autopilot`** | Decision procedure for creating, verifying, auditing, and retiring Hermes scheduled jobs |
| **`hermes-self-audit`** | Read-only method for measuring whether installed memory, skills, and plugins actually add value |
| **`repo-docs-audit`** | Procedure and audit script for keeping repository documentation aligned with source code |
| **`local-binary-patch-verify`** | Baseline, A/B verification, and rollback discipline for patching compiled Windows tools |

---

## Updating Hermes-Workstation

Starting in **v1.1.0**, updating your local Workstation installation is built directly into the UI in four places:

1. **Settings -> About** (full **Hermes-Workstation UI Updates** card with version, commit SHA, status chip, **Check for updates**, and **Update Hermes-Workstation**)
2. **Backend Popover** (compact **Hermes-Workstation UI** check and update row right below Hermes backend status)
3. **Maintenance Modal** (**Workstation UI update** section alongside Doctor, Audit, Backup, and Hermes update)
4. **Command Palette (`Ctrl+K`)** (**Update Hermes-Workstation** action)

Clicking **Update Hermes-Workstation** expands the right conversation column if collapsed, opens a fresh **New Session** tab, and prefills clear upgrade instructions pointing your agent to the ["Updating an Existing Install"](AGENT_INSTALL.md#updating-an-existing-install) section of [`AGENT_INSTALL.md`](AGENT_INSTALL.md). Nothing is sent automatically, so you can change the model or customize the instructions before pressing Enter. If your New Session tab already holds an unsent draft, Workstation asks before replacing it.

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

- **Full Agent Runbook:** [`AGENT_INSTALL.md`](AGENT_INSTALL.md)
- **Ready-to-Paste Prompts:** [`docs/PROMPTS.md`](docs/PROMPTS.md)
- **Verification Checklist:** [`docs/CHECKLIST.md`](docs/CHECKLIST.md)

### Manual One-Command Setup (Windows 11 PowerShell)

Open a normal (non-admin) PowerShell window inside the cloned folder:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/setup.ps1 -All
```

Use `-All` on a compatible fresh install after reviewing [the runbook](AGENT_INSTALL.md). It checks prerequisites and revision drift, installs locked dependencies, verifies, builds, wires the `canvas` CLI and five Workstation skills, creates the **Hermes Workstation OS** shortcut, and installs the pinned plugins disabled for you to enable. It never installs the optional harness skills or companion plugin, never hand-edits your Hermes config, and never overwrites an existing skill, launcher, or shortcut.

**Already installed?** Open the packaged app, run `node scripts/doctor.mjs --json`, then follow [the reconciliation and patch loop](AGENT_INSTALL.md#7-find-what-was-missed-then-patch-the-smallest-responsible-layer).

---

## Runtime Notes and Optional Backend Hooks

Workstation supplies the UI, not a preconfigured Hermes profile. The Globe and the Obsidian plugin discover vaults independently; confirm both scopes before opening private notes.

Three features depend on backend behavior beyond some stock Hermes releases: live self-improvement review start/end events, forwarding ElevenLabs tuning sliders to the speech SDK, and session costs recorded from the exact charge OpenRouter reports. The opt-in [`workstation-companion`](plugins/workstation-companion/README.md) plugin supplies all three without touching your Hermes checkout; maintainers of a Hermes fork can use [`compat/`](compat/README.md) for the first two instead. Setup never patches Hermes and never enables the plugin automatically.

Optional Stream Deck hardware integration is off by default and activates only when `HERMES_WORKSTATION_STREAMDECK=1` or `HERMES_STREAMDECK_URL` is configured.

---

## Documentation Index

| Document | Purpose |
|---|---|
| [`AGENT_INSTALL.md`](AGENT_INSTALL.md) | Step-by-step installation, safe upgrading, personalization, plugin setup, sync, verification, and troubleshooting runbook |
| [`docs/FEATURES.md`](docs/FEATURES.md) | Master feature, component, and capability catalog with version-added history and native `hermes-desktop` comparison |
| [`CHANGELOG.md`](CHANGELOG.md) | Release-by-release upgrade notes (`v1.0.0` through `v1.1.7`) |
| [`hermes-pack.yaml`](hermes-pack.yaml) | Five pinned Hermes integration plugins (optional; core shell runs without them) |
| [`docs/PROMPTS.md`](docs/PROMPTS.md) | Copy-paste prompts for guided installation, quick install, customization, voice setup, and doctor runs |
| [`docs/CHECKLIST.md`](docs/CHECKLIST.md) | Complete human and agent verification checklist |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Process topology, OpenRPC contract, and security boundaries |
| [`docs/agent-usage.md`](docs/agent-usage.md) | `[workstation-ui]` surface prompt tag and `canvas` CLI reference |
| [`docs/areas/`](docs/areas) | Per-area engineering contracts (browser dock, canvas, tabs bridge, sessions, transcript, settings, surfaces, globe, menus, terminal, models, packaged app, backend maintenance, dev probes, daily use, and the [design system](docs/areas/design-system.md)) |
| [`docs/protocol-notes.md`](docs/protocol-notes.md) & [`docs/protocol/`](docs/protocol) | Gateway protocol facts: wire, turn events, sessions, prompts, models, config and keys, voice and cron, canvas bridge |
| [`docs/local-enhancements.md`](docs/local-enhancements.md) | Optional environment switches, local files, and tool names the app recognizes |
| [`harness-skills/README.md`](harness-skills/README.md) & [`plugins/workstation-companion/README.md`](plugins/workstation-companion/README.md) | Optional general harness skills and optional backend companion plugin |
| [`AGENTS.md`](AGENTS.md) | Developer operating contract for customizing or extending this repository |
| [`SECURITY.md`](SECURITY.md) & [`CONTRIBUTING.md`](CONTRIBUTING.md) | Vulnerability reporting, machine boundaries, and contribution guidelines |
| [`THIRD-PARTY.md`](THIRD-PARTY.md) & [`LICENSE`](LICENSE) | MITNC-1.0 license and third-party attributions (Nous Research `hermes-shared` MIT, Geist & Geist Mono SIL OFL 1.1) |

## License

[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE) (`LicenseRef-MITNC-1.0`): MIT-style permissive terms for everyone except Anthropic, PBC. Third-party attributions remain under their original licenses in [`THIRD-PARTY.md`](THIRD-PARTY.md). Hermes Workstation OS is an independent community client. It is not affiliated with or endorsed by Nous Research. "Hermes Agent" and other product names belong to their owners.
