# Hermes-Workstation OS — Master Feature, Component & Capability List

Comprehensive catalog of every feature, UI component, capability, and integration shipped in **Hermes-Workstation OS** (`CoeusInstitute/hermes-workstation-os`), compared side-by-side against **Native `hermes-desktop`**, with the exact open-source release version each capability was added.

- **Current Release:** `v1.1.8`, tested on the official Hermes 1.1.2
- **Release History:** See [`CHANGELOG.md`](../CHANGELOG.md) for chronological upgrade notes.
- **Quick Start & Overview:** See [`README.md`](../README.md).

> **How Workstation and Native `hermes-desktop` relate:** Both apps connect to the exact same local Hermes gateway and SQLite session ledger and share your sessions, config, skills, and plugins. Native `hermes-desktop` is Nous Research's official cross-platform client (macOS, Windows, Linux, WebApp) and includes desktop-exclusive features like Quick Entry, Starmap, Pet overlay, Radio, and Marketplace Themes. **Hermes-Workstation OS** is a purpose-built Windows 11 widescreen command center that leaves native `hermes-desktop` completely untouched alongside it as a fallback.

---

## 1. Layout, Windows, Popups & Multi-Session Workflow

| Feature / Component | Added In | Native `hermes-desktop` | Hermes-Workstation OS |
|---|---|---|---|
| **Platform Support** | `v1.0.0` | **Cross-platform** (macOS, Windows, Linux, WebApp) | **Windows 11 (x64) native** (Windows DPAPI, PowerShell 5.1 PTY, Win32 FFI desktop control) |
| **3-Column Command Center Geometry** | `v1.0.0` | Single-column chat focus with optional right sidebar / preview pane | Resizable, collapsible 3-column layout (Sessions left `Ctrl+B`, Multi-Tab Canvas center, Conversation + Metrics + Orbs right `Ctrl+Alt+B`) with persisted column widths |
| **RAM-Cached Session Tabs & Split Chat Panes** | `v1.0.0` | Session sidebar & switcher; single conversation view | RAM-cached right-column Session Tabs (hot streams, drafts, scroll position, up to 12 tabs) plus side-by-side **Split Chat Panes** in the center canvas |
| **Single-Session `+` New Session Tab** | `v1.1.5` | Sidebar new-session button | Always-visible Session Tab bar with inline `+` New Session button even when only one tab is open |
| **Standalone Multi-Monitor Popouts & Movable Dialogs** | `v1.0.0` (`v1.1.6` for all popups/dialogs) | Main window + Quick Entry floating prompt | Drag out up to **8 standalone browser & file windows** plus **any popup/dialog** (Rapid Response, File Explorer, Sub-Agent window, Scheduled Jobs, Maintenance, Capabilities cards, `Modal`s) across monitors while preserving drafts and focus |
| **Saved Multi-Window Tab Loadouts** | `v1.0.0` | Not included | One-click **Tab Loadouts** saving and restoring canvas tabs + multi-window monitor geometry, maximized state, and Work/Personal browser profiles |
| **Connected Hermes Instances Panel** | `v1.1.5` | Local gateway connection | Left-sidebar **Instances** section above Sessions auto-discovering `This device`, **Nous Cloud** machines (on-demand WebSocket preserving scale-to-zero), and home-network LAN `bot_peers` with 1-click session switching, inline **Quick Send**, and cloud dashboard launch |
| **Standalone Rapid Response Window** | `v1.1.5` | Quick Entry routes through main Hermes harness | Floating multi-tab **Rapid Response** window (lightning button right of Prompt Library or `Ctrl+Shift+Q`) streaming directly from OpenRouter with its own per-tab lightweight cache, shared Model + Thinking selectors, Copy / To chat / Regenerate / Rename / Delete, Settings defaults card, persistent local JSON store, and bundled `rapid-response` agent skill — zero impact on main Hermes sessions or cache |
| **Universal Elevated Solid Popup & Floating-Window Design Language** | `v1.1.5` | Standard glass / theme surfaces | Crisp solid elevated surfaces across all popups, menus, tooltips, modals, and floating windows (zero muddy radial gradients or background bleed), distinct header/body/well hierarchy, unified 6 px corner radius, real 1 px borders (accent border on Rapid Response), and accented selected menu rows |
| **Session Organization & Queue Controls** | `v1.0.0` | Search, archive, branching, import | Group by **Date / Folder / Source / Flat**, sort by **Activity / Cost / Messages / Manual drag**, Pin, Rename, Edit, Retry, Rewind, Branch, Mid-turn Queue **Steer / Replace / Interrupt**, and clean Markdown/JSON export |
| **Turn Pins, Prompt Library & App-Connect Cards** | `v1.1.4` | Basic prompts / CLI connect | Per-session **Turn Pins (`Pins (N)`)** jump bar, searchable **Prompt Library** (`Append` / `Replace` + right-click save), and native inline **App-Connect OAuth / device-code cards** above the Composer |
| **Deterministic Composer Undo/Redo & Spell Check All** | `v1.1.5` | Native browser textarea undo | Bounded 100-step per-session `Ctrl+Z` / `Ctrl+Shift+Z` / `Ctrl+Y` undo/redo with exact caret restore across programmatic edits, plus one-click AI **Spell check all** protecting code, URLs, paths, slash commands, and `@mentions` with instant undo toast |
| **Approval Safety Disclosures & Inline Goal Editing** | `v1.1.5` | Hermes 1.0.8 approval details & goal controls | Full Hermes 1.0.8 approval safety cards (`runs_on`, sandbox boundary host/files/network, connector effect & reversibility, policy rationale) and inline click-to-edit Goal objectives in the Standing Work strip |
| **Five-Column Kanban Workbench (`kanban`)** | `v1.1.6` | Official Kanban board view | Five-column widescreen board (**Plan / Ready / In progress / Needs you / Done**) + list view, live WS auto-reconnect, AI **Specify** & **Decompose**, Dependency editor, Active Workers & Fleet Diagnostics, **Discuss with Hermes**, `canvas kanban` view controls, and bundled `kanban` skill |
| **Floating File Explorer & Workspaces (`Ctrl+Shift+E`)** | `v1.1.6` | Not included (external OS Explorer) | Up to 6 floating explorer windows with folder tabs, split panes, thumbnails/columns/details, recursive search DSL, Workspaces, inline text/Office/image editing & crop (`gifenc`), Recycle Bin undo, and human-approved `canvas explorer propose` |
| **Ask in Chat Everywhere** | `v1.1.6` | Basic message controls | Right-click **Ask in chat** across files, folders, tabs, drives, pages, links, selections, sessions, bookmarks, Kanban, Model Lab, terminals, and status bar (never auto-sends) |
| **Tear-Off Canvas & Folder Tabs** | `v1.1.7` | Not compared | Drag a tab off its strip to give it its own window; terminals, Kanban, Model Lab, Project and conversations keep running in it |
| **Right-Click Menus on Rows & Cards** | `v1.1.7` | Not compared | Messages, Project files and changes, scheduled jobs, memory entries, notes, capability cards, attachments and main-list rows, with fuller tab, terminal and file-chip menus |
| **Peer Jobs & Peer Answers** | `v1.1.7` | Not compared | Jobs sent by another Hermes instance stay listed in a collapsed group; LAN peers running `peerlink-control` can be answered from the window, with an "Answered by" line |
| **Workstation File Picker** | `v1.1.7` | Not compared | Attach, website upload, download, save, export and import open in the explorer, with a **Windows dialog** button and automatic fallback |
| **Explorer Archives, Windows Menu & Icons** | `v1.1.7` | Not compared | Extract all, zip, "More from Windows", Properties, chosen icons and colours, text and icon sizes |
| **Optional Windows "Open with"** | `v1.1.7` | Not compared | Off by default; once switched on, lists the app under "Open with" and Default apps for the current user without changing any default |
| **Hermes Projects in the Session List** | `v1.1.8` | Included | Group sessions by Hermes project, create one from a folder, rename, archive, fold or delete it. Deleting a project keeps its sessions and files |
| **Background Work on Screen** | `v1.1.8` | Not compared | A strip above the message field lists the processes a conversation left running, with what each runs, its latest line and Stop; the session list marks them and filters by them |
| **Slash Commands & Side Answers** | `v1.1.8` | Included | `/btw` side questions and `/bg` background prompts, plus `/stop`, `/history`, `/agents`, `/model`, `/branch`, `/save` and `/resume` |
| **Failed-Turn Recovery** | `v1.1.8` | Included | The error card says what went wrong and offers Retry, Copy details and Switch model |
| **Steer or Stop One Sub-Agent** | `v1.1.8` | Included | Send a running sub-agent a note, read its transcript, or stop it while the others keep working |
| **Job Templates & Inbox** | `v1.1.8` | Included | Scheduled jobs start from a template, take their own model and a number of runs, and deliver to several places or to the Inbox above the session list |
| **Shared Read State** | `v1.1.8` | Included | A conversation read here is read in Hermes Desktop and on your other devices, and the other way round |
| **Thumbnails Drawn From Contents** | `v1.1.8` | Not compared | Word files, spreadsheets, text, code and ZIP files show what is in them; folders show up to three of their files. Documents whose name or contents look like passwords or keys are not drawn |
| **Native Desktop Exclusives** | — | **Quick Entry, Starmap, Pet overlay, Radio, Marketplace Themes** | Not duplicated; native `hermes-desktop` stays installed and untouched alongside Workstation |

