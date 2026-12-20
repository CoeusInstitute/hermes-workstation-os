<div align="center">

<img src="build/icon.png" alt="Hermes-Workstation icon" width="88" height="88" />

# Hermes-Workstation

**Widescreen Operating System for [Hermes Agent](https://hermes-agent.nousresearch.com/docs) on Windows 11.**

[![Version](https://img.shields.io/badge/version-1.1.4-3b82f6?style=for-the-badge)](package.json)
[![GitHub Stars](https://img.shields.io/github/stars/CoeusInstitute/hermes-workstation-os?style=for-the-badge&logo=github&color=c89b3c&label=Stars)](https://github.com/CoeusInstitute/hermes-workstation-os/stargazers)
[![Platform](https://img.shields.io/badge/platform-Windows%2011%20x64-0f172a?style=for-the-badge&logo=windows11&logoColor=white)](#requirements-and-caveats)
[![License: MITNC-1.0](https://img.shields.io/badge/license-MITNC--1.0-dc2626?style=for-the-badge)](LICENSE)
[![Stack](https://img.shields.io/badge/Electron%2044-React%20%C2%B7%20Three.js%20%C2%B7%20WebGPU-475569?style=for-the-badge)](docs/ARCHITECTURE.md)

<p>
  <a href="#easy-install">Easy Install</a> &bull;
  <a href="#walkthrough">Walkthrough</a> &bull;
  <a href="#whats-new-in-v114">What's New (v1.1.4)</a> &bull;
  <a href="#workstation-vs-native-hermes-desktop">Workstation vs. Native Desktop</a> &bull;
  <a href="#visual-tour">Visual Tour</a> &bull;
  <a href="#skills-and-plugins">Skills &amp; Plugins</a> &bull;
  <a href="#updating-hermes-workstation">Updating</a> &bull;
  <a href="#documentation-index">Docs</a>
</p>

</div>

---

Hermes-Workstation replaces the narrow chat-first window of native `hermes-desktop` with a full 3-column desktop command center built for daily Windows 11 Hermes operators. Every part of your session stays visible and interactive in one frameless shell: sessions and navigation on the left, a multi-tab Chromium browser, 3D knowledge globe, Model Lab OpenRouter Arena, Obsidian vault explorer, native Office and media file viewers, and PowerShell terminals in the center, and live chat, Thinking Orbs, parallel subagents, 2x2 metrics, voice visualization, and floating session files on the right, anchored by a customizable bottom status bar.

## Easy Install

*Paste this directly into your Hermes Agent session:*

> "Please review and assess the repo https://github.com/CoeusInstitute/hermes-workstation-os . Develop an understanding of what it is, what it can solve for me, and how it works. Check for potential security risks and then carefully install it locally on my workstation. Patch any issues you discover during the installation. The objective is to use this new UI as my daily driver instead of the native Hermes-Desktop app'. Do not replace or remove the Hermes-desktop app - leave it as is - as my primary fallback and reference. Ensure hermes-workstation merges perfectly with my existing harness (hermes backend , gateway, and hermes-desktop). Use caution to not corrupt or override my existing configurations, plugins, skills, or knowledge pipeline. When complete and tested, create a shortcut on my desktop."

<a id="walkthrough"></a>

[![Hermes Workstation OS widescreen UI walkthrough preview showing Thinking Orbs, parallel subagents, live 3D Matrix Sphere voice visualization, OpenRouter provider and model menus, Floating Session Files hover previews, dual-profile browser tabs and workbench drawer, Inspect and Annotate, Flow capture, standalone popout windows, collapsible panels, Obsidian 3D vault spheres, 19-section Settings, Capabilities hub, Status Bar customization, and Dark/Light Warm/Cool themes](docs/media/hermes-workstation-os-promo.webp)](docs/media/hermes-workstation-os-promo.mp4)

> **Widescreen UI walkthrough** (real screen capture with synthetic demo data, Dark-Cool default). Click the preview above or [watch / download the full 2m 28s 1920x960 30fps H.264 MP4](docs/media/hermes-workstation-os-promo.mp4).

---

## Jump to Section

| Getting Started | Capabilities & Comparison | Ecosystem & Reference |
|---|---|---|
| [Easy Install](#easy-install) | [What's New in v1.1.4](#whats-new-in-v114) | [Skills and Plugins](#skills-and-plugins) |
| [Requirements and Caveats](#requirements-and-caveats) | [Inside the 3-Column Command Center](#inside-the-3-column-command-center) | [Updating Hermes-Workstation](#updating-hermes-workstation) |
| [Guided Agent Setup & Manual Install](#guided-agent-setup-and-manual-install) | [Workstation vs. Native `hermes-desktop`](#workstation-vs-native-hermes-desktop) | [Runtime Notes & Optional Backend Hooks](#runtime-notes-and-optional-backend-hooks) |
| [What Hermes-Workstation Is Optimized For](#what-hermes-workstation-is-optimized-for) | [Visual Tour](#visual-tour) | [Documentation Index](#documentation-index) &amp; [License](#license) |

---

<a id="whats-new-in-v114"></a>

## What's New in v1.1.4

- **Model Lab & OpenRouter Prompt Arena:** Widescreen 3-zone resizable evaluation workbench (defaults to 3 side-by-side model columns, expandable up to 4) with a 42-prompt curated studio across 6 difficulty-tagged families (Logic, Coding, Strategy, Qualitative, Math, Creative), live OpenRouter / Artificial Analysis model comparison (Intelligence Index bar chart, capability scores, p50 latency/throughput, pricing, compact modality icons), model-specific Thinking Level dropdowns, live reasoning traces with one-click **Raise & Retry** recovery when a thinking model exhausts its token cap, Post-Run Benchmarks (Latency, Token Composition, Cost/Throughput charts, flush sticky side-by-side comparison matrix, Word/Line Diff, and AI Judge), Notes-Vault Markdown export, and a spend-sorted **Telemetry & Policy** view with Top Spend Distribution chart. OpenRouter credentials stay strictly inside main via authenticated `POST /api/env/reveal`.
- **Interactive 3D Knowledge Globe 2.0:** Fresnel rim shader and subtle equatorial ring (zero textures, `frameloop="demand"` preserved), 12-turn archived trace history scrubber (`< / Live / >`), Health overlay highlighting orphan and audit-flagged notes, Focus neighbors dimming, instant `R` camera reset, clickable neighbor jump lists, **Ask Hermes** composer staging, and automatic discovery of clipped Notes-Vault entries.
- **Canvas Clip to Notes-Vault:** Right-click any web selection, link, or page inside Canvas browser tabs (or selections in transcripts and files) and click **Add to Notes-Vault** to save URL-deduplicated, auto-categorized Markdown notes and maintain `00 Index.md` automatically (defaults to `OneDrive\Documents\Notes-Vault` when present or `Documents\Notes-Vault`, overridable via `HERMES_WORKSTATION_NOTES_VAULT`).
- **Native App-Connect Card & Manifest-Driven Plugin Tabs:** `connection.request` OAuth and device-code authorizations render directly above the Composer with safe Canvas OAuth tabs, one-click code copy, live connector checks, and native settlement. Declarative `workstation-tab.json` manifests under `~/.hermes/plugins/` register allowlisted `GET`/`POST` Canvas tabs automatically, while uninstalled optional tabs (`memory-wiki`) stay cleanly hidden from the `+` menu and Sidebar.
- **Prompt Library, Turn Pins, Smarter Voice Recipes & Shared Ops Pulse:** Searchable pinned Composer Prompt Library (`Append` / `Replace` modes plus right-click **Save prompt to library**), per-session transcript pinning with a floating **`Pins (N)`** jump bar, shared compact-site voice matching (`"Open Model Lab"`, `"Clip this to Notes-Vault"`, and up to 8-step custom voice recipes), and a zero-timer single-flight Ops Pulse TTL cache with voice STT latency tracking.
- **Also included from v1.1.0:** Built-in "Update Hermes-Workstation" flow, rich native `.pptx`/`.xlsx`/`.docx`/`.zip`/media file viewers and inline Office editing, 5-lane `Left Alt` Fast Voice Control & Windows 11 desktop control, Status-Bar Clipboard History, lazy-loaded CodeMirror 6, and bounded LRU `<webview>` sleeping.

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

Both apps connect to the exact same local Hermes backend and share your sessions, config, skills, and plugins. Native `hermes-desktop` excels as Nous Research's official cross-platform client (macOS, Windows, Linux, WebApp) with features like Quick Entry, Kanban boards, Starmap, Pet overlay, Radio, Messaging/Inbox, Routines, and Marketplace Themes. **Hermes-Workstation** is purpose-built for Windows 11 widescreen operators who want a full multi-tab browser, native Office/media canvas, 3D knowledge navigation, deep session telemetry, and voice-driven desktop control in one workspace.

### 1. Layout, Windows & Multi-Session Workflow

| Feature / Component | Native `hermes-desktop` | Hermes-Workstation (v1.1.4) |
|---|---|---|
| **Platform Support** | **Cross-platform** (macOS, Windows, Linux, WebApp) | **Windows 11 (x64) native** (DPAPI, PowerShell 5.1 PTY, Win32 FFI window control) |
| **Primary Workspace Geometry** | Single-column chat focus with optional right sidebar / preview pane | **Resizable, collapsible 3-column command center** (Sessions left, Multi-Tab Canvas center, Conversation + Metrics + Orbs right) with persisted bounds |
| **Multi-Session Switching** | Session sidebar & switcher; single conversation view | **RAM-cached right-column Session Tabs** keeping live streams and drafts hot, plus **side-by-side Split Chat Panes** in the center canvas |
| **Standalone Multi-Monitor Popouts** | Main window + Quick Entry floating prompt | **Drag out up to 8 standalone frameless OS browser & file windows** across monitors with cross-window tab drag & merge and one-click dock-back |
| **Saved Multi-Window Tab Loadouts** | Not included | **One-click Tab Loadouts** saving and restoring full canvas + multi-window layouts, monitor geometry, maximized state, and Work/Personal profiles |
| **Session Organization & Controls** | Search, archive, branching, import | Group by **Date / Folder / Source / Flat**, sort by **Activity / Cost / Messages**, Pin, Rename, Edit, Retry, Rewind, Branch, Mid-turn Queue **Steer / Replace / Interrupt**, per-session **Turn Pins (`Pins (N)`)**, searchable **Prompt Library**, native **App-Connect OAuth cards**, and clean Markdown/JSON export |
| **Native Desktop Exclusives** | **Quick Entry, Kanban boards, Starmap, Pet overlay, Radio, Webhooks, Routines, Inbox, Marketplace Themes** | Not duplicated (native `hermes-desktop` remains installed and untouched alongside Workstation) |

### 2. Embedded Browser, Auth & Agent Web Piloting

| Feature / Component | Native `hermes-desktop` | Hermes-Workstation (v1.1.4) |
|---|---|---|
| **Embedded Daily-Driver Browser** | Side preview pane for single pages / artifacts | **Full multi-tab Chromium browser** inside the canvas with compact single-word tab labels, Bookmarks bar, `Alt + Scroll` zoom HUD, **right-click Add to Notes-Vault** clipping (URL dedupe + auto-folders + `00 Index.md`), and tab sleeping |
| **Isolated Browser Profiles** | Not included | **Dedicated `Work` and `Personal` Chromium partitions** + cookie-less local `file:` sandbox with one-click profile pill switching and dedicated Outlook / Gmail quick-launch tabs |
| **Auth & Bot-Check Engine** | Standard Electron UA | **Host-scoped UA engine:** unmodified native UA on Google Auth, surgical `Electron/x` stripping on Microsoft Teams & M365 Auth, full Cloudflare Turnstile compatibility |
| **Saved Logins & Password Isolation** | Not included | **Windows DPAPI-encrypted logins** stored main-process only, multi-browser CSV import, RAM-only save/update offers, and one-click fill that never exposes raw passwords to renderer state |
| **Browser Workbench Drawer** | Not included | **Hidden 10px auto-peek bottom drawer** expanding into horizontal multi-column grids for **Bookmarks** (+ HTML import), **Logins** (page-match rail + A to Z), **History** (URL dedupe), **Downloads**, split **Console**, and detached **DevTools** |
| **Visual Inspect & Annotate** | Preview pane annotation | **Click any element or drag any region** across top-level pages, **cross-origin iframes**, and **Shadow DOM** (including from popped-out windows) to stage numbered pins with DPR-safe cropped PNGs, CSS selectors, trimmed HTML, and computed styles |
| **Browser Flow Capture (`/learn`)** | Manual prompt or plugin CLI | **Built-in CDP `Flow` button** in the composer recording live browser demonstrations with two-layer secret masking (`{SECRET:<name>}`) and staging `/learn` into chat |
| **Agent Browser Piloting (`canvas` CLI)** | Preview pane tools | **Dedicated `canvas` CLI:** single-call `canvas snap` (main text + numbered controls), filtered `look`, `click`, `fill`, `key`, `insert`, `js`, `shot`, live on-page `canvas annotate` pins, foreground/background ownership, 60s claim locks, and login-vs-script isolation |

### 3. Native File Viewers, Inline Office Editing & Terminals

| Feature / Component | Native `hermes-desktop` | Hermes-Workstation (v1.1.4) |
|---|---|---|
| **PowerPoint Viewer (`.pptx`)** | External app / card | **Native proportional `SlideCanvas`** with collapsible slide rail, slide search, zoom (`Ctrl+wheel`), Outline mode, embedded images, tables, speaker notes, slide/deck copy, and live `slide X/Y` prompt context |
| **Spreadsheets (`.xlsx`, `.csv`, `.tsv`)** | External app / raw text | **Multi-sheet spreadsheet grid** with cell/range selection, inline & formula-bar editing, TSV Copy/Cut/Paste, Undo/Redo, `+Row`/`+Col`, filter/sort, editable CSV Source mode, and **style-preserving conflict-checked Save** |
| **Word Documents (`.docx`)** | External app / card | **Native View/Edit reader** with zoom, word count, Find, inline heading/paragraph/table editing, `+Heading`/`+Para`, Undo/Redo, and **format-preserving Save** |
| **Code, HTML, PDF, Media & Archives** | Basic preview / external open | **Lazy-loaded CodeMirror 6 editor** (BOM/CRLF preservation + disk-conflict guard), sandboxed **HTML live preview + Source toggle**, **PDF** zoom/print, **Image** zoom/rotate/copy, **Audio/Video** (`0.75x` to `2x`, loop, seek, auto-pause on hide), and zero-extraction **`.zip` directory inspector** |
| **Floating Session Files & Hover Preview** | Scroll chat history or open Artifacts | **Draggable glass `Session files` window** aggregating every uploaded and generated file across the entire compacted session with **0.4s unified side Hover File Preview** and `canvas files` CLI lookup |
| **Embedded Terminal Tabs** | Terminal tool output / drawer | **Live `xterm.js` + `node-pty` PowerShell 5.1 canvas tabs** drivable by both you and your agent (`canvas run` / `type` / `read`) |

### 4. Visual Intelligence, Metrics, Knowledge & Utilities

| Feature / Component | Native `hermes-desktop` | Hermes-Workstation (v1.1.4) |
|---|---|---|
| **Turn State & Subagent Visibility** | Inline progress & tool cards | **Procedural 3D WebGPU/Canvas2D Thinking Orbs** mapped to live turn phases + clickable **subagent mini-orbs** opening draggable inspection windows (keeps animating while unfocused) |
| **Live Session Metrics & Cost Accounting** | Compact token/cost indicators | **Right-side 2x2 Session Metrics** (`Cache %`, `Cost $` with Main / Aux / Sub-agents hover split, `Calls`, `Speed t/s`), interactive **Context Breakdown bar**, live **Model Route Rail**, and **Prompt Cache TTL countdown** |
| **Model Lab & OpenRouter Arena** | Not included | **Widescreen 3-zone Prompt Arena** (defaults to 3 side-by-side models, up to 4): 42 difficulty-tagged prompts across 6 families, **Live OpenRouter / Artificial Analysis Model Comparison** (Intelligence Index chart, capability indexes, p50 latency/throughput, pricing, compact modality icons), model-specific Thinking Level dropdowns, live reasoning traces + **Raise & Retry** recovery, **Post-Run Benchmarks** (Latency, Token, Cost/Throughput charts, flush sticky matrix, Word/Line Diff, AI Judge), and spend-sorted **Telemetry & Policy** |
| **3D Knowledge Globe 2.0 & Vaults** | Markdown file views | **Three.js 3D Knowledge Globe** auto-discovering all local Obsidian vaults + clipped Notes-Vault + Skills + `MEMORY.md`/`USER.md` gauges + Honcho, Fresnel rim shader & equatorial ring, **12-turn trace history scrubber**, **Health overlay** (orphan + audit highlights), **Focus neighbors**, `R` camera reset, clickable neighbor jumps + **Ask Hermes**, 14-day Knowledge Pulse chart, and `hidePrivate` redaction |
| **Clipboard History** | Not included | **Built-in Status-Bar Clipboard History** storing text & images with search, pinning, instant paste into chat/tabs, and full Windows privacy-marker protection |
| **System Telemetry & Customizable Rail** | Standard chrome | **Customizable 26px Bottom Status Bar** with live **CPU / RAM / GPU** telemetry, active Agents popover, right-click item toggles, and Windows sleep-blocker during active turns |
| **Rich Markdown & Diagrams** | Markdown + Mermaid | **Structured `.prose-hw` hierarchy** (accented H1 to H4 treatments), tinted GitHub callouts (`NOTE`, `TIP`, `IMPORTANT`, `WARNING`, `CAUTION`), and isolated Pele Mermaid SVG diagrams |

### 5. Voice Pipeline & Windows 11 Computer Control

| Feature / Component | Native `hermes-desktop` | Hermes-Workstation (v1.1.4) |
|---|---|---|
| **Voice Configuration & Pipeline** | Voice toggle & basic TTS/STT settings | **Unified 4-stage pipeline (`STT -> Voice Chat LLM -> Speech Tags LLM -> TTS`)** with live CUDA GPU detection, local `faster-whisper`, Gemini 3.1/2.5 Flash TTS (30 voices), and ElevenLabs studio tuning sliders |
| **Push-to-Talk & Fast Voice Control** | Standard voice dictation / chat | **5-lane `Left Alt` Fast Voice Control** working across Composer, Canvas tabs, Popouts, and opt-in Global Windows: zero-model direct reflexes, `Query` unsent staging, `Quick` stateless side-answers, fast intent resolution, and full Hermes turns |
| **Windows 11 Desktop Control** | Not included | **Direct Win32 (`koffi`) desktop control:** launch, focus, snap across multi-DPI monitors, minimize, maximize, or close any Start-menu app, open File Explorer folders and Quick Access pins, and control media/volume by voice |
| **Voice Safety & Feedback** | Basic mic status | **Compact floating Voice Control HUD**, cached Spoken Clarification loop, restricted finance/health URL & title surface guard, and opt-in local trace logging (off by default) |
| **Live Voice Audio Visualizer** | Standard waveform / indicator | **Real-time 11.6k-point 3D Matrix Sphere** (Web Audio FFT across Body / Vowels / Clarity / Air bands) with 8 theme-matched palettes that crossfades into the 2x2 Metrics slot during speech |

### 6. Settings, Themes, Memory Budgets & Updating

| Feature / Component | Native `hermes-desktop` | Hermes-Workstation (v1.1.4) |
|---|---|---|
| **Settings & Config Workspace** | Multi-page Settings | **19-section categorized Settings** with instant `Search settings & keys...`, `Changed only` diff filter, frosted-glass dropdowns, safe inline `.env` key management, and live OpenRouter pricing |
| **Themes & Visual Consistency** | Multiple skins + Marketplace themes | **4 calibrated OKLCH themes** (`Dark-Cool`, `Dark-Warm`, `Light-Cool`, `Light-Warm`) with one-click status-bar toggle, bundled variable Geist & Geist Mono fonts, and automated token lint |
| **Memory & VRAM Optimization** | Standard Electron lifecycle | **Bounded LRU `<webview>` tab sleeping** (`MAX_HOT_PAGE_TABS = 5`, mail Keep-awake pins), lazy CodeMirror chunking, on-demand Python ticket sidecar with 60s idle exit, and idle WebGL release |
| **Updating the UI** | Official Hermes Desktop updater | **Built-in "Update Hermes-Workstation" flow** in Settings -> About, Backend popover, Maintenance, and `Ctrl+K` Palette: on-demand GitHub version + commit check + prefilled unsent agent upgrade session |

### 7. Skills & Plugin Integration Matrix

| Category | Included / Supported in Hermes-Workstation | Native `hermes-desktop` |
|---|---|---|
| **Bundled Workstation Skills (`skills/`)** | **`workstation-canvas`** (full `canvas` CLI manual), **`hermes-workstation-doctor`** (automated health & parity triage), **`hermes-workstation-shell`** (architecture, CDP probes, audit scripts & lesson library) | Uses standard Hermes skills (no Workstation canvas/shell skills) |
| **Optional Harness Skills (`harness-skills/`)** | Opt-in general skills: **`lessons-learned`**, **`cron-autopilot`**, **`hermes-self-audit`**, **`repo-docs-audit`**, **`local-binary-patch-verify`** (never auto-installed) | Installed independently if user adds them |
| **Pinned Plugin Pack (`hermes-pack.yaml`)** | One-step disabled install for **`workflow-record`**, **`hermes-memory-ui`**, **`hermes-memory-wiki`**, **`hermes-security`**, **`obsidian-memory`** with native Canvas tabs | Plugins available through Hermes catalog; no dedicated Obsidian 3D vault sphere or Flow button |
| **Optional Companion Plugin** | **`workstation-companion`** (opt-in): live self-improvement review status indicator, ElevenLabs slider forwarding, and OpenRouter reported-charge accounting | Native backend support where shipped in stock Hermes |
| **Hardware & Memory Companions** | Native support for **`honcho`** (Globe shell), **`advanced-delegation`** (subagent orb strip), and opt-in **Stream Deck** loopback bridge | Supports Honcho & delegation through shared Hermes backend |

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

The fastest and safest setup path is to let **your own Hermes Agent** inspect your Windows 11 environment, install locked dependencies, install the 5 pinned plugins (disabled for you to enable), sync against your local Hermes gateway commit, run all 5 verification gates, and wire the `canvas` CLI and 3 bundled Workstation skills without touching your existing harness.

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

Use `-All` on a compatible fresh install after reviewing [the runbook](AGENT_INSTALL.md). It checks prerequisites and revision drift, installs locked dependencies, verifies, builds, wires the `canvas` CLI and three Workstation skills, creates the **Hermes Workstation OS** shortcut, and installs the pinned plugins disabled for you to enable. It never installs the optional harness skills or companion plugin, never hand-edits your Hermes config, and never overwrites an existing skill, launcher, or shortcut.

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
