# File explorer windows

Floating windows over the canvas where the user browses files. The prompt tag has a `file explorer <folder> (...)` line when one is open: "this folder", "these files" and "what I selected" mean that line.

## Commands

| Command | Effect |
|---|---|
| `canvas explorer` (or `state [--max N]`) | Folder, search, rows on screen, full paths of what the user selected, and the state of a proposal |
| `canvas explorer open [folder] [--new]` | Shows a folder in the front window, or in a new one. Without a folder: brings the window up as it is |
| `canvas explorer search <query> [--in <folder>]` | Searches all subfolders in view. Words, `*.pdf`, `ext:pdf,docx`, `type:image`, `size:>10mb`, `modified:7d`, `older:6mo`, `-word`. A type that does not exist is refused with the list of types |
| `canvas explorer select <name>...` | Selects rows that are in the list on screen |
| `canvas explorer propose <file.json>` | Puts changes in the window for the user to apply or decline |

Proposal file: `{ "why": "one sentence", "changes": [{ "kind": "folder", "to": "C:/b" }, { "kind": "move", "from": "C:/a.txt", "to": "C:/b/a.txt" }, { "kind": "trash", "from": "C:/old.txt" }] }`; `copy` takes `from` and `to` like `move`. `to` is the full new path, name included. Lines run in order, so make a folder before moving into it. At most 500 changes and 60 KB.

## Rules

- **Use it to show; use file tools to read.** `search_files` and `read_file` are faster for your own questions. Open the explorer when the user should see the result or choose from it.
- **Propose when the user asks to organize, clean up or rename many files.** Then end the turn and say what waits; `canvas explorer state` later says applied or declined. Do not make the same changes in a terminal while a proposal waits or after the user declined it.
- `node_modules`, `.git` and similar folders are left out of a search. The output says when a search was not complete.
- Search looks at names, dates, types and sizes, not inside files.
- Only the conversation open in the window may move it. Others can read `state`.
- The user can perform these directly in the explorer window: crop (saved as `<name>-cropped` beside the original), resize, rotate and convert pictures; select text in any open file, PDFs too, and right-click for web search or Notes-Vault.
- A note saved from a file has `source_file` in its properties: read that path when asked where a clip came from.
- The user can also, by right-click there: Extract all, Compress to zip, Duplicate, Properties, Change icon, and "More from Windows" (7-Zip, Notepad++ and other programs' rows). Text and icon size are at the bottom of the window. There is no `canvas explorer` verb for any of these: when asked to unpack or zip something, use your own tools, never overwrite, then show the folder with `canvas explorer open`.
- `state` and the prompt tag describe the front explorer window and its active folder tab only. Other windows and tabs may be open, some in windows of their own.
- `file picker waiting for the user` in the tag means a page or program is asking the user for a file. It cannot be answered from here; tell them it is waiting.
- Not possible here: network shares (`\\server`), deleting for good, and any change in Hermes's own folder.