---

## 2. Embedded Browser, Auth & Agent Web Piloting

| Feature / Component | Added In | Native `hermes-desktop` | Hermes-Workstation OS |
|---|---|---|---|
| **Embedded Multi-Tab Chromium Browser** | `v1.0.0` | Side preview pane for single pages / artifacts | Full multi-tab Chromium browser in the center canvas with compact tab labels, Bookmarks bar, `Alt + Scroll` zoom HUD, opaque right-click menus, and automatic LRU `<webview>` sleeping |
| **Isolated `Work` & `Personal` Browser Profiles** | `v1.0.0` | Not included | Dedicated **`Work`** and **`Personal`** Chromium partitions plus cookie-less local `file:` sandbox with one-click profile switching and dedicated Outlook / Gmail tabs |
| **Host-Scoped Auth & Bot-Check Engine** | `v1.0.0` | Standard Electron UA | Unmodified native UA on Google Auth, surgical `Electron/x` stripping on Microsoft Teams & M365 Auth, and full Cloudflare Turnstile compatibility |
| **DPAPI-Encrypted Saved Logins** | `v1.0.0` | Not included | Main-process-only Windows DPAPI encrypted logins, multi-browser CSV import, RAM-only save/update offers, and one-click fill that never exposes raw passwords to renderer state |
| **Browser Workbench Drawer** | `v1.0.0` (slide-up cue `v1.1.5`) | Not included | Hidden bottom auto-peek drawer with clear slide-up visual cue expanding into horizontal grids for **Bookmarks** (+ HTML import), **Logins**, **History**, **Downloads**, split **Console**, and detached **DevTools** |
| **Canvas Clip to Notes-Vault** | `v1.1.4` | Not included | Right-click any web selection, link, page, or transcript highlight -> **Add to Notes-Vault** with URL deduplication, auto-categorized folders, and automatic `00 Index.md` upkeep |
| **Visual Inspect & Annotate** | `v1.0.0` | Preview pane annotation | Click any element or drag any region across top-level pages, cross-origin iframes, and Shadow DOM (including popouts) to stage numbered pins with DPR-safe cropped PNGs, CSS selectors, HTML, and computed styles |
| **Browser Flow Capture (`/learn`)** | `v1.0.0` | Manual prompt or plugin CLI | Built-in CDP **`Flow`** composer button recording live browser demonstrations with two-layer secret masking (`{SECRET:<name>}`) and staging `/learn` into chat |
| **Agent Browser Piloting (`canvas` CLI)** | `v1.0.0` | Preview pane tools | Single-call `canvas snap`, filtered `look`, `click`, `fill`, `key`, `insert`, `js`, `shot`, live on-page `canvas annotate` pins, foreground/background ownership, 60 s claim locks, and login-vs-script isolation |
| **Active Agent Robot Badge, Take Over Click-Blocker & Shadow DOM / Iframe Traversal** | `v1.1.5` | Not included | Pulsing robot badge on any tab actively read or driven by any agent session, transparent click-blocking shield + **Take Over** handback dialog while an agent drives a page (refusing remaining calls until the turn ends or the user sends a new prompt), and deep open Shadow DOM + same-origin iframe traversal across `read`/`snap`/`look`/`click`/`fill`/`wait`/`js` |
| **Refusal-Page Recovery for Electron** | `v1.1.7` | Not compared | A site whose filter answers "Access Denied" to Electron is reloaded without the name and remembered until the app closes; other sites keep the same user agent |
| **Downloads Button** | `v1.1.7` | Not compared | Toolbar button that opens the Downloads folder in the explorer, from popped-out browser windows too |

