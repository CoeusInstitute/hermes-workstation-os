# Changelog — Hermes-Workstation OS

All notable releases, enhancements, feature additions, and bug fixes for **Hermes-Workstation OS** (`CoeusInstitute/hermes-workstation-os`).

For a complete side-by-side capability comparison against native `hermes-desktop` (with version-added tags), see [`docs/FEATURES.md`](docs/FEATURES.md).

---

## v1.1.8 (2027-01-01)

Made for the official **Hermes 1.1.2** and tested on it. It also works with newer Hermes builds: what an older Hermes lacks falls back or stays hidden.

### Major Feature Additions
- **What Hermes Desktop had and this window lacked (`src/renderer/settings/`):** Messaging with pairing, Webhooks, creating and switching Hermes profiles, memory writes that wait for your approval, keys of your own, a choice of notifications, and importing Claude Code and Codex conversations.
- **Hermes projects (`src/renderer/sessions/useProjects.ts`):** Group the session list by project, and create, rename, archive or delete one there. Deleting a project keeps its sessions and files.
- **Background work on screen:** A strip above the message field lists the processes a conversation left running, with their latest line and Stop. The session list marks them too.
- **Scheduled jobs and the Inbox (`src/renderer/cron/`):** Start from a template, give a job its own model or a number of runs, and deliver to several places or to the Inbox above the session list.
- **Explorer thumbnails from the contents:** Word files, spreadsheets, text, code and ZIP files show what is in them, and folders show up to three of their files. Documents whose name or contents look like passwords or keys are not drawn.
- **Updating Hermes:** The window lists what Hermes is still working on and waits for a quiet moment, or stops the work after two clicks. An update that fails says why.

### Enhancements & Bug Fixes
- **In the conversation:** `/btw` for a side question, `/bg` for a background prompt, and `/stop`, `/history`, `/agents`, `/model`, `/branch`, `/save` and `/resume`. A failed turn offers Retry, Copy details and Switch model.
- **Sub-agents** can be given a note while they work, or stopped one at a time.
- **Two approvals at once** wait for each other instead of one replacing the other, and schedule cards can be allowed.
- **Read on one device, read on all:** unread marks are shared with Hermes Desktop and your other devices.
- **Single MCP tools** can be switched on and off, and plugin updates show their progress one by one.
- **Messages after reopening:** steered, stopped and background messages read as what they were, and steps no longer appear twice.
- **Spreadsheet saves** keep edits made while the save runs.
- **A web page with unsaved text** asks before you leave it.
- **Settings on a new Hermes** show its defaults instead of an error while no settings file exists yet.
- **Setup and the doctor** no longer ask for a sync, and `npm run sync` refuses one, when your Hermes is an official release older than the client shipped here. Syncing then would have taken the client back. Settings, About says that different versions are normal there.

### Security
- **Every known vulnerability in the packages is patched,** with `tar`, `minimatch`, `semver` and `js-yaml` raised and Electron 44.13.4.
- A website can no longer reach a service on your computer through its page icon, and a program beside an opened file cannot pass for `hermes`.

---

<details>
<summary>Detailed Revision Log (Revisions 129–136)</summary>

---

## Revision 136 (2026-12-31): level with Hermes Desktop, and proven on the official Hermes 1.1.2

- **In the conversation:** side questions with `/btw` and background prompts with `/bg`; `/stop`, `/history`, `/agents`, `/model`, `/branch`, `/save` and `/resume` work here too. A failed turn offers Retry, Copy details and Switch model. A running sub-agent takes a note from you, and its window shows its transcript. Two requests for approval wait for each other instead of one replacing the other.
- **In Settings:** Messaging with pairing, Webhooks, profiles, memory writes that wait for your approval, keys of your own, which notifications you get, automatic archiving, deleting empty conversations, importing Claude Code and Codex conversations, and a copy of a backup to a place you choose.
- **In the session list:** group by Hermes project, and create, rename, archive or delete a project from there. Deleting one keeps its sessions and files. Older sessions load on request.
- **Scheduled jobs:** start from a template, give a job its own model, stop it after a number of runs, and deliver to several places or to the Inbox, which shows its unread count above the session list.
- **Capabilities:** switch single MCP tools on and off, apply an MCP change to the open conversation with one button, and update skills from the hub.
- **Repaired:** buttons Hermes 1.1.2 refused (approving memory writes, running the curator, pruning checkpoints, removing a signed-in account); a finished background process no longer looks like a message from you; errors read as sentences; a failed turn no longer says it was stopped when you come back to it; a website with unsaved text asks before you leave it.
- **Safer:** every known vulnerability in the packages is patched (10 to 0), with Electron 44.13.4. A website can no longer make the app call a service on your computer through its icon.

---

## Revision 135 (2026-12-30): the session list shows background jobs

- **A job without a turn has its own mark:** where the orb or the age stands, a prompt sign inside a square of dashes that march slowly round it (still, like every animation here, while the window is not focused). It shows only while nothing else is at work in that conversation, also for one that is not open, and its hover says what runs.
- **The row says it:** "1 background job" leads its second line, and the Status filter Running includes it.
- **The dot pulses blue** whenever a model or a background process is at work in the conversation.
- **Only while needed:** read when a conversation changes, and every 5 seconds only while one runs. It is there again after the app restarts.

---

## Revision 134 (2026-12-30): background processes are on screen

- **What runs after a reply ends:** a strip above the message field lists the conversation's background processes, with what each runs, how long, the latest line it printed and Stop (two clicks). A finished one says Done, Stopped or Failed with its exit code, can be dismissed, and leaves by itself (30 seconds; a failure 5 minutes).
- **The header no longer says Ready while a job runs:** it says Running, what runs, and for how long.
- **Only while needed:** the list is read when a conversation opens, after a terminal tool, a turn's end and a reconnect, and every 5 seconds only while something runs. It is there again after the app restarts.

---

## Revision 133 (2026-12-29): what the Hermes update offers, put to use

