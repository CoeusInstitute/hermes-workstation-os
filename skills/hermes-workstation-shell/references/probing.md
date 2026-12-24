# Live probing and visual audits

Driving the development copy is the only honest way to verify a change: it runs the same renderer and main process as the packaged app, with debugging ports open. Routine probes always target the development copy, never the user's packaged window. Repo developer contracts for probes live in `docs/areas/dev-probes.md`; helper scripts of this skill are listed in `references/helper-index.md`.

This reference is split to keep each load small:

- `probing.md`: Start and stop the development copy; Pure renderer logic before UI checks; Renderer (CDP 9333); Main process (Node inspector 9229); Tab bridge (loopback)
- `probing-2.md`: Driving a guest page (a feature inside a `<webview>`); Scheduled-job Run now and Stop; Fake gateway events (globe, turn state)
- `probing-3.md`: Synthetic interactions; DOM, clip and tooltip audits; Probing rules; A real approval card; Screenshots that leave the machine; Clean up; Artifact checks on Windows

## Start and stop the development copy

```powershell
# Start or restart the development copy: CDP on 9333, main inspector on 9229
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/dev-restart.ps1

# Always stop it after probing and read its "DEV STOPPED. Port 9333 closed, port 9229 closed." line
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/dev-restart.ps1 -Stop
```

`dev-restart.ps1` starts `node_modules/electron/dist/electron.exe .`, which runs the built `out/` folder: build first (`npm run build`, or the build that ends `npm run verify`). The development copy uses its own profile folder, `%APPDATA%\hermes-workstation-os-dev`; the packaged app uses `%APPDATA%\hermes-workstation-os`. An explicit absolute `HERMES_WORKSTATION_DATA_DIR` replaces either. Both copies can run at once.

When a probe needs extra Chromium switches (for example a fake microphone), stop the copy with `-Stop`, then start it by hand from the checkout with `node_modules/electron/dist/electron.exe . --remote-debugging-port=9333 --inspect=9229 <switches>`. Start it detached with PowerShell `Start-Process` if the shell must return; a background bash job does not always launch Electron. `-Stop` matches the checkout's own `electron.exe` main process by executable path, so it also stops a copy started by hand.

When testing `cli/canvas.mjs` against the development copy, pass `CANVAS_PROFILE=dev` per command (`CANVAS_PROFILE=dev node cli/canvas.mjs tabs`); never export it, or any other override, in the shell.

- **Run `scripts/dev-restart.ps1 -Stop` before restarting the development copy back-to-back after a build.** Why: without `-Stop` the script checks TCP ports 9333/9229 right after `electron.exe` exits, without waiting for the OS to release the sockets, and fails with `DEV NOT STARTED: port 9333 or 9229 is held`. Fix: run `-Stop` (it polls until both ports report closed), then start.

## Pure renderer logic before UI checks

- **Load Workstation TypeScript helpers through the repo's `tsx/cjs` for standalone probes.** Why: a direct Node ESM import of a `.ts` file in a CommonJS package can report a missing named export even when the renderer imports it correctly. Fix: from the repo root run `node --require tsx/cjs -e 'const {groupSessions}=require("./src/renderer/sessions/groupSessions.ts"); console.log(typeof groupSessions)'`. For session lookup, pass representative rows to `groupSessions(rows, Date.now()/1000, {query})`, assert the intended row is present and that a nonmatch returns nothing. This tests the filter, not the live window, its loaded rows or its active filters.

## Renderer (CDP 9333)

```bash
node scripts/cdp.mjs eval "document.querySelector('main [role=tab]')?.innerText"
node scripts/cdp.mjs shot <out.png>
node scripts/cdp.mjs shot-when "<page expression>" <out.png>   # waits up to 60 s, then captures at once: for states under a second
node scripts/cdp.mjs insert "<text>"                          # types into the message field without Enter
node scripts/cdp.mjs type "<text>"                            # types and presses Enter: this sends a real turn
node scripts/cdp-run.mjs <file.js>                            # multi-step page script; prints its return value and console errors
```