---

## 3. Native File Viewers, Inline Office Editing & Terminals

| Feature / Component | Added In | Native `hermes-desktop` | Hermes-Workstation OS |
|---|---|---|---|
| **Native PowerPoint Viewer (`.pptx`)** | `v1.1.0` | External app / card | Proportional `SlideCanvas` with collapsible slide rail, slide search, zoom (`Ctrl+wheel`), Outline mode, images, tables, speaker notes, slide/deck copy, and live `slide X/Y` prompt context |
| **Native Spreadsheet Grid & Editor (`.xlsx`, `.csv`, `.tsv`)** | `v1.1.0` | External app / raw text | Multi-sheet grid with cell/range selection, inline & formula-bar editing, TSV Copy/Cut/Paste, Undo/Redo, `+Row`/`+Col`, filter/sort, CSV Source mode, and style-preserving conflict-checked Save |
| **Native Word Document Viewer & Editor (`.docx`)** | `v1.1.0` | External app / card | View/Edit reader with zoom, word count, Find, inline heading/paragraph/table editing, `+Heading`/`+Para`, Undo/Redo, and Save. Paragraph styles are kept; an edited paragraph takes one text format and loses its links |
| **Code, HTML, PDF, `.ppsx`, Media & Archive Viewers** | `v1.0.0` (`.ppsx` & PDF orb `v1.1.6`) | Basic preview / external open | Lazy-loaded **CodeMirror 6** editor (BOM/CRLF preservation + disk-conflict guard), sandboxed **HTML** live preview + Source toggle, **PDF** zoom/print, **Image** zoom/rotate/copy, **Audio/Video** (`0.75x`–`2x`, loop, seek), and zero-extraction **`.zip`** inspector |
| **Floating Session Files & Hover Preview** | `v1.0.0` | Scroll chat history or open Artifacts | Movable `Session files` floating window aggregating every uploaded and generated file across compacted history with **0.4 s side Hover File Preview** and `canvas files` CLI lookup |
| **Embedded PowerShell Terminals** | `v1.0.0` | Terminal tool output / drawer | Live `xterm.js` + `node-pty` PowerShell 5.1 canvas tabs drivable by both you and Hermes (`canvas run` / `type` / `read`) |