- **Read on one device, read on all:** the session list uses Hermes's own read state, so a conversation read here is read on the phone and in Desktop, and the other way round. Mark as read and unread work everywhere too. Marking never attaches to the conversation.
- **Stop one sub-agent:** its window has a Stop (two clicks); Hermes and the other sub-agents keep working.
- **MCP sign-out:** a server Hermes is signed in to has a Sign out (two clicks), for changing the account.
- **Paid videos:** the card a coming Hermes shows before an expensive video says "Start this paid video?" with the price.
- **Keys inside lists:** an API key written into a fallback route no longer reaches the window, and comes back unchanged when the list is saved. Importing an exported settings file no longer writes "[REDACTED]" over such a key.
- **Conversations:** one whose last turn is longer than a page opens with its question; a diagram stands at once on reopening; one that no longer opens can be deleted.
- **Pinning a conversation on a LAN machine** works again.
- **After a crash of the window:** Close asks about unsaved files in separate windows, and Cancel brings back a working window. The "not responding" box says how many tabs have unsaved edits.
- **Speech to text:** OpenAI's Whisper-1 and GPT-4o transcribe models are marked as retiring on 26 February 2027, and GPT Transcribe comes first.

---

## Revision 132 (2026-12-29): the Hermes updater, and aligned with Hermes 1b8559415c

- **Updating Hermes:** the window lists what Hermes is still working on (background commands and sub-agents too), and waits for a quiet moment with a Cancel, or stops the work on two clicks. It stays open until Hermes really stops, so an update that gives up is reported with its reason. Native Desktop is told apart from the `hermes` command line and closed by process, never by name.
- **Conversations:** steered, stopped and peer messages read as messages after reopening; a running chat no longer shows its steps twice after a tab switch; Send next is one call; a message that quotes an attachment header is no longer cut; an approval answered elsewhere says so; the turn clock starts at the send; background wakes without a reply leave nothing behind; the `/` highlight holds still.
- **Files and links:** Windows paths keep their backslashes, relative and `path:line` links open, Artifacts names Windows files, a typed commit message survives a folder change.
- **Settings:** Gemini 3.8 and OpenAI Realtime voices (the older ones retire in January 2027), a sign-in that could not be checked says so, Test on a saved endpoint uses its key, a changed fallback platform drops the old address and key.
- **After reading the rest of the update:** a LAN conversation no longer shows hidden rows and background reports as your messages; a Kanban card Hermes holds after repeated blocks says it waits for you; a finished card names a result file that is missing; a scheduled script cannot drive the canvas; a count just under a million reads "1M", not "1000k".
- **Safety:** Electron 44.13.3; the app works from the home folder, so a program beside an opened file cannot pass for `hermes`; a refused link leaves terminals running; `git diff` no longer takes the index lock.
- Vendored client and help moved 3,176 upstream commits.

---

## Revision 131 (2026-12-28): the file explorer shows what is inside

- **Contents as thumbnails:** Word files show their first page with its own colours, tables and pictures. Spreadsheets, CSV, Markdown, text, code, ZIP and slides without a picture of their own are drawn too. What is left shows its program's icon, and only then a generic one, sized to the tile with a thinner line.
- **Folders show what is in them:** up to three real files stand between the folder's back and flap, with the number of items and a mark for Git repositories; empty folders say so. A folder of folders looks one level further in. Resting on a folder opens a card with the kinds of files, their share, the size and what changed last.
- **Private by default:** documents that look like passwords or keys, by name or by content, are not drawn, and files that are only in the cloud are not downloaded for a picture.
- **Polish:** tiles up to 384 px, the spare room of a row goes between its tiles, names break at words and before the ending, a badge names the file type, large icons in the list show pictures, and the preview panel draws the folder. Fixed: "1 folders".

---

## Revision 130 (2026-12-27): live plugin update progress and inline review

- **Live update progress (`Capabilities -> Plugins`):** `Update all`, `Check updates`, single-plugin `Update`, `Install` and `Rescan` now show live progress with the elapsed time. `Update all` checks plugins first and updates each eligible plugin sequentially so users can watch each plugin move from Waiting to Updating to Updated, Needs review, or Failed in real time (falling back to the monolithic route on older gateways).
- **Inline review and quieter local plugins:** plugins needing review get inline **Review & update** buttons right on their run row (and 1-click **Update** buttons directly on plugin cards with available updates), while local plugins without provenance sit in a quiet muted footer line instead of a red error paragraph.

---

## Revision 129 (2026-12-27): aligned with Hermes fe37c106ab

The vendored client and help moved 3,366 upstream commits. What the update broke or left behind, and what was taken from it:

- **Schedule cards:** Hermes's new "Schedule these jobs?" card could not be allowed (only denied). It now lists the jobs with ticks, sends the ones kept, and reads as a schedule; "Always allow new jobs" takes two clicks. A job saved without a card gets an Undo line.
- **Conversations:** messages sent from Desktop, the phone or a peer show up live; the turn timer no longer restarts on reattach; a reply joined mid-stream ends whole; a failed first message returns to the field; a refresh leaves no hole in a long transcript; sub-agents no longer stay "running" after a gateway restart; a skill command sent mid-turn queues; Stop holds the queue; streamed text is drawn once a frame.
- **Files:** a spreadsheet save no longer loses edits made while it runs, and a second Save shares the first.
- **Other machines:** file chips, attachments, the workspace menu and the Project tab never act on this computer's disk for another machine's chat; switching machines closes side conversations; LAN peers page back through history and stream replies.
- **New:** stale sign-in warning with Refresh, background results open in the transcript, a sub-agent count line, plugin commit on its card, browser and profile pickers for real-profile browsing, the last prompt-cache miss explained, "May have run" on an app call with no answer. Kanban reads no longer stall or go backwards.
- **Not taken:** upstream's compiled-script cache for `file:` (it drops a browser security check for web tabs) and its renderer heap flag (it would also slow web tabs; not measured).

</details>

---

## v1.1.7 (2026-12-24)

