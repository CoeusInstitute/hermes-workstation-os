# Auditing the whole window (part 2 of 2)

Continues `audit-sweep.md`. Sections here: Selectors the sweep drives; What the helper reports; Window sizes and light mode; Reconnect and idle cost.

## Selectors the sweep drives

- Sidebar navigation: inside `aside[aria-label=Sessions]`, the rows with `data-nav` (`artifacts`, `project`, `capabilities`, `plugins-group`, and one per plugin tab by its id), the Cron jobs row `[data-cron]`, and the Settings row by its label (or Ctrl+,).
- Settings: root `[data-settings-tab]`, sections `[data-settings-nav="<id>"]`, subpages `[role=tablist] [role=tab]` inside the root. Only `[role=tab]` elements: the list also holds a Reload button.
- Canvas tabs: `main [role=tab]`; the panel in view is the `main [role=tabpanel]` with a width above zero; its sub-tabs by the start of their label.
- Conversation column: `section[aria-label=Context]`; session rows `[data-session]`.
- A conversation beside the right column: `[data-chat-pane="<session id>"]` (pane tabs out of view stay mounted: check `offsetParent`). Above either message field: standing work `[aria-label="Standing work"]` (rows `[data-standing]`, criteria `[data-criterion]`) and waiting messages `[aria-label="Waiting messages"]` (rows `[data-queued]`).
- Session Filter menu: the sidebar button whose `aria-label` starts with `Order, group and filter`; its folds are `[role=menuitem][aria-expanded]` (Order, Group, Status, Project), the values under an open fold are the `[role=menuitem]` without `aria-expanded`. Draggable session rows carry `data-group`.
- Project tab: `[data-project-tab]`, sub-tabs Files and Changes by label; file rows `[role=treeitem]` (name in `.proj-name`), change rows `section[aria-label] .proj-row`.
- Floating surfaces: `[role=dialog]`, `[role=menu]`, `.glass`, `.glass-menu`, `.menu-panel`. The palette opens with CDP `Input.dispatchKeyEvent` (`rawKeyDown`, key `k`, `modifiers: 2`); a session row's menu with a `contextmenu` MouseEvent on the row; the composer's menus by the start of their `aria-label` ("Platform that serves", "Change the model of this session" or "Pick a ... model", "Thinking level"); the context meter in the right column's status block by its `aria-label` starting "Context window".

- **Measure a floating surface as what was added to the set present before the click.** Why: a message's timestamp pill is a `.glass-menu` that is always on screen, and focusing a button raises its tooltip (`.glass-menu.tip-pop`), so "the last float" measured the tooltip instead of the Filter menu and "no floats left" called a closed palette still open. Fix: record the matching elements before opening, measure only the new ones, skip `#hw-tip` and `.tip-pop`, and call a surface closed when the set is back to the one recorded.

## What the helper reports

`window.__audit(elementOrSelector)` (`dom-audit.js`) returns counts with samples: text under 11 px, 11 px text outside `.tool-line`, contrast under 4.5:1 (3:1 for large text), text clipped without an ellipsis, an ellipsis with no `title`, blocks whose last line is under 22% of their width (a few words alone on the last row), controls with no name, controls under 18 px, inputs with no label, horizontal scroll, junk strings (`undefined`, `NaN`, `[object Object]`), error text shown, broken images, duplicate ids.

- Contrast on a glass surface is approximate: alpha is composited over the nearest opaque ancestor, not over what is really behind the pane.
- The error word list also matches content (a skill description containing "fails"). Read the sample before calling something an error or a stuck loader.
- A disabled button's low contrast is expected; say so instead of listing it.
- A widow reported on a line-clamped block counts its hidden lines: "3 lines" under a two-line clamp is not on screen. To choose between `text-wrap` values, set each on the same elements and count the widows under each.
- A slider's own track shows as horizontal scroll, and its dots as small controls: read the sample before listing either.

## Window sizes and light mode

Over the Node inspector read `w.getBounds()` and `w.isMaximized()` first, then `w.setSize(1440, 900)` and `w.setSize(1100, 720)` (the window's minimum is 1100 x 640, set in `src/main/index.ts`), and put the bounds back with `w.setBounds(...)`. At each size record the three column widths and every control whose rectangle leaves the rectangle of an `overflow: hidden` ancestor: that control is cut off or unreachable. Skip ancestors that scroll: a row below the fold of a scrolling list and a tab scrolled out of a tab strip lie outside the rectangle by design. `skills/hermes-workstation-shell/scripts/clip-check.js` does that measurement for the page in view: run it through the repo's `scripts/cdp-run.mjs` at each size with a browser tab, Settings, Capabilities, the graph and the Project tab in view in turn. The controls at the right end of a row (a composer menu button, the dock's expand button, a header's Refresh) are the ones pushed out at the minimum width, and a control wholly outside its column cannot be reached at all.

Light mode: Settings, Appearance, the `Light` button of the segmented control; run the helper on a few pages; click `Dark`; confirm `localStorage['hermes-workstation:v1:appearance']` equals what it was. It is a preference of the development profile only.

## Reconnect and idle cost

- Reconnect: in main, destroy the `Socket` handles from `process._getActiveHandles()` whose `remoteAddress` is `127.0.0.1` (the development copy's own gateway socket, nothing of the gateway's). Poll `[role=alert],[role=status]` every 500 ms for 20 s and report what was shown, in which words, and when the last alert cleared.
- Idle cost: CDP `Performance.enable`, then `Performance.getMetrics` twice, 6 s apart, with each tab in view and the open session idle (this skill's `scripts/idle-cost.mjs` prints the per-second figures). Report `TaskDuration`, `ScriptDuration` and `RecalcStyleCount` per second, plus `Nodes` and `JSHeapUsedSize`. Compare tabs with each other: a script cost that is the same on every tab (13 ms per second was measured on Capabilities, Skills and Toolsets alike) belongs to something the shell always draws, such as an orb's animation loop, and is a finding of its own.
- Leaks: `JSEventListeners` swings by thousands between tabs until a collection, so one raw reading looks like a leak. Call `HeapProfiler.collectGarbage` twice before each reading, run rounds of tab switches and menu open and close between readings, and expect listeners, nodes and heap flat (this skill's `scripts/leak-check.mjs`).