---

## 4. Visual Intelligence, Model Lab, Knowledge Globe & Utilities

| Feature / Component | Added In | Native `hermes-desktop` | Hermes-Workstation OS |
|---|---|---|---|
| **Thinking Orbs & Orbital System Loaders** | `v1.0.0` (Orbital loaders `v1.1.5`) | Inline progress & tool cards | Procedural 3D Canvas2D **Thinking Orbs** mapped to live turn phases, clickable subagent mini-orbs, and unified context-matched **Orbital Thinking Orb** loaders across Model Lab, Capabilities, modals, and status rows |
| **Draggable Sub-Agent Inspection Window** | `v1.0.0` (Solid hierarchy `v1.1.5`) | Inline subagent cards | Non-blocking floating sub-agent window with solid elevated chrome, multi-agent tab switcher, framed `Asked to` task card, recessed dark `Process` log well with `All`/`Tools`/`Thoughts` filters, accented `Handed back` outcome card with clickable read/written file chips, and pinned bottom metrics footer |
| **2x2 Live Session Metrics & Cost Accounting** | `v1.0.0` | Compact token/cost indicators | Right-side 2x2 Metrics (`Cache %`, `Cost $` with Main / Aux / Sub-agents hover split, `Calls`, `Speed t/s`), interactive **Context Breakdown** modal, live **Model Route Rail**, and **Prompt Cache TTL countdown** |
| **Model Lab & OpenRouter Prompt Arena** | `v1.1.4` (3-zone redesign & standings `v1.1.6`) | Not included | Width-responsive Compare / Results / Usage workbench: Models -> Judge -> Prompt setup rail, pixel-sized live output/cost-vs-quality/index charts, 7 Hermes `harness` job benchmarks, `/api/v1/models/user` price map, blind JSON AI Judge with saved thinking level, and auto-saved JSON / CSV / `SUMMARY.md` route standings |
| **3D Knowledge Globe 2.0 & Obsidian Vaults** | `v1.0.0` (Globe 2.0 `v1.1.4`) | Markdown file views | Three.js 3D Knowledge Globe auto-discovering local Obsidian vaults + clipped Notes-Vault + Skills + `MEMORY.md`/`USER.md` gauges + Honcho, Fresnel rim shader, 12-turn trace scrubber, Health overlay, Focus neighbors, `R` reset, clickable neighbor jumps + **Ask Hermes**, 14-day Knowledge Pulse chart, and `hidePrivate` redaction |
| **10-Item Right-Aligned Clipboard History** | `v1.1.0` (10-item cycle & right-aligned actions `v1.1.5`) | Not included | RAM-only Status-Bar Clipboard History cycling the newest 10 text & image copies (11th replaces oldest) with Windows privacy-marker compliance, search, active indicator, instant paste into chat/browser/terminal, and flush-right aligned action buttons |
| **Structured `.prose-hw` Markdown & Mermaid** | `v1.0.0` | Markdown + Mermaid | Distinct H1–H4 visual hierarchy, accent list markers and table headers, tinted GitHub callouts (`NOTE`, `TIP`, `IMPORTANT`, `WARNING`, `CAUTION`), and isolated Pele Mermaid SVG diagrams |
| **Customizable Status Bar & System Telemetry** | `v1.0.0` | Standard chrome | Customizable 26 px bottom rail with `Ctrl+K` Command Palette, **Hermes Status** popover (Services grid + visual Disk usage bar + human-readable Recent Activity + Ops Pulse), live CPU/RAM/GPU telemetry, Active Agents popover, right-click item customization, and active-turn sleep blocker |

