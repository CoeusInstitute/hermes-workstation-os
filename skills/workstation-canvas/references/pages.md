# Drive a page, text first

Use `canvas --help` for syntax. Put `-t N`, `--json` and `--plan` **before free-text payloads**. Examples below use `N` as the returned tab number, not a literal.

## Read, act, check

```bash
canvas open https://example.com --new --bg --profile work
canvas snap -t N --max 35 --text 2000
canvas look -t N --filter 'search' --view --max 40
canvas -t N fill 'Search' 'example query' --enter
canvas read -t N --max 2000
```

- `snap [--max N] [--text N]`: **preferred first call on dense pages**. Returns title, URL, profile, main-content text excerpt (`<main>`/`[role="main"]`/`article` first, default 2000 chars), and numbered in-view controls (`data-hw-ref` ready for `click`/`fill`) in one round-trip instead of separate `read` + `look` calls.
- `read --max N --from N`: character-limited text and character offset (not a line number). Default is up to 20,000 characters; prefer an explicit small `--max`. A failed click/fill returns sample targets; use those or look rather than repeating the failed target. Follow the returned `next` offset; retain the same `-t` and `--max` on subsequent reads.
- `look [--max N] [--filter text] [--view]`: numbered interactive elements, values with known secret fields redacted, `[open]`/`[selected]` ARIA states, visible names and destinations. Use `--filter <text>` (substring match on name/role/href) and `--view` (viewport-only) to avoid token bloat on heavy SPAs. Numbers are local to this tab and the most recent `look`/`snap`. Read again when navigation or DOM changes invalidate targets.
- `click <number|text> [--css selector]`: act on a numbered item or label. Quote multiword labels. Verify outcome, especially an external send/save/delete.
- `fill <number|label> <text> [--enter] [--css selector]`: text/value or a select's option label. With `--css`, the payload is the value, not a second field name: `canvas -t N fill --css '#search' 'query'`.
- `insert <text>` inserts at the caret; `key <Enter|Escape|Left|Right|Up|Down|Ctrl+A|...>` dispatches in-page keys (use `Left`/`Right`/`Up`/`Down`, not `ArrowLeft`). Letter keys are not a text-entry mechanism; use fill/insert. Keys are synthetic and do not steal the user's keyboard.
- `scroll [pixels|top|bottom]`: page scroll. For nested scrollers, inspect with JS or use a suitable alternate route.
- `go <address>`, `back`, `forward`, `reload`: navigation. Both go and open default to HTTPS; use `http://localhost:5173/` explicitly for plain HTTP. `go` is refused on file tabs. `reload` can preserve scroll; use go to the target URL for a top-of-page check.
- `wait [text] [--ms N]`: bounded wait for text/load, clamped to 500–15000 ms. A page loaded is not necessarily app data ready; wait for an outcome-specific label.
- `shot`: PNG path and dimensions; call `vision_analyze` on the path. A hidden tab is not painted: foreground may show it first; background must not bypass show refusals.

### A page that says "Access Denied"

Some sites refuse a browser that names Electron. The Workstation notices that refusal page and loads the address again by itself, up to twice. So wait about 5 seconds and read again before calling a site blocked, and do not switch browsers or change the user agent. A form refused this way comes back as a plain page and has to be sent again. A site that still refuses is a defect to report to the user with its address.

## JavaScript escape hatch

`canvas -t N js 'document.title'` reads a value. In Bash use single quotes so `$` and backticks are not expanded by the shell. Prefer small return values, counts and filtered JSON, never whole DOMs or base64 blobs. When invoking `canvas` from Python `subprocess.run` on Windows, pass `stdin=subprocess.DEVNULL` and call `node` directly on `<workstation-repo>/release/win-unpacked/resources/cli/canvas.mjs` (fallback `<workstation-repo>/cli/canvas.mjs`) instead of `canvas.cmd`: `.cmd` wrappers invoke `cmd.exe` even without `shell=True`, so newlines, `&`, `|`, and `>` (including JS arrow functions `=>` and CSS child combinators `>`) split or redirect the command, while direct `node canvas.mjs` passes multi-line JS and operators verbatim.

- **Reading micro-frontend pages inside open Shadow DOM.** Why: `canvas read`, `snap`, and `document.body.innerText` stop at `el.shadowRoot`, returning only outer chrome while the main pane looks empty, and recursive DOM walkers checking only `nodeType === 1 || 3` skip `shadowRoot` (`nodeType === 11`). Fix: recurse through `n.shadowRoot` and iterate `n.childNodes` for `nodeType === 11` as well as `nodeType === 1`.

Strict CSP is handled by an inline fallback in the current implementation. An **expression** returns its value; wrap multi-statement snippets in an IIFE (`(() => { const h=document.querySelector("h1"); return h?.textContent; })()`), because a top-level `return` throws `Illegal return statement` under normal evaluation. When clicking via JS, match exact trimmed labels (`/^VIEW DETAILS$/i`) or scope to the target container rather than loose substring regexes (`/view details/i`), because promotional banners often share phrasing and pop new unowned tabs a background caller cannot close. A null result is not proof the page has no data. On a page that enforces Trusted Types (such as Google sign-in and account pages) keep the expression to plain property reads: `location.hostname + " | " + navigator.userAgent` returns, while the same read with `.split(...)` or a regex `.replace(...)` can be refused with `Evaluating a string as JavaScript violates this document's Trusted Type assignment requirements`. Read the whole value and slice it in your shell. If scripting is unavailable or fails, try look/click/fill; genuine keyboard, drawing or upload gaps may need a real browser or desktop-automation route.

The login guard is intentional: js/insert/annotate and saved-login fill cannot share the same page lifetime. Do not remove the guard, extract credentials through JS, or switch to another tool to evade it. Legitimate navigation resets page lifetime; ordinary login completion belongs to the user or a configured vault route.

- **Replacing text inside an embedded Monaco editor (web file managers / IDEs).** Why: `canvas key Ctrl+A` can miss `.monaco-editor textarea.inputarea` so a paste prepends instead of replacing, while `insert` triggers auto-closing tags and indentation. Fix: focus `.monaco-editor textarea.inputarea` in JS, dispatch `KeyboardEvent('keydown', {key:'a', code:'KeyA', keyCode:65, ctrlKey:true, bubbles:true, cancelable:true})` then `Backspace`, confirm `.view-lines` is empty, dispatch `ClipboardEvent('paste', {clipboardData: dt, bubbles:true, cancelable:true})` with `DataTransfer.setData('text/plain', text)`, and verify `.view-lines` and `.line-numbers` before clicking Save.
- **Typing into CKEditor-backed web composers (e.g. Microsoft Teams web `[data-tid=ckeditor]`).** Why: `canvas click` / `fill` / `insert` targets the outer wrapper rather than the contenteditable node and leaves CKEditor empty. Fix: focus `[data-tid=ckeditor] [contenteditable=true]` via JS, dispatch `ClipboardEvent('paste', {clipboardData: dt, bubbles:true, cancelable:true})` with `DataTransfer.setData('text/plain', text)`, confirm `innerText` holds the message, then click `"Send"`.

## Efficient verification

A click/fill/navigation often reports the new address/title. Use that for navigation state, then a small read for actual result content. `--plan` proves parsing only; `--json` exposes the bridge result, not raw authenticated envelopes. Independent reads may be batched, but never select a later click number before seeing its latest look output.

Implementation: `cli/canvas.mjs`, `src/renderer/viewport/pageScripts.ts`, `bridgeHost.ts` and `picker.ts` in the Workstation repo.
