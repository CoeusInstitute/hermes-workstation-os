# Hermes Workstation OS: Developer & Agent Operating Contract

Read this file completely before modifying source code in this repository. For first-time installation and user-specific setup, read [`AGENT_INSTALL.md`](AGENT_INSTALL.md) first.

## What This Repo Is

Hermes Workstation OS is a source-available (MITNC-1.0) widescreen Electron command center for Hermes Agent on Windows 11. It connects to the user's local Hermes gateway (`hermes gateway attach --json`) and shares the exact same session store, tools, skills, MCP connectors, and settings as native Hermes Desktop. Native Hermes Desktop remains completely untouched as a fallback.

## Read First

After this file:

1. [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): process topology and the security boundaries.
2. [`docs/protocol-notes.md`](docs/protocol-notes.md) when the change touches the gateway: it names the topic file in `docs/protocol/` to read (facts proven against a live gateway).
3. The file in `docs/areas/` for each area the change touches (table at the end). It holds that area's rules, sizes and the reasons for them, and binds like this file.

## Hard Invariants (Binding on Every Change)

1. **Do not modify the Hermes installation.** Never write inside `%LOCALAPPDATA%\hermes` (except copying this repo's bundled skills into `<HERMES_HOME>\skills\workstation\` and, only when the user asks, `skills\harness\` and `plugins\workstation-companion`) or edit native Hermes Desktop. Every configuration or data mutation goes through Hermes's own gateway/HTTP APIs.
2. **One session store.** The renderer keeps no conversation database of its own. Only UI preferences (theme, layout widths, folded panes, bookmarks, tab loadouts) belong in `localStorage` or `userData`.
3. **Explicit gateway contract.** Every OpenRPC method and event called or handled by this app must be listed in `src/shared/used-contract.ts` (`USED_METHODS`, `MAIN_METHODS`, `USED_EVENTS`) and verified by `tests/contract.test.ts`.
4. **Never hand-edit `vendor/`.** `vendor/hermes-shared/` and `vendor/hermes-help/` are generated read-only copies synced from the local `hermes-agent` checkout via `npm run sync`.
5. **Strict design tokens.** Never put a hex, `rgb()`, `hsl()`, or `oklch()` colour literal outside `src/renderer/styles/tokens.css`, `src/renderer/styles/shell-tokens.css`, and the explicit allowlist in `scripts/design/check-design.mjs`. Read `docs/areas/design-system.md`.
6. **Clean fixtures & zero PII.** `fixtures/` hold scrubbed synthetic spike traces only. Never commit real user transcripts, vault content, memory text, emails, local usernames (`C:\Users\<name>`), or API keys.
7. **Every control must work.** Never render a placeholder button, fake toggle, or dead link.
8. **Never run as Administrator.** Windows elevation prevents Electron and the local Hermes gateway from pairing cleanly.
9. **LF line endings.** Keep text files under `src/`, `tests/`, `scripts/`, and `cli/` in LF (`\n`).
10. **Verify before committing.** Every change must pass all 5 gates (`npm run verify`) before committing. Keep this `AGENTS.md` under 20,000 characters.

## Verification & Release Commands

```bash
npm run preflight   # Read-only Windows 11 / Hermes / toolchain JSON discovery
npm run sync        # Refresh vendor/hermes-shared and vendor/hermes-help from local hermes-agent
npm run verify      # tsc --noEmit && vitest run && check-design && eslint --max-warnings 0 && electron-vite build
npm run doctor      # Read-only health, contract, /api/* route, and runtime audit
npm run release     # Build and atomically swap release/win-unpacked with rollback safety
```

### Live Testing Discipline
- Test UI changes in the development copy (`powershell -NoProfile -ExecutionPolicy Bypass -File scripts/dev-restart.ps1`), which uses the isolated `%APPDATA%\hermes-workstation-os-dev` profile and debug ports `9333` / `9229`.
- Use `CANVAS_PROFILE=dev` per command when testing `node cli/canvas.mjs` against the dev copy.
- Always stop the dev copy afterward (`scripts/dev-restart.ps1 -Stop`) and verify ports `9333` and `9229` are closed.
- Leave the packaged app the user has open alone until the release. The dev copy's debugging ports let any local process drive it, so never leave them open.
- Verify in the running window (DOM, pixels, a real turn), not by reading the code. Recipes: `docs/areas/dev-probes.md`.
- The Workstation is always as good as native Hermes Desktop or better. Before changing a surface Desktop also has, read Desktop's view in the local `hermes-agent` checkout (`apps/desktop/src/`): what it shows and does is the minimum, in this window's look.
- After work by sub-agents, write the work tree back to LF before the gates: their tools may write CRLF, and suites that read source text match line breaks.

## Architecture Rules

- The renderer keeps no session data of its own. Sessions, transcripts, cron and models come from the gateway on every load; main reads Hermes's settings from its `config.yaml` on every load. Besides UI preferences (the canvas browser's bookmarks, history, downloads and tab loadouts count as such), localStorage holds only two things that exist nowhere else: the messages Stop held, and which waiting messages this window sent (`src/renderer/chat/queue.ts`).
- A Hermes setting, key, skill, plugin or vault item is changed only by Hermes itself through its local gateway HTTP/RPC backend, never by this app writing Hermes's files.
- The renderer cannot call a method outside `USED_METHODS`. A method only main may call goes in `MAIN_METHODS`, never in `USED_METHODS`. Do not list a method before the feature that uses it exists. After a Hermes update run `npm run sync && npm test`.
- No file watcher anywhere, and no open handle on a Hermes file (`tests/boundaries.test.ts`).
- Say "canvas" for the middle column in everything a person or Hermes reads. The code folder is still `src/renderer/viewport`.

