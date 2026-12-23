# Live probing and visual audits (part 3 of 3)

Continues `probing.md`. Sections here: Synthetic interactions; DOM, clip and tooltip audits; Probing rules; Clean up; Artifact checks on Windows.

## Synthetic interactions

- **Drag and drop:** `dragstart` on the source, wait about 200 ms, `dragover` on the target (the row's handler stops propagation), wait about 200 ms, then `drop`. Use one `new DataTransfer()` for all three. A drop inside a folder opens that folder.
- **Right-click:** `element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX, clientY }))`, then click the `[role=menuitem]` by its label.
- **A drag that ends outside the window** (a tab pulled out): `dragstart` on the tab, wait, then `dragend` with `clientX` negative and `screenX` / `screenY` set to where the new window should appear (a scripted `DataTransfer` reports `dropEffect` `none`, as a drop on nothing does). Run two controls in the same probe: a `dragend` inside the window and a tab of a kind that must not leave, both of which must stay. Report the real mouse drag as not driven.
- **Persistence:** toggle the preference, wait five seconds, restart the development copy, then read the element or `localStorage` back.
- **Orbit the globe:** CDP `Input.dispatchMouseEvent` `mousePressed` (button left, buttons 1) low on the globe canvas (x at 50%, y at 92%, clear of most nodes), about twelve `mouseMoved` steps 25 ms apart to the target offset, then `mouseReleased`; wait 900 ms for the damping to settle before a capture. A sideways drag of 110 px turns it about 30 degrees; a vertical drag of 140 px tilts it. The camera is not saved in the profile, so a restart puts it back.
- **Measure a turn, not just cause one:** a sideways drag of `d` px turns the camera by exactly `360 * d / canvasHeight` degrees once the easing has finished (wait 2.5 s). To prove how fast a background turns against the globe, hide every source and the labels through the window's own controls (the Labels toggle, the rows of the Sources pane; a `localStorage` write followed by a forced restart is lost), turn the camera by the angle that should bring the background back onto itself (the grid repeats every 90 degrees), and compare captures: about 1% of pixels changed means it matched, 4 to 5% means it did not. Put the sources and labels back afterwards.

## DOM, clip and tooltip audits

With the development copy running on port `9333`:

```bash
# 1. Load the audit helper into the renderer page
node scripts/cdp-run.mjs skills/hermes-workstation-shell/scripts/dom-audit.js

# 2. Read-only sweep of tabs, Capabilities and Settings (open Settings first so all subpages are swept)
node scripts/cdp-run.mjs skills/hermes-workstation-shell/scripts/dom-sweep.js

# 3. Clipped controls at the minimum supported window size (1100 x 640)
node scripts/cdp-run.mjs skills/hermes-workstation-shell/scripts/clip-check.js

# 4. Tooltips and keyboard shortcut hints
node scripts/cdp-run.mjs skills/hermes-workstation-shell/scripts/tooltip-audit.js

# Idle cost of the tab in view, and listeners/nodes/heap over rounds of tab switches
node skills/hermes-workstation-shell/scripts/idle-cost.mjs 6
node skills/hermes-workstation-shell/scripts/leak-check.mjs 4 5
```

## Probing rules

- **Scope DOM queries to the active tab panel:** `[role="tabpanel"]:not([hidden])`. Background `<webview>` tabs stay mounted inside `[hidden]` panels, so an unscoped `document.querySelector('webview')` can hit an invisible tab.
- **Inspect real pixels:** after UI or theme changes, capture screenshots across Dark-Warm, Dark-Cool and Light modes (including open modals and dropdowns) and inspect them with `vision_analyze`. DOM checks miss text wrapping, clipped labels and subtle contrast regressions.
- **Check main process logs:** inspect `%APPDATA%\hermes-workstation-os-dev\main.log` (or the packaged `%APPDATA%\hermes-workstation-os\main.log`) after every run for uncaught exceptions, rejected promises or 401 loops.
- **Close debug ports:** never finish a task with port `9333` or `9229` still listening.

## Clean up

- Delete probe sessions the same day: `hermes sessions delete --yes <id>` (strip any `\r` when the ids come from a file loop).
- Clear test preferences from the development profile (`localStorage.removeItem(...)`) so the user's real state is not polluted.
- The packaged app runs from `release/win-unpacked`; `npm run release` closes it, rebuilds and restarts it, and prints one `RELEASED`, `RELEASE FAILED`, `RELEASE WAITING` or `RELEASE ROLLED BACK` line. Re-open it from the user's launcher if the release raced with a manual start.

## Artifact checks on Windows

When using an installed `@electron/asar`, preserve the native member string from `listPackage` for `extractFile` (remove its leading separator only). Normalize slashes only in a comparison copy for filtering. Assert that the filter found at least one renderer bundle before claiming a marker is absent; an empty filter is not negative evidence. Inspect the installed parser when path conventions differ.

- **Drive Kanban end-to-end against a throwaway board (`scripts/kanban-probe.mjs`) and read back SQLite state (`kanban.db`) rather than trusting mocked IPC.** Why: synthetic IPC mocks hide 403/500 backend contracts and file-lock races during board archive.

- **Check `runtime` popout windows (`about:blank` CDP targets) before querying popup selectors, and set `data-focus='true'` when asserting CSS animations.** Why: floating explorer/popup windows live in their own CDP target and unfocused windows pause CSS animations.
