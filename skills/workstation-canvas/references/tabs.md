# Tabs and caller permissions

An absent tag does not establish native Desktop: default to the ordinary relevant tools unless the user names Workstation or the task calls for a live canvas check. Do not quote the hidden tag to the user. `In view: a private tab` is not a selectable page (usually Settings); list tabs or clarify the target rather than pretending to read it.

Workstation supports clarify, secret, sudo and vault prompts natively. Do not redirect those supported prompts to native Desktop. A connect-an-app request (`manage_connections`) has its own card above the message field. Other setup requests may not be supported; do not claim all native Desktop workflows exist here.

## Open and select

`canvas` / `canvas tabs` lists stable tab numbers for open tabs. Closing a tab frees its number so newly opened tabs reuse the lowest free integer instead of climbing forever (open tabs never shift their numbers while open). `canvas open <target> [--new] [--bg]` answers with the returned tab. `canvas show N` changes what is shown, not OS keyboard focus. `canvas close N` ends that tab, including its terminal process.

| Target | What is actually reachable |
|---|---|
| HTTP(S) URL | Browser page; pass `--profile work` (default Work partition) or `--profile personal` (isolated Personal partition). Personal tabs show `(personal)` in `canvas tabs` |
| Absolute existing file | Native viewers for text/code (read/save), HTML (read/page actions, no `go`), PPTX (slides/notes + active slide), XLSX/CSV/TSV (sheets/rows + active sheet; editable & savable), DOCX (headings/tables; editable & savable), ZIP (directory listing), plus image/video/audio/PDF status & metadata |
| `outlook`, `gmail-work`, `gmail` | Dedicated mailbox tabs: `outlook` (Work M365), `gmail-work` (Work Gmail), `gmail` (Personal Gmail) |
| `terminal` / `powershell` | PowerShell, not the terminal tool's Git Bash |
| `artifacts`, `project`, `capabilities` | Built-in workspace views: open/show only, not DOM driving or content reading |
| `kanban`, `kanban:<board>` | Live Kanban board: supports structured `canvas read` + view commands (`canvas kanban board\|focus\|filter\|refresh\|new`); mutate cards via `hermes kanban` (`references/kanban.md`) |
| `capabilities:skills`, `:plugins`, `:connectors`, `:toolsets` | Selects the initial section and updates an existing tab when its stored section changes; if the user manually changed the inner section, repeating the same stored request can leave that manual selection in place. `already open` alone does not establish which section is shown |
| `memory`, `memory-wiki`, `security`, `obsidian` | Built-in plugin views, open/show only; opening does not prove backend installed or healthy |
| `graph` | Permanent built-in graph, not drivable or closable |
| Model Lab | Named in `canvas tabs` when the user has it open, but `canvas open model-lab` opens a website instead. See `references/surface-map.md` |
| `chat` | Named in state, never opened/driven/read/closed by bridge callers |
| Settings | Hidden and unreachable through canvas; use supported Hermes configuration tools, not an invented selector |

Ordinary addresses default to HTTPS. Use explicit `http://localhost:5173/` or another plain HTTP dev address. A missing bare file name may be interpreted as a site; always give absolute paths. `--new` requests another tab, but single-instance built-ins/mailboxes retain their own reuse behavior. `--bg` avoids replacing the user's view.

## Caller and concurrency

- **Pin `CANVAS_PROFILE=packaged` if `canvas tabs` diverges from the live `[workstation-ui]` tag.** Why: default bridge discovery picks the newest live bridge file and can silently attach to a dev/test Workstation instance instead of the user's real window. Fix: run `CANVAS_PROFILE=packaged canvas ...` whenever the tab list does not match the tag.
- Keep `HERMES_SESSION_ID` intact. Only the conversation open in the right column has foreground rights. A conversation tab beside it is background too.
- A background caller opens behind the user's view and acts only in its own drivable tabs, plus the shared mailbox exception. Its default target is its **last used/opened tab**, not necessarily the in-view tab. Prefer explicit `-t N`. When you need to navigate inside a signed-in site the user has open, open your own tab in the same profile (`canvas open <url> --new --bg --profile personal|work` — cookies are shared across tabs in that profile), inspect freely there, and close only your own tabs when done.
- Reading is generally allowed across named tabs, subject to content/secret guards. It does not grant mutation rights. Foreground callers can act in the user's tabs only when the task covers it.
- A changed tab is claimed for one minute. If another session owns that claim, open your own with `--new`; do not spin/retry or impersonate it.
- **User Take Over is a hard stop.** When the user clicks a tab Hermes is driving and chooses **Take over**, `canvas` refuses further calls from your session on that tab (`Take over` refusal). Stop driving that tab immediately (never retry in a loop or bypass the refusal) and wait for the next instruction.
- Limits are 40 tabs overall and 8 owned by a background session. Close only your completed tabs; never clear the user's workspace to make room.
- Do not send subagents blind into the same tab. Pass surface, profile, exact owned tab and read/write scope explicitly; their permissions are not yours. Unattended jobs have no implied foreground access.

## Popped-out windows of their own

Both **browser tabs** and **file tabs** can pop out into their own windows (right-click tab -> Move to new window, or drag out onto another monitor; clean file tabs only — save edits first). A popped-out tab retains its number, live file slide/sheet state (`viewNote`), and session owner (`owner` travels across popout/dock moves). `canvas tabs` shows `(in browser window N)` and `shown there`. A background caller can drive or close its own popped-out tab as well as the shared mailbox exception, while unowned user tabs remain foreground-only. `canvas -t N read/save/look/click/fill/go/js/annotate` work under the same foreground/owner/claim rules as canvas tabs, and `canvas close` refuses a popped-out file tab with unsaved edits. `canvas show N` selects it in that window when caller rights allow. A shot requires a painted web/HTML tab shown in its own window. No CLI verb moves tabs between windows; the user does that in the UI. Moving recreates web `<webview>` guests, so web form drafts and back history may be lost while cookies persist.
Reference images the user shows in a popup canvas window are tabs marked `(in browser window N)`. To study them at full size, read each address with `canvas -t N js 'location.href'`, download the original (a search image-proxy address carries it in `u=`) into the project folder, and view the files.

### Other tabs in a window of their own

Terminals, Kanban, Model Lab, Project, conversations and plugin tabs can also be dragged off the strip or moved by the tab menu. They stay tabs of the main canvas: same number, same commands, same rules (`run`, `read` and `canvas kanban` were tested on them).

- **`canvas tabs` does not say that such a tab is out.** Do not tell the user where it stands. They may see it while another tab is `(in view)`.
- `canvas show N` raises its window without taking the keyboard, and answers `in view: N` although the canvas still shows another tab. It is not a failure.
- `canvas open terminal` goes back to any open terminal, one that is out included. Name the tab with `-t N`, or use `--new`.
- After an app restart they are back in the strip. The graph, Settings, Artifacts and Capabilities never leave it.

## Inspect built-in data honestly

A successful `canvas open project` does not inspect git changes. Use git/file tools for project work within approved scope, the corresponding tools/skills for memory/security/Obsidian, and supported gateway APIs for capabilities. Keep the built-in tab visible as appropriate, but do not report its contents verified from a read that only says it is open.

Implementation: `cli/canvas.mjs`, `src/shared/canvasPilot.ts`, `src/renderer/viewport/bridgeHost.ts` in the Workstation repo.