## Trust Boundaries

Each of these keeps something of the user's out of reach of a page, the agent or a mistake. Do not weaken one to make a feature work.

- The window never supplies a command line that runs unseen. Maintenance operations come from a fixed list in main (`opArgs` in `src/main/ops.ts`); a local MCP server's command is shown and confirmed in a dialog of main's own before Hermes gets it (`cap:mcp-add`); Run now takes only a job id the gateway lists; settings, key, plugin and capability writes go through allowlisted main IPC handlers to Hermes's loopback API (single-use `native-http` tickets, `src/main/hermesHttp.ts`; `/api/env/reveal` is never exposed); `/api/audio/speak-stream` uses single-use `interactive` tickets minted in main; a single-key reset runs `config unset -- <key>` through `cli.exec` in `src/main/settings.ts` (never `--force` or `--raw`). Never let the window call `cli.exec` or supply arbitrary HTTP paths.
- No secret reaches the window, the tab bridge or the agent. Saved passwords are filled by main and never returned, credentials among the settings are masked in main, an API key is shown only as set or not with its last four characters, and dictation tickets stay in main.
- Only a setting Hermes describes can be written. Every other stored value is shown read-only.
- The Settings tab is never named in the prompt tag and is out of reach of every bridge caller. The graph, Artifacts, Project, Capabilities and the plugin tabs can be opened and shown by a caller, never driven (`drivable` in `src/shared/canvasPilot.ts`); a conversation tab (`chat`) is not even opened by one. The Project tab's git and file actions (`project:*`) answer the app window only, act on a path only when git lists it as changed inside the repository, and never change anything in Hermes's own folder nor a folder that holds it; a file is recycled, never deleted; Discard all discards only the paths the window showed; a commit message is asked of a model by main alone (`llm.oneshot` in `MAIN_METHODS`): main builds the prompt from the staged diff, and the window adds only the text in the commit box. Open in its own app never runs a file (`isRunnable` in `src/shared/canvasFiles.ts`, checked in main).
- The file explorer (`fx:*`) answers the Workstation window only. It overwrites nothing and deletes nothing permanently (moves go to the Recycle Bin), and never modifies Hermes's own folder. Hermes reads and drives the view, but changes no file through it: `canvas explorer propose` lists changes, and main carries out only that list after the user's explicit click.
- A page a bridge caller has scripted (`js`, `insert`, `annotate`) is never given a saved login, and a page given one is never scripted, until it navigates: script that ran on a page can keep listening.
- The tab bridge listens on loopback only, with a random port and a bearer token. Never log the token, and keep its file (`tabs-bridge.json`) out of the repo.
- Everything Hermes does in a tab goes through the same store, the same `<webview>` and the same terminal screen the user drives, in the window that shows that tab (the canvas, or a browser window of its own), so Hermes can never see or run something no window shows. Never give the bridge a path round the screen.
- Who may do what on the canvas is decided in the window (`refusal` and, for closing a tab, `closeRefusal` in `src/shared/canvasPilot.ts`), never by the caller.
- The keyboard is the user's. Keys and typed text for a page are made inside the page: do not add `webview.focus()` or `sendInputEvent` to the bridge, and nothing Hermes opens takes the focus from a field the user is typing in.
- Only the app window reaches `term:*` and `clipboard:read`: the sender is checked, and a guest page has no preload.
- A browser window of its own (`src/main/popouts.ts`) is an app window for the browser's own channels only (`fromAppWindow` in `src/main/index.ts` lists them: logins and login prompts, page menu, favicons, page inspector, spelling, copy to clipboard, open in default browser, opening another browser window, window buttons, Annotate capture, bookmark import dialog, and "Ask in chat" whose text main bounds and places in the Workstation's message field without sending). Every other channel answers the Workstation window alone (`fromMainWindow`), a window reaches only its own pages (`guestPage(id, host)`), and what travels between windows is reduced by main (`src/shared/popout.ts`, `cleanAnnotatePins`). A tab in a browser window is still one of Hermes's tabs: that window reports its tabs to main, the Workstation window names them to Hermes and decides who may act (`askFar` in `src/renderer/viewport/bridgeHost.ts`), and the window that holds the page carries the action out (`popout:ask`: asked by the Workstation window only, page actions only, for a tab that window reported). A browser window never answers the tab bridge itself, never asks another window to act, and hands the Workstation window two things: comments made on a page (`popout:handoff`), checked whole by main, and the text of "Ask in chat" (`chat:ask`), which lands in the message field and nowhere else.
- A popup of the Workstation in a window of its own (`src/main/floats.ts`) is not an app window: no preload, no channel answers it, and the Workstation's page draws it. What a popup or dialog shows never uses `window` or `document` for measuring, listening or observing; it asks `src/renderer/ui/host.ts`. Every new popup or dialog must be able to leave for another screen (`docs/areas/popup-windows.md`).
- A maintenance check changes nothing: no flag that fixes, forces or skips a question. The gateway restart asks first.