### Major Feature Additions
- **The Workstation explorer is the file picker (`src/main/picker.ts`, `uploads.ts`, `src/renderer/explorer/FilePicker.tsx`):** Attach, website upload, download, save, export and import open in the Workstation explorer. A "Windows dialog" button, and a closed or unresponsive window, fall back to Windows' own.
- **Tabs that tear off (`src/renderer/viewport/TabFloat.tsx`):** Drag a canvas or folder tab off its strip to give it a window of its own, with the terminal, Kanban board, Model Lab or conversation still running in it.
- **Fuller explorer (`src/main/fxMenu.ts`, `fxOps.ts`):** Extract all, zip, Windows' own "More from Windows" menu, Properties, chosen icons, and text and icon sizes.
- **Windows "Open with" (`src/main/fileTypes.ts`):** Switch it on in Settings, Workspace, Files to list the app under "Open with" and Default apps for the current user. Off until you turn it on, and no default program is changed.
- **Peer jobs (`src/shared/peerJobs.ts`):** Work sent by another Hermes instance stays listed after it finishes, and LAN peers running the optional `peerlink-control` plugin can be answered from the window.

### Enhancements & Bug Fixes
- **Sites that refuse Electron** are recognised by their refusal page and loaded again without the name. Every other site is unchanged.
- **Downloads button** in the browser toolbar, and a logo with site and repository links in Settings, About.
- **Right-click menus** on messages, Project files, scheduled jobs, memory entries, notes, capability cards, attachments and the main list.
- **"Show in folder"** opens the Workstation explorer. Windows Explorer opens only where it is named.
- **Sidebar** main list scrolls after ten rows and Instances folds to its heading.
- **Popped-out window borders** follow Windows' rounded corners.
- **Bundled skills** refreshed, including a map of every part of the app and its agent route for `workstation-canvas`.

---

<details>
<summary>Detailed Revision Log (Revisions 123–128)</summary>

---

## Revision 128 (2026-12-24): the border of popped-out windows goes round the corners

- The thin line was drawn with square corners since revision 120, and Windows' rounded corner cut it off. It now has the same curve, and is square only while the window is maximised.

---

## Revision 127 (2026-12-24): sites that refuse Electron, a Downloads button, and the About page

- **Sites that answered "Access Denied":** Some large sites refuse a browser that names Electron. The browser knows that refusal page, loads it again without the name and remembers the site until the app closes. Every other site gets the same user agent as before, because Cloudflare's check needs the name.
- **Downloads button** between the star and the key in the browser's toolbar: opens the Downloads folder in the explorer, from a browser window of its own too.
- **Settings, About:** the logo, and links to hermes-workstation.app, and the public repository.

---

## Revision 126 (2026-12-24): fuller right-click menus, tabs that tear off, and files opened from Windows

- **Explorer menus:** Extract all here, Extract all to, Compress to zip, Duplicate, Copy name, Terminal here and Properties. "More from Windows" shows the rows other programs add (7-Zip, Notepad++, VS Code, Defender and so on).
- **Icons and sizes:** "Change icon" sets an icon, a colour or a picture for one item or for all of its kind. Text and icon size are in the footer, the View menu, on Ctrl+wheel and on Ctrl+plus, minus and 0.
- **Folder tabs** change places by dragging, move to another explorer window's strip, and get a window with that folder alone when let go elsewhere.
- **Canvas tabs** let go off the tab row get a window of their own: pages and files as before, and now terminals, Kanban, Model Lab, Project, conversations and plugin pages, with what runs in them. Not the graph, Settings, Artifacts and Capabilities.
- **Tab menu:** Reload, Duplicate, Copy address, Close other tabs, Close tabs to the right, Reopen closed tab, and for files Open with, Copy file, Save a copy and Properties.
- **New right-click menus:** messages and replies, Project files and changes, scheduled jobs, memory entries, Obsidian notes, capability cards, attachments and the rows of the main list. The terminal's and the file chips' menus have more rows.
- **Sidebar:** the main list stops at ten rows and scrolls; Instances folds to its heading.
- **Windows:** once switched on, the Workstation is offered in "Open with" and Default apps for web pages, PDFs, pictures, video, sound, text and Office files (Settings, Workspace, Files). No default is changed: Windows lets only you choose.

---

## Revision 125 (2026-12-23): the Workstation explorer is the file picker

- Attaching files, website uploads, downloads ("Save as"), "Save a copy", exports, imports and "Choose a folder" now open the Workstation explorer in a dialog, with the same sidebar, tabs, search and thumbnails. From a popped-out browser window or a minimized Workstation it opens in a window of its own.
- A "Windows dialog" button in the picker hands that one request to Windows.
- With the Workstation window closed, hidden or not answering, Windows' own window and Windows Explorer open as before. No Windows setting is changed.
- Pop-up windows opened by sites, local HTML files in file tabs, and web apps that use their own file API still get Windows' window.

---

## Revision 124 (2026-12-23): "Show in folder" opens the Workstation explorer

- Every "Show in folder" and "Reveal" button (browser Downloads drawer, file tabs, chat and Artifacts menus, Project, Kanban, Model Lab, Maintenance, status bar) now opens the Workstation's file explorer, not Windows Explorer, from popped-out browser windows too. A file is shown selected in its folder, and an explorer already open gets a new tab so nothing you had there moves.
- A folder opened "in default app", a folder shortcut opened from the explorer, and voice "Downloads" or "Documents" asked for as an app follow the same route.
- "Show in Windows Explorer" inside the Workstation explorer and voice commands that say Windows still open Windows Explorer.

---

## Revision 123 (2026-12-23): Peer jobs, live approval clicks, LAN peerlink-control, and peer audit line

- Sessions sent by another Hermes instance (`source: api_server`) stay visible after finishing in a collapsed **Peer jobs** group below your own sessions, showing the sender (`cloud-box`) and a readable title stripped of `[PEERLINK ...]` wrappers. Waiting peer jobs surface automatically with the normal `Needs you` mark, while health checks and sleep/timing pings stay hidden. Right-click menus on the group header and every peer row include **Ask in chat**.
- Opening a peer job works as a normal session: live progress streams in, approval cards resolve directly when clicked in the window, **Stop** interrupts the running turn, and typing into the composer continues the session.
- Home-network LAN peer adapters (`createLanAdapter`) now use `GET /api/peerlink/v1/state` for live runs and `POST /api/peerlink/v1/sessions/{id}/respond` for answers whenever the peer runs the `peerlink-control` plugin; peers without the plugin keep the existing behavior and explain plainly in the sidebar and chat that prompts must be answered directly on that machine.
- Sessions answered or steered by another instance (`peerlink/control-audit.jsonl`) show a quiet line at the bottom of the transcript, such as `Answered by cloud-box` or `Steered by cloud-box`.

