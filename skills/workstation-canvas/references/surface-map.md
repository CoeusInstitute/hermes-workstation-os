# What each part of the Workstation answers to

Load this when the task names a part of the app that is not a page, file or terminal. Take the route in the table. Where it says **user's click**, no agent route exists: say so and say where the control is. Do not look for a hidden verb, drive the app's own controls with `canvas js`, or fall back to `desktop_ui` (that is native Desktop).

| Part | Route for an agent |
|---|---|
| Web, mail, file, terminal tabs | `canvas` (`pages.md`, `files.md`, `terminal.md`) |
| File explorer, Downloads | `canvas explorer open '~/Downloads'`, `search`, `select`, `propose` (`explorer.md`) |
| Kanban | View: `canvas kanban`. Cards: `hermes kanban` (skill `kanban`) |
| Scheduled jobs panel | `cronjob_manage` tool or `hermes cron`; the panel itself is the user's click |
| Settings | Never reachable through canvas. Hermes values: `hermes config get/set <key>`. Appearance, sizes, sidebar folds and shortcuts live in the window: user's click |
| Capabilities | Show: `canvas open capabilities[:skills\|plugins\|connectors\|toolsets]`. Change: `skill_manage`, `hermes plugins`, `manage_connections`, `hermes connectors` |
| Connect-an-app request | `manage_connections` shows a card above the message field; end the turn's work around it and let the user finish it |
| Memory, Memory Wiki, Obsidian, Security tabs | Show: `canvas open memory\|memory-wiki\|obsidian\|security`. Content: the `memory` tool, your Obsidian skill or file tools, the security tools |
| Model Lab | **`canvas open model-lab` is wrong: it opens a website of that name.** The tab is the user's click (sidebar). Results: `Hermes-Workstation\Model-Lab` in the user's Documents folder (or `HERMES_WORKSTATION_MODEL_LAB_DIR`): `SUMMARY.md` first, then `results.csv` and `runs\<id>.json`. If the tab is already open, `canvas read -t N` names the folder |
| Rapid Response | Skill `rapid-response` (reads its saved threads) |
| Session files panel | `canvas files` |
| Artifacts, Project | Show: `canvas open artifacts\|project`. Content: file and git tools |
| Past conversations | `session_search`; to rename, archive or prune, `hermes sessions` |
| Conversation tabs beside the right column | Named in `canvas tabs`; never opened, read or closed by an agent |
| Bookmarks, saved logins, sites | `canvas bookmarks`, `logins`, `login`, `sites` (`browser-data.md`) |
| Browser comments, Record | The user starts them; what arrives: `comments.md`, `recordings.md` |
| Instances panel | No `canvas` verb: user's click |
| Stream Deck | Opt-in bridge to a separate companion service; no `canvas` verb |
| Prompt Library, turn pins, tab loadouts, chosen file icons | Kept in the window's own storage: user's click |
| Voice control, reading aloud | The user's click or voice. Voice settings that Hermes owns: `hermes config` |
| Moving a tab to its own window or back, tearing off folder tabs | User's click or drag; the tab stays drivable afterwards (`tabs.md`) |
| Making the Workstation the default for a kind of file | Only the user can, in Windows: Settings, Workspace, Files, "Choose in Windows" |
| Health, Hermes updates | Skill `hermes-workstation-doctor` |
| Changing the app itself | Skill `hermes-workstation-shell`, only when the user asks for work in that repo |

## Names `canvas open` knows

`outlook`, `gmail`, `gmail-work`, `terminal`, `artifacts`, `project`, `kanban[:board]`, `capabilities[:section]`, `memory`, `memory-wiki`, `security`, `obsidian`, `graph` (`powershell` means `terminal`; `chat` is refused). **Any other bare word that is not a file or folder where you stand becomes `https://<word>`** without an error: `settings`, `cron`, `explorer` and `model-lab` open a dead page in the user's window. When unsure, `canvas --plan open <word>` shows the request without sending it; `"kind":"web"` for an app part means the name is wrong. Close a tab opened by mistake.

Implementation: `openBody` in `cli/canvas.mjs`, `bridgeHost.ts`, `src/shared/canvasPilot.ts`.