## Behaviour That Must Hold

- Reading a session never attaches to it (no `session.resume`). The window attaches only to watch a running turn or to write.
- A session is attached by one owner at a time: the watch list, the right column or one conversation tab (`holders` in `src/renderer/chat/useChat.ts`). Its subscription is handed over, never detached, when the owner changes. What draws a conversation reads its store with `useChatStore()`, never `useChat` directly.
- A session is made at the first keystroke, never on a click alone, and an empty one is never left behind.
- Sending is optimistic. Do not refetch the transcript at `message.complete`, and never fold into one row or drop a finished turn's thoughts and actions.
- What an action does after an `await` belongs to the conversation it started in: check the session id again before touching rows, the queue, the orb or the fences.
- Stop holds the waiting messages of this window (Hermes would start the next at once), also after a change of conversation or a restart of the window; nothing held is ever sent without Resume, and none is sent twice.
- Diff lines are counted only by `addDiff` in `src/renderer/chat/toolLines.ts`.
- Never pick "the first provider" from `model.options`, never show OpenRouter prices for another platform, and keep the warning before a platform change in a session that has turns.
- A delivered file never pulls the user out of a page, a mailbox or a terminal, and a file is never read again over unsaved edits.
- The globe keeps a turn's trace until the next prompt (`beginTurn` is the only thing that clears it), and the agent never moves the camera closer.
- Dictation records in the window, never through `voice.record`. The window never opens the microphone by itself, and one player (`src/renderer/chat/speech.ts`) speaks: never two voices.
- Anything that deletes, discards or signs out takes two clicks through `useTwoClick` (`src/renderer/ui/twoClick.ts`); a double click never fires it.
- The window has no title bar: its minimise, maximise and close buttons are on screen in every layout (`corner` in `AppShell`), outside every error boundary.
- Every display, tooltip or export of sent text goes through `cleanUserPrompt` (`src/renderer/chat/transcriptLogic.ts`: it removes the workstation tag and attached-context blocks).
- Native Desktop is never made worse by this window running beside it. Hermes settles a request on the first answer from any client, so a request this window cannot serve is declined only after native Desktop had its time to answer (`declineAfterGrace` in `src/main/gateway.ts`), and at once when Desktop is not running.

