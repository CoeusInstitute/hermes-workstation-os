# File explorer

Rules for the explorer's floating windows. `AGENTS.md` holds the rules that apply to every change; this file binds the same way for its area. Read it before changing the area, and add to it when a change sets a new rule, size or reason.

Built to replace spawning separate Windows File Explorer windows across daily workflows.

## Parts

| File | Holds |
|---|---|
| `src/shared/explorer.ts` | Types, the search language, sorting, path and name helpers. No disk, no DOM |
| `src/main/fxHelper.ts` | A process of its own (`utilityProcess`): folder listings, search, sizes, drives, thumbnails, the clipboard's file list. Reads only |
| `src/main/fxOps.ts` | Everything that changes a file, and undo |
| `src/main/explorer.ts` | IPC (`fx:*`), the helpers' lives, the thumbnail address `hw-file://thumb/` |
| `src/renderer/explorer/` | `useExplorer.ts` (store), `Explorer.tsx` (windows, sidebar, proposals), `Places.tsx` (menu of a shortcut or drive, the drive card), `ExplorerPane.tsx` (list, views, menus), `ExplorerPreview.tsx`, `CropBox.tsx`, `imageTools.ts`, `explorerBridge.ts` (Hermes) |

## Changing files

- Nothing is overwritten. `shift` looks again right before every rename, because Windows' own replaces silently.
- A copy grows as `<name>.<8 hex>.part` beside its place and takes the real name only when it is whole. What it replaces goes to the Recycle Bin only then, so a stop, a full drive or a drive without a Recycle Bin leaves the old file where it was. The unfinished `.part` is the only thing ever removed for good.
- A move to another drive keeps the original when a program wrote to it meanwhile. Quitting stops running copies and waits for the file in hand.
- Stop acts between files: Windows' copy cannot be broken off inside one.
- Nothing is deleted for good. Delete, the source of a move between drives, and what an undo removes all go to the Recycle Bin.
- Hermes's own folder, and any folder that holds it, is never changed (`guardHome`). Whole drives, the Windows folders and the user folder itself are refused too.
- Network shares (`\\server\...`) are refused, as everywhere in this app (`assertSafeLocalPath`). A mapped drive letter is not refused, but was not tested: this machine has none.
- Every change except a trip to the Recycle Bin can be undone (Ctrl+Z, 50 steps, until the app closes). An undo runs backwards through what was done, and recycles a copy only while it is exactly what was put there: `markOf` takes every name, size and date in it before it gets its name, so an edit made while the rest is still being copied counts. A trip to the Recycle Bin is a step of its own: undoing it says to bring it back from there, instead of quietly undoing the change before it.
- Recycling takes a second click or a second press of Delete (`useTwoClick`, the rule in `AGENTS.md`), and a held key does not count. So does applying a proposal that recycles something, and Discard in the preview.
- A menu acts on what it was opened on (`menu.picked`), never on the selection at the moment of the click: Hermes or a late rename may have changed that.
- A path with a name that ends in a space or a dot is refused (`localPath`): Windows drops both, and would reach its neighbour.
- In a proposal, nothing is recycled once an earlier line has failed.
- A name that is taken asks first, before anything is touched.
- An edited picture is always a new file beside the original: `<name> (edited)`, and a crop `<name>-cropped`, then `-cropped-2` (numbered `-cropped-N`).
- Opening a program, script or shortcut asks in a dialog of main's own.

## Speed

- Native calls stay in the helper, on its main thread: a slow drive or another program's thumbnail extension can hang or crash, and shell calls from a worker thread crashed the process (measured 2026-12-22).
- Three helpers: one for folders and search, two for thumbnails, so a slow thumbnail never holds up a folder. They end when the last explorer window closes.
- Thumbnails are asked for newest first, four at a time, and kept in memory up to 96 MB. Windows answers "still making it" for some files: asked again after 150, 400 and 1,200 ms, then the file's icon stays.
- Only rows on screen are drawn. The list element is held as state (`useBox`), because a list that appears after Home or after a change of view must be watched too.
- No watcher and no open handle. While the window has the focus, the folder on screen is asked for its date every two seconds and read again only when that changed. A file that only grew does not change its folder's date: F5 reads again.
- Measured in the development copy, 2026-12-22: window with drives 87 ms; `System32` (4,831 entries) about 0.2 s from Enter to rows; scrolling at 60 frames a second; 130k entries across a project tree searched in 3.5 s with the first result after 85 ms.

## The preview

