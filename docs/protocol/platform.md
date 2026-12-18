# Electron, Chromium, xterm and Node (not the gateway)

Facts proven by running them, mostly in a development copy (`scripts/dev-restart.ps1`), unless marked as read. Provenance: `docs/protocol-notes.md`. Versions are the ones in `package.json`.

## Browser dock and webviews

- The browser dock runs page JavaScript with `executeJavaScript` and shows the page's own `console-message` stream.
- A webview's DevTools opens reliably detached: `webContents.openDevTools({mode:'detach'})`; `mode:'bottom'` is not visible inside the app layout. Toggling is `isDevToolsOpened()` then `closeDevTools()` (`src/main/index.ts`).
- A guest page shows a PDF from a `file:` address in Chromium's own viewer once `plugins` is set in `will-attach-webview` (`src/main/browser.ts`); it reports `dom-ready` like any page.
- In a `<webview>` session whose permission handler answers `false`, `getUserMedia` for the camera is refused without any prompt (the page gets `NotAllowedError`); a handler that grants `fullscreen` lets a video go fullscreen.
- For a `<webview>` guest, `context-menu`'s `params.x` / `params.y` and `webContents.copyImageAt(x, y)` are both in the host window's client coordinates: `copyImageAt` with the page's own coordinates copied nothing, with the values `context-menu` reports it put the image on the clipboard. So main copies at the point it recorded and the window sends no point (`src/main/pageMenu.ts`).
- `webContents.downloadURL(url)` has no save-path option; with no `setSavePath` in `will-download`, Electron shows its save dialog (`electron.d.ts`, `DownloadItem.setSavePath`). Driven with a listener put in front that set a path, the download completed and reported through the existing `will-download` handler. The dialog itself was not driven.
- `contents.canGoBack()` and `goBack()` are deprecated in Electron 44 in favour of `contents.navigationHistory` (`electron.d.ts`); the page menu uses the latter.
- A right mouse press dispatched over CDP to a guest (`Input.dispatchMouseEvent`, `button: 'right'`) raises `context-menu` in main but its answer never arrives: awaiting it hangs.
- Electron fires `context-menu` on the window's `webContents` with `misspelledWord` and `dictionarySuggestions` for a right-click on a marked word in an editable field (spell checker on, language `en-US`); `webContents.replaceMisspelling(word)` replaces it as an ordinary edit, so a React field sees an input event. It acts on the focused field, so a menu that takes focus breaks it.
- `webContents.sendInputEvent` (`mouseMove`, then `mouseDown` and `mouseUp`) on a `<webview>` guest of a browser window is taken by Annotate's overlay there as a pick: the comment card opened with the element's text, size and selector. A probe tool only: the tab bridge never uses it.

## Windows of their own

- Two `BrowserWindow`s loading the same renderer share one localStorage and receive each other's `storage` events: a bookmark starred in a browser window raised the count in the Workstation window with no reload (`followOtherWindows` in `src/renderer/ui/crossWindow.ts`). A zustand `persist` store does not follow by itself; without the listener the second window writes its stale copy back.
- A `<webview>` guest cannot be moved to another window: a tab that changes windows is a new `<webview>` there and its page loads again (cookies kept: same `persist:hw-browser` session).
- `BrowserWindow.loadFile(path, { query })` puts the query in the address (`index.html?popout=1&...`), and `history.replaceState` on that `file:` address works, so the window's address keeps only its slot after start.
- `BrowserWindow.showInactive()` followed by `moveTop()` brought a minimised window back onto the screen and left the keyboard with the window that had it (`canvas show`; `src/main/index.ts`).
- An `ipcRenderer.invoke` from a browser window's page to a channel that checks `fromMainWindow` rejects in words (`action is for the workstation window only`), and `ipcMain.on` handlers see `event.sender` as that window's `webContents`, so a channel can hear one kind of window only and tell which.
- A base64 PNG of an annotated element sent by `ipcRenderer.invoke` from one window, relayed by main with `webContents.send` and answered on a reply channel arrived in the other window's message field as an attachment within the same second.
- `clipboard.readImage` was not a function in main in this Electron (called over the inspector); `clipboard.writeText` and `clipboard.clear` are.
- `dialog.showOpenDialog` can be replaced on the `dialog` object from the main inspector for a probe (`dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })`): handlers that call `dialog.showOpenDialog(...)` at call time use the stand-in. Put the real one back afterwards.
- `powerSaveBlocker.start('prevent-app-suspension')` is held while a turn runs and stopped when it ends.

## Renderer, files and terminal

- HTML drag and drop inside the renderer works with synthetic `DragEvent` plus `DataTransfer`; a row's `dragover` must stop propagation or the container's root drop target overwrites it.
- An inline rename input must select its text on focus; otherwise typing appends to the old title.
- Flat tabs need no top margin; rounded, gapped inactive tabs come from a margin and radius on an `[aria-selected=false]` rule.
- An `<img>` and an `<audio>` in the window load `file:` addresses; the content security policy in `src/renderer/index.html` needs `file:` and `hw-file:` in `img-src` and `media-src`, and `data:` in `media-src` because Hermes answers speech as a `data:` clip. A query string on a `file:` address is ignored by the disk and is enough to make Chromium read the file again.
- A path with a space and a `#` in a folder name loads once each part is escaped (`fileUrl` in `src/shared/canvasFiles.ts`); unescaped, the `#` cuts the address short.
- `Array.forEach(fn)` hands `fn` the index as its second argument: `paths.forEach(openFile)` would have opened every file after the first quietly. The exported `openFile` in `src/renderer/viewport/useTabs.ts` takes `quiet` only when it is exactly `true`.
- A CSS `color-mix(in oklch, ...)` of a hue with a tinted neutral moves the hue along the wheel: a yellow mixed 80/20 with a cool text colour came out green. `in oklab` keeps the hue.
- `node-pty` 1.1 loads under Electron 44 from its own prebuilt `win32-x64` binary; no rebuild and no install script is needed (it works where npm blocks install scripts). It must stay outside the bundle and be unpacked from the archive (`asarUnpack` in `package.json`).
- Windows PowerShell 5.1 on ConPTY starts in well under two seconds, prints with PSReadLine colours, and handles keys typed before its first prompt once it is up.
- xterm.js 6 paints `.xterm-viewport` black from its own stylesheet and puts the theme background on the scrollable element, so padding on `.xterm` shows the black unless the viewport is made transparent. Its fit add-on measures against the parent and subtracts the padding of `.xterm` itself, which is why the padding sits there.
- xterm stops a key event it handles from reaching the window. A key the window should keep (Ctrl+T) has to be refused in `attachCustomKeyEventHandler` (return false), which leaves the event alone (`src/renderer/viewport/terminals.ts`).

## Node and Windows

- A bare `node` can resolve to different major versions in different shells on one machine (the agent's terminal and a Windows command shell differed). Node 26 defines a `localStorage` global that is empty unless configured; Node 24 has none.
- On Windows, `execFile('git', ...)` with the repository as the working folder ran a `git.exe` placed in that folder instead of the one on `PATH`. `execFile` of an absolute path found by walking `PATH` does not (`toolFiles` in `src/main/project.ts`).