## Look

Sizes and detail are in `docs/areas/surfaces.md`, `docs/areas/transcript.md` and `docs/areas/design-system.md`. What holds everywhere:

- A docked surface takes a step of the background ladder (`sunk` < `sb` < `bg` < `bg2` < `bg3` < `sf` < `sf2` < `sf3` < `sf4` < `pop`). Never invent a colour or a translucent overlay to separate two of them.
- What floats is glass: `.glass` over `.scrim` for a modal, `.glass-menu` for a menu, popover, tooltip, toast or preview. A tooltip is a control's plain `title` (an icon-only control's `aria-label`), drawn by the one layer in `src/renderer/ui/Tooltips.tsx`: never the system's, never a second mechanism. Never put `backdrop-filter`, `filter` or opacity on an ancestor of a pane.
- A popup is drawn through `src/renderer/ui/Menu.tsx`, never as an absolute child of a column and never narrower than its longest row.
- Tabs are flat and full height: no radius, no top gap, the UI font, an accent underline on the active one only.
- Things that belong together agree exactly: a line that crosses columns sits on one pixel row, and a group of controls has one type style. Check with pixels, not box sizes.
- State is told by degree: a hovered row is fainter than the open one and never touches it. The chosen or status-carrying row or card wears a soft tint and an even hairline, never a one-sided accent bar (rule 12 of `docs/areas/design-system.md`).
- Process lines are one tree per stretch of work, dense, each starting with the icon of its kind. A new kind of process row carries `.proc`.
- What waits for the user (an approval, a question) wears `.alert-ring`. No gradient text, and no 11 px text outside `.tool-line`.

## Documentation Duties

- A change that alters how an area works updates its file in `docs/areas/` in the same change; a new cross-area rule or trust boundary updates this file.
- When a gateway fact turns out wrong, fix the code to reality, then correct the fact in its `docs/protocol/` topic file (index: `docs/protocol-notes.md`) in the same change.
- A rule belongs here only if it applies across areas or guards a trust boundary. How a feature works, its sizes and what was tried first go in the area file; the story of a change goes in its commit message.
- Change a rule by rewriting its line. Do not add a second line about the same thing. Hermes loads this file into every session opened in the repo, so each line is paid for by every task.

## Release Rules

- Run the checks and the commit as one `&&` chain (`npm run verify && git add -A && git commit ...`), so a failing check stops the commit.
- `npm run release` is the last step of every task that changes `src`. It builds beside the running app, swaps the new build in only when it is complete, starts it again if it was open, proves that it started and puts the previous build back if it did not (`-Verify` proves a start when the app was closed; it never force-closes an app that asks about unsaved edits unless `-Force`). The taskbar pin starts that build, so a source change does not reach the user without it.

## Key Directories

