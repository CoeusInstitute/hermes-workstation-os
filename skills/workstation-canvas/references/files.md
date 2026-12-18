# Files and visible delivery

Write deliverables beneath the user's configured project or output folder. Existing repository edits stay within authorized repo scope. Canvas visibility is not file-write authorization.

## Open, default canvas routing, and verify

**Canvas is the default viewer inside Workstation.** When the user generates, attaches, drops, or asks to view a file inside Workstation, open it in a canvas tab (`canvas open 'C:/absolute/path/file.pptx'` immediately, or `MEDIA:C:/absolute/path/file.pptx` / `::preview{file="..."}` at turn end) instead of launching external desktop apps via shell commands. Only open an external OS app if the user explicitly asks to edit in that app or the format has no built-in canvas viewer (legacy OLE `.doc`/`.xls`/`.ppt`, executables, unsupported video codecs).

Delivering opens behind a web/mail/terminal tab instead of stealing focus, and takes the canvas directly over the graph or another file. Re-delivering the same path refreshes its tab and invalidates its hover preview cache unless the editor holds unsaved edits.

| Kind | Native Canvas Viewer & Controls | What `canvas read -t N` / `save` does |
|---|---|---|
| PowerPoint (`.pptx`) | Visual SlideCanvas + Zoom (`-`/`%`/`+`/`Fit`/`100%`, `Ctrl+wheel`), collapsible slide rail + slide search, Outline mode, embedded images, tables, speaker notes, Copy slide/deck | Reads active slide (`[IN VIEW]`), all slide titles/text/tables/notes, `activeSlide`, `totalSlides`; prompt tag shows `(in view, slide X/Y)` |
| Spreadsheets & tables (`.xlsx`, `.csv`, `.tsv`) | Multi-sheet tabs, cell/range selection, inline & formula-bar editing, Copy/Cut/Paste (TSV), Undo/Redo, `+Row`/`+Col`, filter/sort, Save (`.xlsx` preserves styles/untouched sheets; `.csv`/`.tsv` also offer editable `Source` mode) | Reads active sheet (`[IN VIEW]`), sheet names, bounded TSV rows (or live unsaved edits); `canvas save -t N` saves conflict-checked edits |
| Word (`.docx`) | View/Edit mode, Zoom, word count, Find, inline editing of headings/paragraphs/tables, `+Heading`/`+Para`, Undo/Redo, format-preserving Save (keeps styles, headers, embedded images) | Reads structured headings/paragraphs/tables (or live unsaved edits); `canvas save -t N` saves conflict-checked edits |
| Images (`.png`, `.jpg`, `.jfif`, `.webp`, `.gif`, `.svg`, `.bmp`, `.avif`, `.ico`) | Zoom/Fit, Rotate 90°, Copy image pixels | Dimensions (`W x H px`), file size, path; call `vision_analyze` on the path when pixel inspection is needed |
| Video & Audio (`.mp4`, `.webm`, `.mov`, `.mkv`, `.m4v`, `.mp3`, `.wav`, `.m4a`, `.flac`, `.ogg`, `.opus`, `.aac`) | Player with `-10s`/`+10s`, speed (`0.75x`–`2x`), Loop, Space/Arrow shortcuts (video auto-pauses when hidden) | Resolution, duration, file size, path; call `video_analyze` on video path for visual/audio frame understanding |
| PDF (`.pdf`) | Sandboxed PDF viewer with Zoom & Print | Viewer status + file size + path; call `read_file` on the path for full PDF text (or render to PNG for layout audit) |
| HTML (`.html`, `.htm`, `.xhtml`) | Sandboxed live page with Zoom/Print + editable `Source` view | Live DOM text (`page` mode) + supports page look/click/shot/annotate; `canvas save` in Source mode |
| ZIP archives (`.zip`) | Central-directory index (zero extraction), filter, Name/Size sort, Copy list | Entry list, file count, uncompressed total size |
| Markdown, JSON, code, plain text | CodeMirror editor (+ Markdown Preview) | Live editor buffer including unsaved edits; supports `canvas save -t N` |
| Legacy binary (`.doc`, `.xls`, `.ppt`, `.exe`, etc.) | Fallback card with Open in own app (blocked for runnables) | Viewer fallback status |

**Observing files already open in canvas:** Check the `[workstation-ui]` prompt tag first — long file paths are middle-truncated so the filename and extension (`.pptx`, `.xlsx`, `.csv`, `.mp4`, etc.) stay visible, alongside live slide/sheet notes. When the user says "look at this deck / sheet / video / attachment" or refers to a file tab without pasting its path, run `canvas read -t N` on that tab (or `canvas files` for the floating Session files window). Follow with `vision_analyze` / `video_analyze` / `read_file` only when pixels, video frames, or full PDF text are needed beyond what `canvas read` already returns.

After open, `canvas read -t N --max 1500` includes `shown`: active slide/sheet, image/video dimensions, PDF status, page title, editor text, or a failure. A tab existing does not prove its viewer loaded. `canvas shot` requires a painted web/HTML page; PDF/image/slides/sheet/docx/media/editor tabs refuse it with `this tab takes no page actions`. Shot files are transient (newest twenty retained, removed at quit); copy a needed evidence image to the output project before cleanup.

## Preserve edits

- No unsaved edits: use `patch`/file tools on disk. The tab refreshes when the turn ends; opening the path can refresh sooner.
- `unsaved edits`: `canvas read -t N` returns the live buffer (text, CSV/TSV, XLSX, or DOCX). Save with `canvas save -t N` **before** an authorized disk edit so the user's work is preserved.
- File tabs can pop out into their own window (right-click tab -> Move to new window, or drag out) and stay connected to `canvas tabs`, `canvas read`, `canvas save`, `canvas show`, and `canvas close`. Moving a file tab across windows requires saving edits first so no buffer is lost.
- If saving refuses because disk changed too, stop. The user resolves the conflict in the tab. Never overwrite either version silently.
- The editor preserves BOM and original line endings. Do not normalize the user's file as a shortcut.
- Some Hermes credential-file tabs refuse agent reads. Never bypass a refusal with JS or another file-reading route to obtain a secret.

Files do not acquire browser privileges. HTML is sandboxed without Node; page permissions differ from the signed-in browser partition. Native file operations such as Reveal/Open in own app/Copy file/Save a copy are user UI actions, not canvas CLI verbs.

## Session files panel

The right-side session panel displays a floating **Session files** window whenever the active session has user-uploaded files or Hermes-generated deliverables (excluding web sources and read-only lookups; hidden when empty). Do not expect this list to be injected into every prompt. Whenever the user refers to files in the session panel, earlier uploads, or deliverables from this session, run `canvas files` (or `canvas files --json`) on demand to read the exact uploaded and generated paths currently listed for your open conversation. A background session that is not open in the window cannot read another session's files.

Implementation: `src/shared/canvasFiles.ts`, `src/shared/sessionFiles.ts`, `SessionFilesPanel.tsx`, `FileTab.tsx`, `files.ts`, `bridgeHost.ts`.
