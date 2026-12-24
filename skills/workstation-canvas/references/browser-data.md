# Browser data: sites, logins and bookmarks

## Sites and authentication

`canvas sites` lists browser hosts, cookie presence across both Work and Personal profiles (`cookies held (work, personal)`), and saved-login metadata (site, username, id), **not passwords**. `canvas logins` lists saved-login metadata. Use bounded reads; do not expose private account metadata in unrelated output. A cookie or saved login is not proof the site is currently authenticated.

`canvas -t N login <site-or-id>` asks main to fill a matching saved login on the live page. It reports field counts without returning the secret. Passwords, codes, card numbers and CVCs never enter CLI text, JS, terminal input, chat, notes or skills. A login page needing human MFA uses the user's direct entry surface. Never ask for a password pasted into the conversation.

The page lifetime has an intentional script/login separation: js, insert and annotate mark it scripted; a scripted page cannot receive a saved login until legitimate reload/navigation. After `canvas login` fills a saved login, those script operations are refused until navigation. `look` redacts known secret values and JS blanks known secret fields; ordinary fill/key do not provide a blanket secret-entry guard. Never type credentials via fill/insert/key/type.

Mail actions affect real accounts everywhere. If the user has a dedicated mail CLI, COM reader, or connector, follow their standing route; canvas is useful when the signed-in webmail tab is the direct path. Current-task authority is still required for sends and deletes.

## Bookmarks

`canvas bookmarks` prints counts/top-level names. `canvas --json bookmarks` returns the full tree **only to the foreground conversation**, as addresses may carry private queries. A background caller receives limited metadata.

`canvas bookmarks import '<absolute-export.html>' --add` preserves existing bookmarks under a new Imported folder. `--replace` replaces the entire tree and has no undo. The input is a real browser-export HTML file; caller-supplied JSON entries are not accepted. Only the foreground conversation can mutate bookmarks.

Before an authorized replacement, require a restorable browser HTML export of the existing tree (the browser's UI export), not merely JSON. A `canvas --json bookmarks > '<absolute-path>'` reference copy can be saved without printing private URLs into chat, but **cannot be re-imported by canvas** and contains potentially private query strings; a cloud-synced folder is not a secure store for it. Record counts, protect the copy as sensitive and compare after import. Never unset `HERMES_SESSION_ID` to obtain foreground rights. If this session is behind the window, ask the user to open this conversation in the right column or use the browser's own Import control. Do not turn a refusal into a bypass recipe.

The toolbar's Downloads button opens that folder in the explorer; the agent's way is `canvas explorer open '~/Downloads'`. The toolbar/dock also provides browser history/downloads, saved logins, bookmarks, DevTools/console, tab loadouts and UI popout actions. These are UI features, not unlisted canvas CLI verbs. Use a supported backing tool/API for agent work; do not pretend canvas can drive the shell's own React controls.

Implementation: `cli/canvas.mjs`, `bridgeHost.ts`, `src/main/logins.ts`, `loginOffers.ts`, `src/shared/loginFill.ts`, `canvasPilot.ts`.