- Sized to the file: the panel's width follows the picture's proportions, the window grows by it, and the list keeps its width. Once dragged, that width is kept per window and workspace; double-clicking the bar returns sizing to the file.
- In a window of its own (`docs/areas/popup-windows.md`) the explorer fills it: the panel takes its room from the list, which keeps at least 260 px, and the edges are Windows' own.
- The bar is `EdgeBar` in `ui/DragBar.tsx`: the look of rule 14 for a panel sized in pixels. The window keeps its size while the bar moves.
- While anything here is dragged, `holdPages` (`ui/frame.ts`) lets the pointer pass through every `<webview>`. Without it a drag that crossed a PDF or a web page stopped there: the page took the moves.
- The wheel zooms pictures, video and slides (`ui/Stage.tsx`) where the pointer is. A PDF scrolls with it and zooms with Ctrl.
- A PDF is zoomed by its own viewer only. That viewer fits the page once it has read the whole file and undoes any zoom made before, so the larger the file, the longer a zoom was lost (8.8 s for 147 MB). `file:pdf-ready` asks it, and "Loading PDF" under a centred orb, as in browser tabs (not the loader bar), covers the page until then: never for a password question, a failed load, or longer than two minutes. Our own "100%" beside it was wrong and is gone.
- A PDF waits up to 1.5 s for the thumbnail that sets the panel's width, because it is fitted only once.
- Its right-click menu is for the file (copy it, copy the picture, open, add to chat). Selected text has the window's text menu (`ui/SpellMenu.tsx`), with web search and Notes-Vault; the note names the file (`source_file`). A right-click inside a page with nothing selected reaches the page's `<webview>` as a `contextmenu` event.
- Keys pressed in an explorer window are not the canvas's (`forCanvas` for its pages, `inExplorer` for the rest): Ctrl+R there reloaded the tab behind the window, Ctrl+W closed it. The wheel over a canvas page is not a key: it works whatever has the focus.
- The text menu goes by Chromium's own `canCopy` (`hostMenuPayload`): it is false for a password, whose dots do count as selected.
- It uses the canvas's own viewers (`FileTab` with `quick`), so text, tables and Word files are edited there. `quick` shows a web page as its text: a click in a list never runs a page.
- Unsaved edits hold the panel on their file, and the window does not close over them.
- Each editor saves against the version it loaded itself (`base` in `file:write`). Before revision 117 main kept one version per file, and a look in the preview would have let a canvas tab overwrite newer text.
- A file that is only in the cloud is not downloaded until the user requests it.

## The sidebar

- Shortcuts are one list in user order (`pins`). Desktop, Downloads and the rest are put in once (`seeded`) and are ordinary pins after that: unpinned shortcuts stay out.
- A shortcut dragged in the sidebar carries its own type (`application/x-hw-shortcut-*`), so it is never taken for files dropped on a folder.
- A drive's type and model are read with `DeviceIoControl` on a handle without read access: no administrator, and no sleeping disk is woken. A network drive is not asked anything.

## Hermes

- The prompt tag names the open folder, the search and what is selected (`explorerLine`).
- `canvas explorer` reads the window, opens folders, searches and selects. Only the conversation in the foreground may move it; any session may read it. A window Hermes opens does not take the keyboard: the user may be typing, and Delete or Enter would land on files.
- Hermes changes no file through the explorer. `canvas explorer propose` puts a list in the window; what is applied is that list, checked again, after the user clicks Apply. Never give the bridge a path around that confirmation.

## Stored

`hermes-workstation:v1:explorer` in localStorage: workspaces, pins, saved searches, the last layout with its widths and its frame. Never file names beyond the folders of open tabs, and no listings.

## Not built

Tree view, storage map, duplicate finder, search inside files, network shares, dragging a tab out to split, terminals and custom actions per workspace, bulk rename, bringing files back from the Recycle Bin.

## Tabs, voice and the robot (revision 121)

- A folder tab is a drop target (`FolderTab`, `useDrop`); held 700 ms it opens. A real drag is Windows' own (`startDrag`), so a test in the page proves the drop only: check it with real mouse input, outside Hermes's own folder, which `fxOps` refuses to change.
- `agentWin` in the store is the window Hermes drives, set by `driveExplorer` for everything but `state`, and cleared 8 s after the turn is over.
- Voice: `matchPanels` in `src/shared/voiceControl.ts` (words), `voiceExplorer` in `explorerBridge.ts` (acts). A folder named by voice is found by main (`find-folder`) and opened here; `windows: true` on the action means Windows Explorer. Voice changes no file.
- In a window of its own, which does not grow by the preview, the sidebar gives way when list, preview and sidebar do not all fit.
