# Popups in windows of their own

Allows any popup window or modal dialog to be popped out and moved independently across monitors.

## What can leave, and what cannot

- Rapid Response, each explorer window, the sub-agent window, every dialog drawn with `ui/Modal.tsx`, Scheduled jobs, Maintenance and the capability card.
- Not the command palette, the context breakdown card, the session files panel or a site's permission question: they belong to a place in the window, or close at the next click.
- **A new popup or dialog must be able to leave.** A dialog gets it from `Modal`. Another card gives `useModalDrag` its `out` option, draws itself through `drag.wrap(...)` and has `<FloatButtons />` in its header. A window that keeps its place uses `useFloat` itself.

## How it works

- `src/main/floats.ts` makes and closes the Windows windows; `ui/floatWindow.tsx` draws into them; `shared/float.ts` is what they say to each other.
- The Workstation's page opens an empty page (`window.open('about:blank')`) and carries the popup's element into it. React keeps drawing it through a portal. There is one renderer and one store: nothing is handed over, and Hermes reaches the popup as before.
- A `<webview>` cannot be carried between windows. It is left out while `moving` is true and drawn again after (the explorer's PDF preview). The text editor is told of its new window (`setRoot` in `CodeEditor.tsx`) and keeps its undo steps and caret.
- The window dresses itself in this page's style sheets and theme (`dress`), and follows both when they change.

## Rules that were learned

- Code that a popup can show never uses `window` or `document` for measuring, listening, observing or hanging something on the body: they are the Workstation's. Use `useHost()`, `hostOf(element)`, `keysOf(panel, ...)` or `inEveryWindow(...)` from `ui/host.ts`. `instanceof HTMLElement` is false for an element made in another window, and stays false when it is back in this one: ask for `tagName`, `nodeType` or `closest`. Ctrl+W in the explorer once closed the canvas tab behind it for this reason.
- The popup's element leaves its window before that closes. A closing window strips the listeners of all that is still in it, React's own among them; opened again, the popup looked right and answered nothing.
- The contents are drawn from the first moment on and never taken away while the popup is open. They once were, for one render on the way back, and unsaved edits were gone. Drawn late when it opened, the keys were dead and a thread stood at its top. What measures or scrolls to the end does so again on `ready`: the new window gets its style sheets a moment later.
- No two windows share a name, or a popup opened again quickly gets the one that is still closing.
- Its place is told after `move` and `resize`, not `moved`: Win+Shift+arrow and snapping move a window without that.
- On a scaled screen Windows gives a pixel or two more than asked. The place is kept as asked, or the window grows each time it opens.
- While any is open the Workstation's page is not throttled (`setBackgroundThrottling`): minimised, it would slow them down.
- "Is a dialog open" is `dialogOpen()`, never a query for `.scrim` or `aria-modal`: one that stands on another screen and waits for nothing must not block Ctrl+N or the Stream Deck.
- Copying goes through `window.shell.copy`: the page's own clipboard refuses while a popup in another window has the focus.
- What a popup opens in the Workstation calls `bringHome()`: a minimised Workstation comes back, without the keyboard.
- While the app quits, a popup is not asked to close (`setQuitting`): the quit may be called off.
- `scripts/release.ps1` closes the window titled exactly "Hermes Workstation". `CloseMainWindow` takes whichever is in front, which may be a popup.
- A message (`hw:toast`) shows in the window that has the keyboard; text and spelling menus in the one that was clicked (`float` in their payload).
- A window that is fully covered by another stops drawing. That is Windows and Chromium, not a fault: check what lies on top before looking for one.

## Boundary

- The new window has no preload and is no app window: `fromMainWindow` and `isAppWindow` refuse it. Everything it asks for is asked by the Workstation's page.
- Only the Workstation's own page opens one, only as `about:blank`, only under a name of the form `hw-float:...`, at most 16. It cannot navigate; a link in it opens in the default browser.
- `guestPage` lets the Workstation's page reach a page inside its popup windows. No other window can.
- The edge of a popup in a window of its own (`rim` in `ui/frame.ts`, set as `--rim-top` and `--rim-far` on its body, revision 121). Windows' border lies over the page's first row (two rows from 150 %), so a border drawn at 0 is hidden at the top only; and on a scaled screen the page ends up to a pixel past the window, right and below. Measured on screens at 100, 125 and 150 %. The native border is not coloured instead: third-party desktop theming utilities may override it, and Electron's `setAccentColor` does nothing on a window without a title bar.