</details>

---

## v1.1.6 (2026-12-22)

### Major Feature Additions
- **Floating File Explorer & Workspaces (`Ctrl+Shift+E`, `src/main/explorer.ts`, `fxHelper.ts`, `fxOps.ts`, `src/renderer/explorer/*`):** Up to six independent floating explorer windows with folder tabs (including drag-over-tab switching), split panes, sidebar pins/saved searches/folders/drive health cards, three views (details, scaled thumbnails, columns), recursive search DSL (`*.pdf`, `type:image`, `size:>10mb`, `modified:7d`, `-word`), named auto-updating Workspaces, inline file editing with mtime conflict checks, non-destructive image crop/resize/rotate/flip/format conversion (PNG/JPEG/WebP/GIF/BMP/ICO via `gifenc`), safe temporary-file copying & Recycle Bin undo, and human-in-the-loop `canvas explorer propose` agent proposals (`docs/areas/explorer.md`).
- **Move Popups & Dialogs Across Monitors (`src/main/floats.ts`, `src/renderer/ui/floatWindow.tsx`, `src/renderer/ui/host.ts`):** Drag or pop out Rapid Response, File Explorer windows, the Sub-Agent inspector, Scheduled Jobs, Maintenance, Capabilities cards, or any `Modal` dialog onto any display with preserved typed drafts, scroll positions, CodeEditor state, and clean dock-back (`docs/areas/popup-windows.md`).
- **Five-Column Kanban Workbench & `kanban` Bundled Skill (`src/main/kanban.ts`, `src/renderer/kanban/*`, `skills/kanban/SKILL.md`):** Rebuilt multi-agent Kanban workbench (Plan / Ready / In progress / Needs you / Done) with live `/api/plugins/kanban/events` WS auto-reconnect, one-click AI **Specify** & **Decompose**, dependency linking, subtask progress rollups, Active Workers & Fleet Diagnostics, **Discuss with Hermes**, right-click menus, live `canvas kanban` bridge controls, and the 5th bundled **`kanban`** agent skill.
- **Model Lab 3-Zone Redesign & Saved Route Standings (`src/renderer/viewport/ModelLab*.tsx`, `src/main/modelLabRuns.ts`):** Width-responsive `@container` layout with Models -> Judge -> Prompt setup rail, pixel-sized `ResizeObserver` charts, blind JSON AI Judge with persisted thinking effort, 7 `harness` prompt families mirroring Hermes background routes, account-filtered `/api/v1/models/user` price map, and persistent JSON / CSV / `SUMMARY.md` run standings.

### Enhancements & Bug Fixes
- **"Ask in chat" Everywhere & Full Panel Voice Control:** Added **Ask in chat** across files, folders, tabs, drives, pages, links, selections, sessions, bookmarks, Kanban, Model Lab, terminals, and the status bar, plus Left Alt voice routing for Explorer (`"Windows Explorer"` explicitly targets Windows), Rapid Response, Kanban, and Model Lab.
- **Unframed 40 px Orbital Loader, Rule 12 Selection Marks & PDF Loading Orb:** Removed curved one-sided accent stripes in favor of soft tints and even hairlines (`design-system.md` rule 12), rebuilt `TerminalLoader` to a 40 px unframed two-strand wave, added a centred PDF Loading Orb with deferred `file:pdf-ready` zoom locking, added `.ppsx` slide viewing up to 300 MB, unified resize bars on `ui/DragBar.tsx`, and switched `longFetch` (>300 s `Run now` and plugin installs) to `node:http` to prevent premature `fetch failed` timeouts.
- **Automatic Recovery for Waking Cloud Pages & Instances Polish:** Added bounded post-load DOM/asset inspection (`PAGE_LOAD_INSPECT_SCRIPT`) to recover scale-to-zero SPA shell `503` failures automatically, aligned `.inst-acts` metadata badges in the Instances panel, and added right-click wake/connect menus.

---

<details>
<summary>Detailed Revision Log (Revisions 110–122)</summary>

---

## Revision 122 (2026-12-22): Run now no longer reports "fetch failed" on long jobs

- A scheduled job started with Run now that took more than five minutes was reported as "<job>: fetch failed" while it was still running and went on to finish. Node's `fetch` stops waiting for an answer after 300 s, whatever time limit it is given. Calls allowed to wait longer now go over `node:http`, as native Desktop's do.
- The same limit no longer cuts plugin installs and updates that are allowed more than five minutes.

---

## Revision 121 (2026-12-22): Ask in chat everywhere, and voice for every panel

- Every right-click menu has "Ask in chat": files, folders, folder tabs, drives, canvas tabs, web pages, links, selected text, sessions, bookmarks, Kanban cards, lanes and boards, Model Lab answers, the terminal and the status bar. What was clicked goes into the message field, ready for a typed or spoken question. Nothing is sent by itself.
- Slide shows (.ppsx) open and preview like .pptx, and decks up to 300 MB are shown instead of 35 MB. Pictures inside a deck may be up to 40 MB.
- Files can be dropped on a folder tab. Held over it for a moment, the tab opens, to drop into a folder further in.
- Folder tabs have a right-click menu: duplicate, new window, the other pane, reopen, paste, pin, copy path, terminal, close, close others.
- Voice drives the Workstation's file explorer (open a folder, search, tabs, views, preview, panes), Rapid Response (open, ask, new chat), Kanban (a new card, search, refresh) and Model Lab (prompt, run, stop, results, usage). "Open downloads" now opens the Workstation's explorer; say "Windows Explorer" for the one of Windows.
- A robot in the header of an explorer window shows that Hermes is driving it, for as long as its turn runs.
- Popups in windows of their own show their border on all four sides. Windows drew its own line over the top one, and at 125 % and 150 % the right or lower one could fall outside.
- In a narrow explorer window the sidebar makes room for the preview, so file names stay readable.

## Revision 120 (2026-12-22): Popups on any monitor