---

## 5. Voice Pipeline & Windows 11 Computer Control

| Feature / Component | Added In | Native `hermes-desktop` | Hermes-Workstation OS |
|---|---|---|---|
| **Unified 4-Stage Voice Pipeline** | `v1.0.0` | Voice toggle & basic TTS/STT settings | `STT -> Voice Chat LLM -> Speech Tags LLM -> TTS` with CUDA GPU detection, local `faster-whisper`, streaming PCM playback, Gemini 3.1/2.5 Flash TTS (30 voices), and ElevenLabs studio sliders |
| **5-Lane `Left Alt` Fast Voice Control** | `v1.1.0` (Expanded recipes `v1.1.4`) | Standard voice dictation / chat | Works across Composer, Canvas tabs, Popouts, and opt-in Global Windows: zero-model direct reflexes, `Query` staging, `Quick` stateless side-answers, fast intent resolver, custom up-to-8-step recipes, and full Hermes turns |
| **Windows 11 Desktop Control (`koffi` Win32)** | `v1.1.0` | Not included | Voice-driven launch, focus, multi-DPI monitor snap, minimize/maximize/close for Start-menu apps, File Explorer folders, Quick Access pins, and media/volume controls |
| **Live 3D Matrix Sphere Audio Visualizer** | `v1.0.0` | Standard waveform / indicator | Real-time 11.6k-point 3D Matrix Sphere (4-band Web Audio FFT) with 8 theme-matched palettes crossfading into the 2x2 Metrics slot during speech |

---

## 6. Settings, Providers, Themes & Updating

