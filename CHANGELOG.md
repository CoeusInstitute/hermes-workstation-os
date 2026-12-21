# Changelog — Hermes-Workstation OS

All notable releases, enhancements, feature additions, and bug fixes for **Hermes-Workstation OS** (`CoeusInstitute/hermes-workstation-os`).

For a complete side-by-side capability comparison against native `hermes-desktop` (with version-added tags), see [`docs/FEATURES.md`](docs/FEATURES.md).

---

## v1.1.5 (2026-12-21)

### Major Feature Additions
- **Standalone Multi-Tab Rapid Response Window (`Ctrl+Shift+Q`):** Added a lightning-bolt **Rapid Response** button immediately to the right of Prompt Library in the Composer, opening a draggable, resizable floating chat window that streams directly from OpenRouter without loading Hermes skills/tools or touching your main session cache or Sessions sidebar. Includes independent saved multi-tab threads (`<HERMES_HOME>/workstation/rapid-ask.json`), shared searchable Model & Thinking selectors, Copy / To chat / Regenerate / Rename / Clear / guarded Delete controls, automatic `low`-thinking fallback for mandatory-reasoning models, a dedicated **Rapid Response** settings card under **Settings -> Model -> Main**, and a new bundled **`rapid-response`** skill so Hermes session agents can reference saved Q&As on demand.
- **Connected Hermes Instances Panel (Left Sidebar):** Added an **Instances** section directly above **Sessions** that auto-discovers `This device`, **Nous Cloud** machines (via local `/api/cloud/machines` with on-demand WebSocket connection that closes cleanly to preserve scale-to-zero), and home-network LAN `bot_peers` (via `api_server` REST/SSE). Supports one-click session switching, inline **Quick Send**, cloud dashboard shortcuts, and strict local gating for SQLite stats and `[workstation-ui]` prompt tags.
- **Universal Elevated Solid Popup & Floating-Window Design Language:** Replaced translucent radial-gradient glass backgrounds on popups, menus, tooltips, modals, and floating windows with crisp, solid elevated surfaces calibrated across all 4 appearances (`Dark-Cool`, `Dark-Warm`, `Light-Cool`, `Light-Warm`). Standardized 6 px corner radii with real 1 px borders (and a thin accent-colored border on Rapid Response), upgraded selected menu items with an accent-tinted fill and left bar, fixed Model Picker right-aligned price & policy-shield columns + recessed search input, redesigned the Hermes Status popover (Services grid, visual Disk bar, scannable single-line Recent Activity summaries, `1 hit` grammar fix, Maintenance chips), and sharpened Sub-Agent window task/log/outcome card hierarchy.
- **Active Agent Robot Badge, Take Over Click-Blocker & Shadow DOM / Iframe Traversal:** Added a pulsing robot indicator on any Canvas tab actively read or driven by any agent session, a transparent click-intercepting shield with a **Take Over** handback dialog whenever an agent actively drives a browser tab (blocking further agent actions on that tab until the turn completes or the user sends a new prompt), and deep open Shadow DOM + same-origin `<iframe>` traversal across `canvas read`, `snap`, `look`, `click`, `fill`, `wait`, and `js` with secret-field protection preserved.
- **Starred OpenRouter & Nous Portal Providers:** Pinned and starred **OpenRouter** (#1, `Primary`, with inline `OPENROUTER_API_KEY` editor) and **Nous Portal** (#2, `Featured`) at the top of both `Settings -> Providers -> Accounts` and `API Keys`, with clickable account sign-up links.
- **AI "Spell Check All" & Deterministic Composer Undo/Redo:** Added a one-click **Spell check all** button in the Composer that fixes spelling while protecting URLs, code spans, file paths, slash commands, and `@mentions` (with one-click Undo toast), and replaced fragile native `<textarea>` undo with a deterministic 100-step per-session `Ctrl+Z` / `Ctrl+Shift+Z` / `Ctrl+Y` stack that preserves exact caret position across programmatic edits.
- **Hardened Hermes Update Handoff & Auto Workstation Doctor:** Upgraded the Windows Hermes update launcher to System32 `EncodedCommand` (handling spaces in paths cleanly with zero console flash and marker reclaim checks), added post-update drift detection with an automatic `/hermes-workstation-doctor` trigger, and aligned vendor types & contracts with **Hermes 1.0.8** (`5ed9f859d0`), including upstream approval safety disclosures (`runs_on`, sandbox boundaries, connector effects, policy rationale) and inline click-to-edit Goal objectives.

### Enhancements & Bug Fixes
- **10-Item Cycling Right-Aligned Clipboard History:** Raised Status-Bar Clipboard History capacity from 5 to 10 (11th unique copy replaces the oldest) and aligned Copy / Paste / Remove controls flush-right across every row regardless of content width.
- **Model Lab & Orbital System Loaders:** Removed restrictive default output token caps in Model Lab, added proportional metric bars to the wide comparison table, and replaced legacy sweep-bar spinners with context-matched **Orbital Thinking Orb** system loaders across Model Lab, Capabilities, modals, and drawers.
- **UI Polish & Ergonomics:** Added an always-accessible single-session `+` button on the Session Tab strip, added a subtle slide-up hover cue for the bottom Browser Workbench Drawer, tightened right-click context menu opacity over webviews, fixed Composer spellcheck click reliability, fixed a pure-white border fallback caused by invalid Tailwind opacity modifiers on whole-color tokens, and upgraded the built-in **Update Hermes-Workstation** agent prompt with explicit numbered steps and strict guardrails for smaller or older models.
- **Master Feature Catalog:** Added [`docs/FEATURES.md`](docs/FEATURES.md) documenting every Workstation feature, component, capability, version added, and native `hermes-desktop` comparison.

---

## v1.1.4 (2026-12-19)

- **Model Lab & OpenRouter Prompt Arena:** Widescreen 3-zone evaluation workbench (3–4 parallel models), 42 difficulty-tagged prompts across 6 families, live OpenRouter / Artificial Analysis model comparisons, Thinking Level controls, **Raise & Retry** recovery, Post-Run Benchmarks (charts, sticky comparison matrix, Word/Line Diff, AI Judge), Notes-Vault Markdown export, and **Telemetry & Policy** spend dashboard.
- **Interactive 3D Knowledge Globe 2.0:** Fresnel rim shader & equatorial ring, 12-turn archived trace scrubber, Health overlay for orphan/audit-flagged notes, Focus neighbors dimming, `R` camera reset, clickable neighbor jumps, and **Ask Hermes** composer staging.
- **Canvas Clip to Notes-Vault:** Right-click any web selection, link, page, or transcript highlight -> **Add to Notes-Vault** with URL deduplication, auto-folders, and `00 Index.md` indexing.
- **Native App-Connect Cards & Manifest-Driven Plugin Tabs:** Inline OAuth / device-code approval cards above the Composer and declarative `workstation-tab.json` Canvas plugin tab registration.
- **Prompt Library, Turn Pins, Smarter Voice Recipes & Shared Ops Pulse:** Searchable Composer Prompt Library, per-session **`Pins (N)`** jump bar, 8-step custom voice recipes, and zero-timer single-flight Ops Pulse TTL caching with voice STT latency tracking.

---

## v1.1.0 (2026-12-18)

- **Built-In "Update Hermes-Workstation" Flow:** On-demand GitHub version & commit checker across Settings -> About, Backend popover, Maintenance, and `Ctrl+K` Palette with unsent prefilled agent upgrade sessions.
- **Native Office, Archive & Media Viewers:** Native `.pptx` `SlideCanvas`, multi-sheet editable `.xlsx`/`.csv`/`.tsv` grid, editable `.docx` reader, zero-extraction `.zip` inspector, audio/video controls, and lazy-loaded CodeMirror 6.
- **5-Lane `Left Alt` Fast Voice Control & Win32 Desktop Control:** Direct reflexes, `Query` staging, `Quick` stateless answers, fast intent resolver, and `koffi` Win32 app launch/focus/multi-DPI monitor snapping.
- **Status-Bar Clipboard History & Memory Optimization:** RAM-only clipboard history with Windows privacy-marker compliance and bounded LRU `<webview>` tab sleeping.

---

## v1.0.0 (2026-12-14)

- Initial open-source release (`MITNC-1.0`) of **Hermes-Workstation OS** for Windows 11 x64: 3-column command center, isolated `Work`/`Personal` Chromium browser + DPAPI logins + Workbench Drawer + standalone popouts + Tab Loadouts, `canvas` CLI piloting + Inspect & Annotate + Flow capture, 3D Thinking Orbs + Sub-Agent windows + 2x2 Session Metrics + Floating Session Files, Three.js 3D Knowledge Globe + Obsidian discovery, unified 4-stage voice pipeline + 3D Matrix Sphere visualizer, 19-section Settings + 4 OKLCH themes, pinned plugin pack (`hermes-pack.yaml`), bundled Workstation skills, optional harness skills, and opt-in `workstation-companion` plugin.