- Rapid Response, file explorer windows, the sub-agent window and dialogs can stand on any screen, as browser windows can. Drag one past the Workstation's edge and let go, or press the arrow button in its header. Another button brings it back.
- Nothing in it is lost on the way: text being typed, unsaved edits, scroll position and running answers go along. Minimising the Workstation leaves these windows open.
- Rapid Response, the sub-agent window and the explorer open again on the screen where they last stood. If that screen is gone, they open over the Workstation.
- A dialog that waits for an answer still holds the Workstation, and a click there brings it forward. Scheduled jobs, Maintenance and other dialogs to read can stay open beside the work.
- Ctrl+Shift+Q and Ctrl+Shift+E bring a window that is behind others forward instead of closing it or doing nothing, and work from these windows too.
- A question the explorer asks (a name that is taken) appears in the explorer window it is about.
- Copy buttons on Kanban cards and in Model Lab say so when the clipboard did not take the text; they said "Copied" either way.

---

## Revision 119 (2026-12-22): Loading orb for PDFs

- A PDF that is loading, in the explorer's preview or in a canvas tab, shows the centred thinking orb of the browser tabs instead of the loader bar. It comes in after a quarter second, so small files do not flash it.

---

## Revision 118 (2026-12-22): File explorer, second pass review

- **PDF zoom:** a zoom made while a PDF was still loading was undone when it finished, so large files seemed to ignore it. The page is now covered by "Loading PDF" until it can be zoomed. The second zoom bar, which said 100% over a page at 42%, is gone; the PDF's own shows the true value. It opens fitted to the width, without the page rail.
- **Dividers:** the preview and the sidebar have the Workstation's drag bar with the grip. Double-click for the automatic width.
- **Sidebar:** any shortcut can be unpinned (with Undo) and dragged to another place, Desktop and Downloads too. Saved searches can be dragged as well.
- **Drives:** a right-click menu, and a card on hover with the type, model, format and space.
- **Preview:** the mouse wheel zooms pictures, video and slides where the pointer is; drag to move, double-click for real size. Right-click copies the file or the picture. Transparent pictures show on a checkerboard.
- **Crop:** drag the part and press Enter; saved beside the original as `<name>-cropped`.
- **Selected text** in any open file, PDFs included, offers "Search the web" and "Add to Notes-Vault". The note names its file.
- **Fixed:** a drag that crossed a PDF or web page stopped there; Ctrl+R, Ctrl+T and Ctrl+W pressed in the preview acted on the canvas tab behind it; a PDF without a thumbnail opened tiny.
- Tests: `tests/explorer-panel.test.tsx`, `tests/explorer.test.ts`.

---

## Revision 117 (2026-12-22): File explorer

- **Floating file explorer**, to replace the Windows File Explorer windows: from the canvas `+`, the message field's `+`, or Ctrl+Shift+E. Up to six windows, each with folder tabs, one or two panes, a sidebar (pins, saved searches, folders, drives with free space) and three views: details, thumbnails in any size, and columns.
- **Workspaces** remember folders, tabs, panes and views under a name, keep themselves up to date and come back with one click.
- **Preview** slides out sized to the file. Text, tables and Word files are edited in it. Pictures: resize, rotate, mirror, invert, greyscale, and save a copy as PNG, JPEG, WebP, GIF, BMP or icon. The original is never changed. A folder shows its size and what is inside.
- **Search** narrows the folder as you type; Enter searches everything below. `*.pdf`, `type:image`, `size:>10mb`, `modified:7d`, `-word`. A search can be kept in the sidebar.
- **Files:** copy, cut and paste with Windows' own clipboard, drag and drop, rename, new, Recycle Bin (second click or second Delete), undo. A taken name asks first. Right-click for everything, including terminal here, add to chat and pin.
- **Hermes** knows the folder and the selection, and can open, search and select (`canvas explorer`). Changes to files it can only propose, line by line, for the user to apply.
- **Fixed:** two editors on one file (a canvas tab and the new preview, or a tab and a browser window) each save against the version they loaded, so neither overwrites newer text unasked.
- Terminals can start in a folder. The message field's `+` is now a menu (Attach files, File explorer).
- New development dependency: `gifenc` 1.0.3 (MIT), for GIF. Rules and measurements: `docs/areas/explorer.md`. Tests: `tests/explorer.test.ts`.

---

## Revision 116 (2026-12-21): Model Lab, second pass review

- **Setup:** models, then judge, then prompt; the prompt is a fixed, resizable box that scrolls inside; Run sits right under it, recent comparisons under that. The judge has a thinking level, saved with every comparison. The tab opens with three models.
- **Adding a model:** a row under the models that opens the list at once, the same row in the models table, and a click on any other model in the price map. Right-click on a model or an answer for everything that can be done with it, including a second copy to compare thinking levels.
- **Start page:** no more sparse 2 by 2 grid. A models table with one row per model, intelligence against price among all models the account may use, every field with the rest of the market behind it, and the Hermes jobs with the score of what is set now beside the best tested. Larger type, plotted fields, filled curves, guides to the axes.
- **After a run:** the figures are a table with one row per model across the full width; the judge's scores by criterion are a chart of their own.
- **One drag bar for the whole window** (`ui/DragBar.tsx`): columns, globe, setup, answers and analysis. Setup and analysis can be hidden by the grip.
- **Repaired:** hidden side columns, setup and analysis were still reachable with the Tab key; names in charts could cover marks or run out of the plot; an answer OpenRouter refused because of the account's provider list counted as the model's failure; the divider of the old layout was remembered and hid the last row.
- Tests: `tests/model-lab.test.tsx`, `tests/rev106-modellab-loader-spellcheck.test.tsx`, `tests/pass6.test.ts`.

---

## Revision 115 (2026-12-21): Model Lab redesigned, results kept for routing reviews