| Feature / Component | Added In | Native `hermes-desktop` | Hermes-Workstation OS |
|---|---|---|---|
| **21-Section Settings Workspace** | `v1.0.0` (Messaging & Webhooks `v1.1.8`) | Multi-page Settings | Instant `Search settings & keys...`, `Changed only` diff filter, solid elevated dropdowns, safe inline `.env` key management, live OpenRouter pricing, and dedicated **Rapid Response** settings card (`v1.1.5`) |
| **Starred OpenRouter & Nous Portal Providers** | `v1.1.5` | Standard provider list | **OpenRouter** (#1, `Primary` with inline `OPENROUTER_API_KEY` editor) and **Nous Portal** (#2, `Featured`) starred and pinned first on both `Providers -> Accounts` and `Providers -> API Keys` with clickable account sign-up links |
| **Aligned Searchable Model Picker & Thinking Selector** | `v1.0.0` (Fixed columns & recessed search `v1.1.5`) | Model dropdown | Searchable catalog with favorites, live pricing, recessed search input, accent-highlighted selection, and locked vertical columns for prices, routing-policy shields, and checkmarks |
| **4 Calibrated OKLCH Themes** | `v1.0.0` | Multiple skins + Marketplace themes | `Dark-Cool`, `Dark-Warm`, `Light-Cool`, `Light-Warm` with status-bar toggle, bundled Geist & Geist Mono fonts, and automated token lint |
| **Hardened Hermes Update & Auto Workstation Doctor** | `v1.1.5` | Native Hermes Desktop updater | System32 `EncodedCommand` update handoff preserving spaces in paths, marker reclaim safety, and post-update drift detection with automatic `/hermes-workstation-doctor` trigger |
| **Messaging, Webhooks & Profiles** | `v1.1.8` | Included | Connect messaging platforms and approve pairing requests, create webhooks whose secret is shown once, and create, rename, switch or delete Hermes profiles |
| **Memory Writes That Wait for You** | `v1.1.8` | Included | With write approval on, each pending memory write is listed for you to approve or reject |
| **Conversation Import & Clean-Up** | `v1.1.8` | Included | Import Claude Code and Codex conversations, archive old ones automatically, and delete empty ones |
| **Update When Idle** | `v1.1.8` | Not compared | Lists what Hermes is still working on and waits for it, or stops it after two clicks; a failed update says why |
| **Built-In Workstation UI Updater** | `v1.1.0` (Enhanced step-by-step prompt `v1.1.5`) | Official Hermes Desktop updater | On-demand GitHub version/commit check in Settings -> About, Backend popover, Maintenance, and `Ctrl+K` Palette that prefills an unsent, guardrail-hardened step-by-step upgrade prompt safe for any model tier |

---

## 7. Bundled Skills, Optional Skills & Plugins

| Category | Item | Added In | Native `hermes-desktop` | Hermes-Workstation OS |
|---|---|---|---|---|
| **Bundled Skills (`skills/`)** | `workstation-canvas` | `v1.0.0` | Not included | Full `canvas` CLI operating manual for tabs, pages, viewers, terminals, comments, Flow recordings, and profiles |
| **Bundled Skills (`skills/`)** | `hermes-workstation-doctor` | `v1.0.0` | Not included | Automated health, upstream gateway sync, route/contract parity audit, and repair runbook |
| **Bundled Skills (`skills/`)** | `hermes-workstation-shell` | `v1.0.0` | Not included | Developer architecture map, CDP probing guides, visual audit scripts, and lesson library |
| **Bundled Skills (`skills/`)** | `rapid-response` | `v1.1.5` | Not included | Lets Hermes session agents read and reference saved Rapid Response Q&A threads on demand |
| **Bundled Skills (`skills/`)** | `kanban` | `v1.1.6` | Not included | Governs durable multi-step Kanban queues, safe `--initial-status blocked` staging, `hermes kanban` CLI usage, and live `canvas kanban` controls |
| **Pinned Plugin Pack (`hermes-pack.yaml`)** | `workflow-record`, `hermes-memory-ui`, `hermes-memory-wiki`, `hermes-security`, `obsidian-memory` | `v1.0.0` (manifest tabs `v1.1.4`) | Available via Hermes catalog without Workstation Canvas tabs / Flow / 3D vault sphere | One-step disabled install (`scripts/setup.ps1 -InstallPlugins`) + declarative `workstation-tab.json` Canvas plugin tab loading |
| **Optional Harness Skills (`harness-skills/`)** | `lessons-learned`, `cron-autopilot`, `hermes-self-audit`, `repo-docs-audit`, `local-binary-patch-verify` | `v1.0.0` | Installed independently | Opt-in general Hermes skills (`scripts/setup.ps1 -InstallHarnessSkills`; never installed automatically) |
| **Optional Companion Plugin** | `workstation-companion` | `v1.0.0` | Stock backend behavior | Opt-in live review events, ElevenLabs slider forwarding, and OpenRouter reported-charge accounting |
| **Hardware & Memory Companions** | `honcho`, `advanced-delegation`, opt-in Stream Deck bridge | `v1.0.0` | Shared Hermes backend support | Native Globe Honcho shell, live subagent orb strip, and opt-in loopback Stream Deck integration |