| Path | Responsibility |
|---|---|
| `src/main/` | Electron main process: gateway WS client, ticketed loopback HTTP client, DPAPI logins, hardened webview partitions & host-scoped UA rules, dynamic Obsidian vault scanner, tab bridge, PTY terminal host, workflow recorder |
| `src/preload/` | Sandboxed `contextBridge` API (`index.ts`) and zero-global browser guest preload (`guest.ts`) |
| `src/shared/` | Shared types, OpenRPC allowlist (`used-contract.ts`), browser profiles, canvas pilot rules, settings parser, workflow schema |
| `src/renderer/` | React 19 UI: 3-column shell, 3D Knowledge Globe (Three.js), dual-profile browser + Workbench Dock, Settings + 4-stage Voice Pipeline, Capabilities & plugin tabs, OKLCH design tokens |
| `cli/canvas.mjs` | Agent-facing CLI talking to the live window over authenticated loopback `tabs-bridge.json` |
| `skills/` | Bundled, scrubbed Hermes skills (`workstation-canvas`, `hermes-workstation-doctor`, `hermes-workstation-shell`, `rapid-response`, `kanban`) |
| `harness-skills/` | Optional general Hermes skills, installed only with the user's consent |
| `plugins/workstation-companion/` | Optional backend companion plugin |
| `scripts/` | Setup/preflight (`setup.ps1`), upstream sync (`sync-upstream.mjs`, `sync-help.mjs`), doctor (`doctor.mjs`), release (`release.ps1`), dev launcher (`dev-restart.ps1`), design lint |
| `tests/` | Vitest suites covering contracts, security boundaries, browser isolation, canvas piloting, Kanban, file explorer, popups, Model Lab, voice control, Knowledge Globe, updater, and UI polish |
| `vendor/` | Read-only synced Hermes shared client (`MIT`) and settings help metadata |
| `docs/areas/` | Per-area rules, sizes and reasons; binding like this file (table below) |
| `docs/protocol/` | Gateway and platform facts by topic; index in `docs/protocol-notes.md` |

## Areas

| The change touches | Read first |
|---|---|
| The packaged build, the release script, profile folders, `main.log`, what ships in it, the icon and the taskbar pin | `docs/areas/packaged-app.md` |
| The session list, attaching and watching, the row menu, sending, the files-changed card, the conversation tabs and their ring | `docs/areas/sessions.md` |
| The Backend button and popover, Maintenance, the gateway restart, the update | `docs/areas/backend-maintenance.md` |
| The platform, model and thinking menus | `docs/areas/models.md` |
| Probing the development copy, proving a write | `docs/areas/dev-probes.md` |
| The command palette, scheduled jobs and Run now, dictation, the context breakdown, notifications, keep-awake, clipboard, dropped files, the Stream Deck bridge | `docs/areas/daily-use.md` |
| Popups and dialogs in windows of their own, on any screen | `docs/areas/popup-windows.md` |
| The file explorer windows, thumbnails, what changes files, `canvas explorer` and Hermes's proposals | `docs/areas/explorer.md` |
| The knowledge globe and its grid | `docs/areas/globe.md` |
| File tabs, viewers, delivered files and the Project tab | `docs/areas/canvas.md` |
| The tab bridge, the `canvas` command, the prompt tag, mail tabs, who may do what, saved tab loadouts | `docs/areas/tabs-bridge.md` |
| Terminal tabs | `docs/areas/terminal.md` |
| Menus, keys in menus, spelling, tooltips and what they say | `docs/areas/menus.md` |
| Colour, type, corners, motion, icons, what markdown may render | `docs/areas/design-system.md` |
| The ladder, glass, lines across columns, the sessions column, tabs, Session metrics, window focus, the stored preferences list | `docs/areas/surfaces.md` |
| The conversation column: process tree, status strip, held messages, message field, question and approval cards, sub-agent window, file chips | `docs/areas/transcript.md` |
| The browser dock and bookmarks bar, Inspect & Annotate, workflow recording, logins, popups, user agent, page permissions, the page menu, browser windows of their own | `docs/areas/browser-dock.md` |
| The Settings tab, API keys, Capabilities (skills, plugins, MCP, toolsets) | `docs/areas/settings.md` |