- **Layout:** built for the width the tab really has. Setup rail (prompt, route, models, judge), answers side by side, one band of analysis under them; folds to two columns and to one as the tab narrows. The stacked prompt and model-comparison zones are gone; Compare, Results and Usage are the three views.
- **Charts:** output over time (waiting, thinking, answer, live while models write), quality against cost with the best-value line, published indexes as dots on one scale, one scorecard with every exact figure, spend by day, and each job's spend split by model. A sentence above them says who won and what it cost. Four series colours that are neither accent nor status, checked for red-green colour blindness.
- **Results save themselves** to `HERMES_WORKSTATION_MODEL_LAB_DIR` (default `OneDrive/Documents/Hermes-Workstation/Model-Lab` or `Documents/Hermes-Workstation/Model-Lab`): one JSON file per comparison, `results.csv` and `SUMMARY.md` rebuilt from them. Sorted by the Hermes route a test stands for, next to what is set now and what the route really ran on. Results view with standings, reopening a comparison and a button that asks Hermes to review the routes.
- **Hermes jobs:** seven tests with Hermes's own instructions for titles, approval, memory lookup, goal check, task specifier, task splitting and compression; one click adds the model set now, thinking level included.
- **Judge:** blind (letters in random order, no names, prices or times), scores four criteria in a fixed format, runs by itself after each comparison (can be turned off), and says when it judged its own answer.
- **Repaired:** the judge's prompt was cut at 32,000 characters and system instructions at 8,000 without a word (too long is now refused); a stop pressed at once was lost and the model ran on; a ten-minute timeout was reported as a stop; costs under $0.00005 were shown as $0.0000; `canvas read` on this tab gave only a stub and now names the files.
- Tests: `tests/model-lab.test.tsx` (new), `tests/platform-suite.test.ts`, `tests/rev106-modellab-loader-spellcheck.test.tsx`.

---

## Revision 114 (2026-12-21) — Kanban rebuilt for use

- **Board:** eight narrow lanes became five columns that fill the canvas (Plan, Ready, In progress, Needs you, Done) with Hermes's lanes inside them. Each card says in one line what is happening to it, a blocked card shows the agent's whole question with an Answer button, and a ready card without an agent says that it will not start. A narrow canvas flows the columns into rows. The empty board explains the path of a card and offers two ways to start. The list view wraps instead of cutting titles.
- **Card window:** state and question first, a note field that is always in view (Answer and continue, Send to the agent, Send back), the next step as the primary button, properties at the right, history in plain words without process noise. Unsent notes survive closing.
- **Right-click** on cards (one or all picked), lanes, the list, boards and pinned boards; styled, kept inside the window, with keyboard support and two clicks to delete. New: hold a card until a time, stop and hold, restart, select a lane, archive all done.
- **New card** asks how it starts (now, plan it first, hold it) instead of naming a lane; **Agents** replaces the Fleet strip with who is at work, what is wrong with buttons that fix it, and the automation settings.
- **Repaired:** giving a card to another agent (403 every time); moving a card to Done (refused without a summary); archiving the board on screen (Windows file lock); attachment sizes (always 0 B) and titles of linked archived cards; notes sent with a requeue the backend ignored; the dispatch message, which read a list as a number; cards of the previous board staying up after a switch; an approval replacing the agent's result; live updates and notifications that stopped when the tab closed; menu rows without any style.
- **Agents:** a session that opened the tab may now drive it (it was always refused); commands on boards, cards, agents or sorts that do not exist are errors, not successes; the prompt tag names the open card and board; `canvas read` adds the open card in full, the picked cards and the state of each card. The `kanban` skill told agents to stage work in lanes that start by themselves, and three of its commands were wrong; both corrected against the live CLI.
- **Board switcher** reads the boards again when it opens, so one an agent made on the command line is there.
- **After a gateway restart** the event stream is dialled again from the last event seen; it used to stay stopped.
- Tests: `tests/kanban-bridge.test.ts` and `tests/kanban-main.test.ts` (new), `tests/kanban.test.ts`.

---

## Revision 113 (2026-12-21) — Open, taller loader wave

- **Loader wave (`ui/TerminalLoader.tsx`):** no fill, outline or centre line behind it; 40 px tall (was 20) with larger crests; both ends fade to transparent.

---

## Revision 112 (2026-12-21) — One selection mark, one-row loader

- **No more curved accent bars:** chosen menu, palette, folder and sub-agent rows, status cards, markdown callouts and pinned messages wear a soft tint with an even hairline; a changed setting shows a small accent square; Kanban cards lose the left stripe (the lane head carries status); drag insertion carets are square. Rule 12 of `docs/areas/design-system.md`.
- **Loader (`ui/TerminalLoader.tsx`):** one row of larger Thinking Orb, taller wave bar in the accent (warm or cool) and the text colour (white in dark, ink in light), then a pill. The pulsing dots are gone. The pill holds the live metric (`metric`, Model Lab) or else the label.

---

## Revision 111 (2026-12-21) — First-Class Workstation Kanban Workbench & Live Canvas Bridge

### Enhancements
- **Workstation Kanban Workbench (`src/main/kanban.ts`, `src/shared/kanban.ts`, `src/renderer/kanban/*`, `src/main/hermesHttp.ts`):**
  - Ported and substantially upgraded native Hermes Desktop's Kanban multi-agent task board into a Graphite + Brass first-class Canvas tab (`kind: 'kanban'`) added to the Canvas `+` menu, Left Sidebar main nav (with live running/blocked/ready counts), Command Palette (`Kanban` & `Kanban: New task` / `Ctrl+Alt+N`), Status Bar (`kanban` queue item, hidden when idle), Saved Loadouts, and Left Alt Voice Control (`"open kanban"`).
  - Mediated every `/api/plugins/kanban/*` route and a live `/api/plugins/kanban/events` WebSocket stream strictly inside main process (`src/main/kanban.ts`, single-use `native-http` and `interactive` tickets never exposed to the renderer; native save/open dialogs for board `.tar.gz` export/import and attachment upload/save; completion/blocker/crash notifications via `hw:toast` with one-click card jump + OS notify when away).
  - **Major improvements over native Desktop:**
    - Full Elevated Solid Surface Language, zero colour literals, >=12 px typography floor, semantic left-edge stripes, rotating running/stale arc perimeters (auto-pausing unfocused & reduced-motion), and `.prose-hw` Markdown rendering.
    - Exposes backend superpowers omitted in native Desktop: one-click AI **Specify** & **Decompose** on Triage cards, interactive **Dependency Link/Unlink** editor, **`child_results` Subtask Rollup** with progress bar, **Attachments Open in Canvas / Save / two-click Delete**, **Live Active Workers** (`psutil` CPU/RAM/threads Inspect + two-click Terminate), **Fleet Diagnostics** panel, **Kanban Chat Toolset 1-click readiness toggle**, **`auto_promote_children`**, **Home-Channel notification subscriptions**, inline **Title** & **Priority** editing, and **"Discuss with Hermes"** (staging full task context into the right-column Composer via `hw:compose`).
    - Widescreen **Board + Compact Table/List** view modes, **Focus Active** quick filter (`Ready/Running/Blocked/Review`), **Card Density**, **Column Sort**, **Inline Quick-Add** directly on lanes, horizontal grab-to-pan, auto-collapsing empty rails with drag-drop onto collapsed rails, group-by-profile Running swimlanes, and universal `useTwoClick` / `<Modal tone="danger">` destructive guards.
