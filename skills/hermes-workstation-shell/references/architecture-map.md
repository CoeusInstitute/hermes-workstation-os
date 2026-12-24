# Architecture Map

Check current repo contracts and source before changing a module. Repo paths below are relative to the OS checkout. For gateway method and event shapes, start at `src/shared/used-contract.ts` and `docs/protocol-notes.md`; for each area's rules, the matching `docs/areas/<area>.md`.

- **Main process (`src/main/`):**
  - `attach.ts`: `defaultHermesHome()` (`HERMES_HOME`, else `%LOCALAPPDATA%\hermes`), `hermesHome()` (the home the gateway reports, so profile switches propagate), `cleanEnv()` for the gateway it may start, and the `hermes gateway attach --json` ticket bootstrap with its loopback-only origin check.
  - `gateway.ts`: WebSocket client, `USED_METHODS` allowlist enforcement, reconnect loop, events forwarded to the window on `gw:event`, and server-to-client human prompt routing (`openRequests`).
  - `hermesHttp.ts`: loopback `native-http` ticket client (`hermes gateway tickets --serve --json`) with single-flight 401 refresh, binary upload/download, `longFetch` (`node:http` for >300 s calls), and Kanban WS dial.
  - `kanban.ts`: typed zero-trust IPC + live `/api/plugins/kanban/events` WebSocket stream for the Kanban workbench.
  - `explorer.ts`, `fxHelper.ts` (utilityProcess), `fxOps.ts`: floating file explorer IPCs, thumbnail server (`hw-file://thumb/`), search/listing helpers, and guarded file operations/undo.
  - `floats.ts`: standalone popup `BrowserWindow` lifecycle, placement, and `hw-float:*` bounds.
  - `fxMenu.ts` (Windows' own right-click menu, in its own process), `picker.ts` (the explorer as Open and Save windows).
  - `modelLabRuns.ts`: persistent Model Lab run JSON, `results.csv`, and `SUMMARY.md` standings.
  - `hermesApi.ts`: allowlisted HTTP handlers for Artifacts, Skills/Plugins/MCP, Updates, Gateway, Analytics, Profiles, Checkpoints, OAuth, and Plugin REST (`ALLOWED_PLUGINS`, `PLUGIN_ROUTES`, `plugins:status`; `memory-wiki`, `hermes-memory-ui`, `hermes-security`, `obsidian-memory`).
  - `settings.ts`: config, `.env` presence/set/delete, model catalog, MoA, delegation, curator, and voice engine IPCs.
  - `voice.ts`: speech and transcription IPCs (`voice:speak` unary clips, `voice:stream-*` PCM streaming, `voice:listen-*`, `voice:transcribe`).
  - `ops.ts`: scheduled jobs (`cron:run` for Run now, `cron:cancel` for Stop, `cron:runs` for run history) and maintenance calls behind `src/renderer/backend/` and `src/renderer/cron/`.
  - `files.ts`, `files-ipc.ts`: the editor's file channels; files inside the Hermes home are read-only there.
  - `tabBridge.ts`: authenticated loopback HTTP bridge (`tabs-bridge.json` with `url`, `token`, `pid`, `started`) for `cli/canvas.mjs`; callers name themselves with `X-Hermes-Session`.
  - `graph/`: `sources.ts` (dynamic Obsidian vault discovery via `HERMES_WORKSTATION_VAULTS` or `%APPDATA%/obsidian/obsidian.json`), `scan.ts` (async non-blocking Markdown/skill/memory scanner), `honcho.ts` (read-only Honcho peer card and conclusions), `ipc.ts` (`graph:scan`, `graph:health`).
  - `streamdeck.ts`: opt-in loopback WebSocket client (`HERMES_WORKSTATION_STREAMDECK=1` or `HERMES_STREAMDECK_URL`) on `127.0.0.1:47321`; disabled by default so there is no background reconnect traffic.
  - `workflowRecord.ts`: in-process `webContents.debugger` CDP browser action recorder.
  - `logins.ts` & `loginOffers.ts`: Windows DPAPI encrypted logins, main-only CSV import, RAM-only verified save/update offers.
  - `favicons.ts`: CSP-safe `hw-file://favicon/<key>` proxy: an in-memory LRU over a bounded disk cache in the profile folder, sandbox CSP.
  - `pageMenu.ts`: what a right-click in a page was on, recorded per guest; `page:menu-action` acts on that record only.
  - `popouts.ts`: browser windows of their own (`?popout=<slot>`): slots, places, quit and restore (`popouts.json`), `isHost`.
  - `annotateFrame.ts`: main-process `WebFrameMain` cross-origin iframe hover/pick/wheel probe for Annotate.
  - `browser.ts`, `browserPermissions.ts`: hardened guest `<webview>` sessions (`persist:hw-browser`, `persist:hw-browser-personal`, `hw-file-pages`), host-scoped UA rules (unmodified `nativeUa` on Google auth hosts), cookie flush on quit, sandboxed guest preload attach, `classifyWindowOpen` for `target="_blank"` tabs and hardened OAuth popups, guest `context-menu` to the page menu of the window the page is in (`hostPage`).
  - `index.ts`: Windows 11 guard, single-instance lock, `userData` isolation (`hermes-workstation-os` / `hermes-workstation-os-dev` / `HERMES_WORKSTATION_DATA_DIR`), `main.log`, `hw-file://` read-only media/favicon/catalog protocol, window lifecycle, `win:focus` focus/blur events to each window, `guestPage(id, host)`, and IPC sender boundaries (`fromMainWindow` for the Workstation window's channels, `fromAppWindow` for the few a browser window of its own may use).
- **Preload & Shared (`src/preload/`, `src/shared/`):**
  - `src/preload/index.ts`: sandboxed `contextBridge` API for Workstation windows (`window.gw`, `window.graph`, `window.files`, `window.voice`, `window.ops`, ...).
  - `src/preload/guest.ts`: zero-global sandboxed preload for browser guest tabs (password-form/submit observation, WebAuthn conditional-mediation suppression via `webFrame.executeJavaScript`, `Alt + Scroll` zoom forwarding).
  - `src/shared/used-contract.ts`: OpenRPC method and event allowlist verified by `tests/contract.test.ts`.
  - `src/shared/types.ts`; `settings.ts` (`EXTRA_FIELDS`, field parsing); `canvasPilot.ts` (surface prompt tag and tab permissions); `canvasFiles.ts` (`mediaUrl`, viewers); `artifacts.ts`; `workflowRecord.ts` (version 1 recording model, two-layer secret masking, recorder script); `favicon.ts` (allowlisted favicon URL validator and picker); `loginFill.ts` (HTTPS/localhost host matching, `disableConditionalPasskeyScript`); `loginCsv.ts` (RFC-4180 multi-browser CSV import parser); `pluginOutcome.ts` (the wording of every plugin notice); `browserProfiles.ts`, `sessionFiles.ts`, `annotate.ts`, `popout.ts`, `pageMenu.ts`, `explorer.ts`, `float.ts`, `kanban.ts`, `askText.ts`, `modelLabRecord.ts`.
- **Renderer (`src/renderer/`):**
  - `explorer/`: `useExplorer.ts`, `Explorer.tsx`, `Places.tsx`, `ExplorerPane.tsx`, `ExplorerPreview.tsx`, `EntryMenu.tsx`, `icons.tsx`, `FilePicker.tsx`, `CropBox.tsx`, `imageTools.ts`, `explorerBridge.ts` (`canvas explorer`).
  - `kanban/`: `useKanbanStore.ts`, `actions.ts`, `KanbanTab.tsx`, `KanbanMenus.tsx`, `TaskModal.tsx`, `KanbanDialogs.tsx`, `AgentsModal.tsx`.
  - `viewport/`: `Viewport.tsx`, `useTabs.ts`, `loadouts.ts`, `tabCompact.ts`, `mail.ts`, `bridgeHost.ts`, `pageMarks.ts`, `useWorkflowRecord.ts`, `browserHistory.ts`, `logins.ts`, `BrowserTab.tsx`, `BookmarksBar.tsx`, `BrowserDock.tsx`, `FileTab.tsx`, `TerminalTab.tsx`, `ArtifactsTab.tsx`, `ProjectTab.tsx`, `AnnotateUI.tsx`, `ModelLabTab.tsx`, `ModelLabSetup.tsx`, `ModelLabModels.tsx`, `ModelLabViews.tsx`, `ModelLabCharts.tsx`, `useModelLab.ts`.
  - `graph/`: `GraphTab.tsx`, `Globe.tsx`, `GlobeOverlay.tsx` (the Labels toggle), `KnowledgePanel.tsx` (the Sources pane), `colours.ts`, `view.ts`, `layout.ts`, `activity.ts`, `touches.ts`.
  - `plugins/`: `registry.ts`, `CapabilitiesTab.tsx`, `CapCards.tsx` (its cards, shelves, slider and detail modal), `PluginGate.tsx`, `MemoryTab.tsx`, `MemoryWikiTab.tsx`, `SecurityTab.tsx`, `ObsidianTab.tsx`, `VaultGraph3D.tsx`.
  - `settings/`: `SettingsTab.tsx`, `VoiceSettings.tsx`, `DesktopModelPages.tsx`, `DesktopExtraPages.tsx`, `SettingRow.tsx`.
  - `chat/`: `useChat.ts`, `reduceTurn.ts`, `Transcript.tsx` (with the strip that says what Hermes does now), `nowLine.ts` (that strip's line), `Composer.tsx` (message field, queue strip, Listening menu), `ChatPane.tsx` (a conversation beside the right column), `queue.ts`, `busySend.ts`, `speech.ts`, `useVoice.ts`, `voiceLoop.ts`, `voicePrefs.ts`, `SessionFilesPanel.tsx`, `StandingWork.tsx`.
  - `context/`: `ContextBreakdown.tsx`, `Orb.tsx`, `matrixSphere.ts`, `VoiceVisualizer.tsx`.
  - `sessions/`: `Sidebar.tsx`, `SessionTabs.tsx`, `RowMenu.tsx`, `groupSessions.ts`.
  - `ui/`: `Menu.tsx`, `Modal.tsx`, `PageMenu.tsx`, `ContextMenu.tsx`, `DragBar.tsx`, `Stage.tsx`, `askInChat.ts`, `floatWindow.tsx`, `host.ts`, `twoClick.ts`.
  - `backend/` (`ops.ts`, `Backend.tsx`, `Maintenance.tsx`) and `cron/CronPanel.tsx`.
  - `PopoutApp.tsx`: the renderer's browser-only mode for a browser window of its own (`Viewport` with `popout`).
  - `styles/`: `tokens.css` (OKLCH graphite + brass and cool slate tokens), `shell-tokens.css` (graph and surface tuning), `base.css`.
- **Windows of their own:** `main/floats.ts` with `ui/floatWindow.tsx` and `ui/host.ts` for popups and tabs that stay in this renderer (`viewport/TabFloat.tsx`, `out` in `useTabs`); `main/popouts.ts` for browser and file tabs. Anything shown there uses `useHost`/`hostOf`, never `window` or `document`.
- **Right-click menus:** `ui/rowMenu.tsx` (`useRowMenu`, `fileItems`). **Files opened from Windows:** `main/fileTypes.ts`, `shared/fileTypes.ts`.

## Adding a New Canvas Plugin Tab

1. Allowlist its backend id and REST route patterns in `src/main/hermesApi.ts` (`ALLOWED_PLUGINS`, `PLUGIN_ROUTES`) so `plugins:status` reports it.
2. Add its descriptor in `src/renderer/plugins/registry.ts`, with the `catalogName` that installs its backend.
3. Create `src/renderer/plugins/<Name>Tab.tsx` and mount it inside `PluginGate` in `src/renderer/viewport/Viewport.tsx`.
4. Add its target slug in `src/renderer/viewport/bridgeHost.ts`, `src/shared/canvasPilot.ts`, and `cli/canvas.mjs`.
5. Add unit tests covering route validation (positive and negative controls) and tab rendering.