- **Treat `scripts/cdp-run.mjs` bodies as browser-renderer code with `sleep` already declared.** Why: `cdp-run.mjs` wraps the file inside an async IIFE evaluated in the page via `Runtime.evaluate` with `const sleep = ...` pre-injected, so redeclaring `const sleep` throws `SyntaxError: Identifier 'sleep' has already been declared`, and Node imports (`import('node:fs')`) or CDP calls (`Page.captureScreenshot`) fail in the renderer. Fix: call `await sleep(ms)` directly for page-only scripts, and use `scripts/cdp.mjs shot` or a standalone Node `WebSocket` script against `http://127.0.0.1:9333/json` whenever a probe needs screenshots or filesystem writes. A standalone script's own `Runtime.evaluate` expressions have no `sleep`: declare the pause inside each expression.

In a script, select the app page, never the first `page` (a detached DevTools window sorts first):

```js
const targets = await (await fetch('http://127.0.0.1:9333/json')).json()
const page = targets.find(t => t.type === 'page' && t.url.endsWith('out/renderer/index.html'))
// The packaged app's page address contains app.asar; refuse it in any probe that sends turns or fakes events.
```

Real typing into a React field: wait for the initial session selection and gateway catalog hydration (about 5 s after launch) before typing into the message field, or the initial `draftKey` transition wipes the typed probe text. Focus the field with `Runtime.evaluate`, then `Input.insertText`, then dispatch `keyDown`/`keyUp` for Enter. Assigning `.value` plus an `input` event is not reliable. Qualify duplicate `aria-label` selectors by tag (for example `input[aria-label="Search everything"]`: the status bar's palette button shares that label and throws `Illegal invocation` under `HTMLInputElement.prototype.value.set`), and verify `el.value` afterwards. On an unfocused OS window `Input.insertText` silently drops text, so either focus the window from main first or invoke the element's `__reactProps$.onChange({ target: { value, selectionStart } })` when testing controlled-input state transitions without stealing OS focus.

While a reply runs, plain Enter follows Hermes's busy input policy (interrupt, steer or queue; `src/renderer/chat/busySend.ts`) and Ctrl+Enter always queues. A probe that means to queue sends Ctrl+Enter (`modifiers: 2`, no `text`).

Computed styles and geometry are the fast check for visual rules (tab borders, panel backgrounds, heights):

```js
const el = [...document.querySelectorAll('main [role=tab]')].find(t => t.innerText.includes('Graph'))
getComputedStyle(el).borderLeftWidth // '0px' when the first tab has no left edge
```

## Main process (Node inspector 9229)

```js
// via a helper that wraps the expression in an async IIFE and JSON.stringify's the result (this skill's scripts/main-eval.mjs)
const electron = process.mainModule.require('electron')
electron.webContents.getAllWebContents().map(w => ({ type: w.getType(), url: w.getURL(), dev: w.isDevToolsOpened() }))
```

Use it for what the page cannot see: `webContents` ids and DevTools state, `safeStorage` availability, `app.getPath('userData')`, and destroying the gateway socket to test reconnect recovery (filter `process._getActiveHandles()` for a `Socket` whose `remoteAddress` is 127.0.0.1 and destroy it).

- **A question main asks in a native dialog:** a real `dialog.showMessageBox` blocks until someone clicks it on the user's screen. Replace it over the inspector for the length of the probe (`const { dialog } = process.mainModule.require('electron'); globalThis.__real = dialog.showMessageBox; dialog.showMessageBox = async (...a) => { globalThis.__dlg = a[1]; return { response: 1 } }`), call the preload function from the page, read the answer the window got and `globalThis.__dlg` (message, detail, buttons, `defaultId`, `cancelId`), then put `__real` back. That proves the path from the window through the handler to the question; say in the report that the dialog itself was not seen. A file picker is replaced the same way (`dialog.showOpenDialog = async () => ({ canceled: false, filePaths: ['<path>'] })`), with three controls in one probe: a good file, `{ canceled: true, filePaths: [] }` (nothing may change), and an existing file of the wrong kind (the refusal in words; a path that does not exist only proves the file-system error).
- **Prove Windows' own file window really opens (a fallback path) by listing visible `#32770` windows owned by the development Electron pids (`EnumWindows` and `GetClassNameW` through `Add-Type`), then close each with `PostMessageW` `WM_CLOSE`.** Why: CDP and the DOM cannot see a native dialog, and one left open waits on the user's screen. A page `alert` uses the same class, so read the title.
- **Which browser session a `<webview>` runs in:** `webContents.getAllWebContents().filter(w => w.getType() === 'webview').map(w => ({ url: w.getURL(), own: w.session === session.fromPartition('<name>'), persistent: w.session.isPersistent() }))`, with one page of each kind open as the control.
- **A file write through the window's own channels** (`window.files.read`, then `window.files.write`) needs a file outside the Hermes home (`<HERMES_HOME>`, by default `%LOCALAPPDATA%\hermes`). The agent's scratch folder usually sits inside it, and the editor's read-only guard (`src/main/files.ts`) refuses there, which reads like a broken save. Use a disposable file in a folder outside `<HERMES_HOME>` and outside the repo, compare its bytes afterwards, and delete it.
- **How long main is held:** time the handler from the page (`performance.now()` around the preload call) and read the handler for synchronous calls. A timer started in main beside the call measures nothing: it cannot fire while main is held and is cleared as soon as the promise resolves.

## Tab bridge (loopback)

The bridge file is `tabs-bridge.json` in the profile folder: `%APPDATA%\hermes-workstation-os\tabs-bridge.json` (packaged), `%APPDATA%\hermes-workstation-os-dev\tabs-bridge.json` (development), or inside `HERMES_WORKSTATION_DATA_DIR`. It holds `url`, `token`, `pid` and `started`. The token is a capability: never print it into a report or a chat. If `/state` does not answer, the file is stale: check that the port is listening and the pid alive. A request without the token gets HTTP 401 `unauthorized`.

```bash
U=$(node -p "require(require('path').join(process.env.APPDATA,'hermes-workstation-os-dev','tabs-bridge.json')).url")
T=$(node -p "require(require('path').join(process.env.APPDATA,'hermes-workstation-os-dev','tabs-bridge.json')).token")
curl -s -H "Authorization: Bearer $T" "$U/state"
curl -s -X POST -H "Authorization: Bearer $T" -H 'Content-Type: application/json' -d '{"kind":"web","url":"https://example.com/"}' "$U/open"
curl -s -X POST -H "Authorization: Bearer $T" -H 'Content-Type: application/json' -d '{"action":"click","text":"Learn more"}' "$U/act"
```

A guest page's values can be read by evaluating in the `webview` target from `/json` (type `webview`), not in the host page.

- **The `canvas` command from a probe names your own session.** Why: every Hermes terminal sets `HERMES_SESSION_ID`, the command sends it as `X-Hermes-Session`, and a session that is not the conversation open in the window is a caller behind it: its tabs open behind, `show` is refused, and changes to the user's tabs or bookmarks are refused in words, which reads like a broken feature. Fix: for isolated development-copy foreground-rule probes only, use `CANVAS_PROFILE=dev env -u HERMES_SESSION_ID node cli/canvas.mjs ...`; leave the session variable intact to probe background refusals. Never unset it on the packaged app or as an ordinary-agent workaround, and never export profile or session overrides. Use the repo CLI (`node cli/canvas.mjs`) when testing CLI edits, since `PATH` usually prefers the released copy.
- **Prove knowledge discovery with one fresh real UI turn and its recorded tool calls.** Why: a CLI probe proves the bridge, while a plausible reply alone does not prove the agent discovered the intended guidance. Fix: with the user's consent, create a bounded synthetic session, ask it to use the visible fixture and answer one branch-specific question, then inspect that session's stored prompt and parsed tool records read-only in `<HERMES_HOME>/state.db`. Check the actual skill/reference paths, CLI invocation and observed result. Delete only the probe session through the supported CLI and confirm its row is gone; deletion does not erase observations a memory provider (for example Honcho) already derived from it.