- **Live Agent Canvas Integration & Skills (`cli/canvas.mjs`, `src/main/tabBridge.ts`, `src/renderer/viewport/bridgeHost.ts`, `src/shared/canvasPilot.ts`):**
  - Added `canvas open kanban[:board]`, structured `canvas read` snapshots for the Kanban tab, and `canvas kanban board|focus|filter|refresh|new` view controls governed by `kanbanRefusal` foreground/owner/claim rules (keeping task data mutations cleanly on `hermes kanban` CLI / `kanban_*` tools).
  - Created consolidated `productivity/kanban` skill and updated `workstation-canvas` (`references/kanban.md`, `references/tabs.md`), `hermes-workstation-shell`, and `hermes-environment-ops` so session agents know when to use Kanban vs `todo_list`/`delegate_task`/`cronjob` and how to drive the live Canvas Kanban tab.

---

## Revision 110 (2026-12-21) — Automatic Canvas Recovery for Waking Cloud Apps & Instances Row Alignment / Connected Status Accent

### Enhancements
- **Instances panel alignment, accent-blue connected states, reliable LAN detection & right-click context menu (`instances.ts`, `Sidebar.tsx`, `useInstances.ts`, `base.css`):**
  - Swapped per-row remote action buttons (`Quick Send`, `Open dashboard`) to `.inst-acts` (hidden at rest, revealed on hover/keyboard-focus/open Quick Send without changing row height), aligning every status badge (`Local`, `Awake`, `Offline`, `Online`) on one exact right edge, and styled connected states (`Local`, `Awake`, `Online`) in house accent blue (`var(--g-new)`).
  - Raised the parallel LAN `/health` probe cap from `1.5 s` to `4.0 s` so cold Windows `.local` mDNS lookups no longer falsely report online peers as `Offline`, and propagated live liveness (`rec.reachable = true` / `rec.asleep = false` + `broadcast()`) immediately after successful `Quick Send`, `Wake`, or `Connect`.
  - Added right-click / `Shift+F10` context menu (`InstanceMenu`) on every instance row with `Connect` / `Wake & connect` / `Disconnect (back to Local)`, `Wake up` (Nous Cloud, without switching away from Local) / `Check connection` (dedicated 6 s LAN probe), `Quick message (Bot Chat)`, `Open cloud dashboard`, and `Refresh all instances` backed by main-window-only `instances:wake` IPC.

### Bug Fixes
- **Automatic recovery for blank SPA shells & waking scale-to-zero pages (`src/renderer/viewport/pageLoad.ts`, `BrowserTab.tsx`):** Diagnosed why `scale-to-zero cloud instances` (and similar scale-to-zero cloud SPAs on Fly.io, Render, Railway, Cloud Run, and Nous Cloud) stranded tabs on a silent blank dark screen: `GET /` woke the container and returned HTTP `200` with `index.html`, then immediate parallel subresource fetches hit cold-wake HTTP `503` / transport `0` on the entry `<script type="module">` and stylesheets, leaving `<div id="root">` permanently unhydrated while `did-fail-load` never fired. Added a read-only DOM + `PerformanceResourceTiming` post-load inspector (`PAGE_LOAD_INSPECT_SCRIPT`, `decidePostLoadAction`) at `did-finish-load` plus one bounded 1.2 s recheck for late dynamic `import()` failures:
  - Automatically retries transient blank-SPA critical asset failures (`502`/`503`/`504`/`429` or same-origin transport `0`) and transient non-scripted main-frame `502`/`503`/`504` wake errors with escalating backoff (`1.5 s`, `3 s`, `5 s`, cache-bypass on the final attempt), displaying the Thinking Orb with live attempt status, `Retry now` (preserving `#hash` SPA routes via `wv.reload()`), and `Stop`.
  - Never touches Cloudflare `503` challenges (which include scripts and visible text), healthy rendered pages, or custom error pages; permanently failed assets (`404`/`500`) or exhausted retries surface the scrollable canvas failure card (`Page assets failed to load` / `Page returned HTTP 503`) with `Try again`, `Go back`, and `Open in browser`.

---

## Revision 109 (2026-12-21) — Universal Elevated Solid Popup & Floating-Window Design Language

### Enhancements
- **Universal Elevated Solid Surface Language (`shell-tokens.css`, `base.css`):** Replaced the legacy 50%-translucent dual-radial-gradient `.glass` fill and top-left glare `.glass-menu` / `.menu-panel` gradients with crisp, solid elevated surfaces (`--float-bg`, `--float-chrome`, `--float-card`, `--float-well`, `--float-border`, `--menu-bg`, `--float-shadow`, `--menu-shadow`) calibrated across Dark Warm, Dark Cool, Light Warm, and Light Cool appearances. Eliminated background text bleed-through and uneven glare across all popups, menus, tooltips, modals, and floating windows, and upgraded `.menu-item[aria-current='true']` with an accent-tinted fill and 2 px left accent bar.
- **Rapid Response Window Polish (`RapidAskWindow.tsx`):** Fixed invalid `border-ln-soft/80` and `border-ln-soft/60` opacity-modifier fallbacks (which rendered stark pure-white borders), aligned user questions and assistant answers on a unified full-width left gutter with role headers and left accent bar, upgraded answers to Workstation's `.prose-hw` Markdown styling, widened tab pills when few tabs are open, replaced duplicate arrow icons with `MessageSquarePlus`, and tightened default height.
- **Model Picker Alignment & Legibility (`ModelMenus.tsx`):** Placed search inside a real recessed `.input` well with focus ring, widened default width to 440 px, reserved fixed-width shield and checkmark columns on every row so selected rows never shift right-aligned prices, and raised price/heading/footer contrast.
- **Hermes Status Popover Clarity (`Backend.tsx`):** Rebuilt around a clean status hero (`Connected` + `Idle`/`N working` pill), a structured 2-column Services card with a visual Disk usage progress bar, balanced Update controls, single-line human-readable Recent Activity summaries (`formatBackendLogLine`) with full raw hover text and clean bottom padding, singular/plural `1 hit` grammar fix on Ops Pulse, and pill badges on Maintenance.
- **Sub-Agent Window Hierarchy (`SubAgentWindow.tsx`):** Adopted the solid elevated window chrome, structured `Asked to` and `Handed back` cards (accented with green/red outcome stripe), crisp `bg-bg` process log well with higher-contrast tool badges and left-accented thought cards, and a clean bottom metrics chrome strip.

---

## Revision 108 (2026-12-21) — Standalone Multi-Tab Rapid Response Chat Window & Settings

### Enhancements
- **Rapid Response button & floating multi-tab chat window:** Added a lightning-bolt **Rapid Response** button (`data-rapid-ask-btn`, also `Ctrl+Shift+Q`) immediately to the right of `PromptLibraryButton` in `Composer.tsx`, opening a draggable, resizable floating glass window (`RapidAskWindow.tsx`, `useRapidAsk.ts`, `src/main/rapidAsk.ts`). Streams directly from OpenRouter (`readOpenRouterKey`, `parseOpenRouterSseLine`, `policy.json` native-provider pinning, automatic `low` effort fallback for mandatory-reasoning endpoints) completely isolated from the main Hermes session cache, skills, tools, and left Sessions sidebar.
- **Per-tab lightweight session cache, persistence & Hermes agent access:** Each Rapid Response tab maintains its own bounded multi-turn conversation history, auto-titles from its first question (with inline rename), persists atomically across close/reopen and app restarts at `%LOCALAPPDATA%\hermes\workstation\rapid-ask.json`, and offers per-message **Copy**, **To chat** (`hw:compose` handoff), **Regenerate**, header **Copy thread** / **Send thread to Hermes** / **Clear**, `+` New tab, two-click guarded Delete, and `Ctrl+Z`/`Ctrl+Y` input undo. Created skill `rapid-response` so real Hermes session agents can read and reference saved Rapid Response Q&As on demand.
- **Shared Model & Thinking controls + Settings integration:** Exported reusable `ThinkingPicker` alongside `ModelPicker` in `ModelMenus.tsx` so Rapid Response uses the exact same searchable OpenRouter model picker and thinking-effort ladder found throughout Workstation, and added a dedicated **Rapid Response** card in `Settings -> Model -> Main` (`DesktopModelPages.tsx`) for default model, thinking level, OpenRouter routing policy toggle, and system prompt.

---

## Revision 107 (2026-12-21) — Starred OpenRouter & Nous Providers, Left-Sidebar Instances Panel, Reliable Composer Ctrl+Z & 10-Item Right-Aligned Clipboard

### Enhancements
- **Starred OpenRouter & Nous Portal on Settings -> Providers:** Added **OpenRouter** first and starred (`Primary`) and **Nous Portal** second and starred (`Featured`) on both `Settings -> Providers -> Accounts` and `API Keys` (`DesktopExtraPages.tsx`). Both rows include clickable account/sign-up links (`https://openrouter.ai/keys` and `https://portal.nousresearch.com`, opened in a Canvas browser tab) and OpenRouter includes an inline `Manage key` / `Set API key` editor (`OPENROUTER_API_KEY`) directly on the Accounts view while keeping `provider_primary` visible ahead of Advanced options on API Keys.
- **Left-sidebar "Instances" section above Sessions (Nous Cloud + Home Network LAN):** Added `src/main/instances.ts`, `src/renderer/sessions/useInstances.ts`, and `InstancesSection` in `Sidebar.tsx` right above `Sessions` with live discovery of `This device` (`local`), Nous Cloud instances via local `/api/cloud/machines` (e.g., cloud agents, waking automatically on click via `/api/cloud/agents/{id}/token` + `/api/auth/ws-ticket` with cold-boot retry and disconnecting immediately when switching back to `This device` so scale-to-zero is preserved), and Home Network LAN peers from `config.yaml` `bot_peers` (probed via bounded 1.5 s `/health` checks and bridged over `api_server` `/api/sessions` + SSE `/chat/stream` with main-only `fetchPeerKeyForInstances`). Includes inline **Quick Send** to any remote instance's `Bot Chat`, 1-click Nous Cloud dashboard open, `Sessions · <Instance>` header with `Local` return button, per-instance open-tab snapshots, and strict local-only gating for `stats:*` and `workstationTag`.
- **10-item cycling Clipboard history & flush-right row buttons:** Raised `MAX_CLIPBOARD_HISTORY` from `5` to `10` (`src/shared/types.ts`, `src/main/clipboardHistory.ts`, `StatusBar.tsx`) so the 11th copied item evicts the oldest entry cleanly (`10 / 10`), and aligned every clipboard row's remove (`X`) and `Copy` / `Paste` action controls strictly to the right edge regardless of snippet length (`0 px` delta across short and long entries).

### Bug Fixes
- **Deterministic Composer `Ctrl+Z` / `Ctrl+Shift+Z` / `Ctrl+Y` Undo & Redo:** Added an in-memory per-draft undo/redo history stack in `src/renderer/chat/drafts.ts` (word-burst coalescing for typed edits, discrete checkpoints for programmatic edits like `Spell check all`, `Prompt Library`, `/slash`, `@mention`, dictation, `hw:compose`, and clipboard paste, full-clear rescue after `Ctrl+A` + `Backspace`, and warm-session graduation preservation) wired into `Composer.tsx`'s `onKey` handler so `Ctrl+Z` never fails or corrupts text after React-controlled value updates or session tab switches.

</details>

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
