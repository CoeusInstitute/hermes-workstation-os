import { ArrowDown, ArrowUp, ChevronRight, Copy, FileText, Folder, FolderOpen, FolderSearch, FolderTree, GitBranch, GitCommitHorizontal, GitPullRequest, History, Loader, MessageSquarePlus, Minus, Pencil, Plus, RotateCw, Search, Sparkles, SquareTerminal, Trash2, Undo2, Upload, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import type { ProjectChanges, ProjectScope } from '../../shared/types'
import { liveStores } from '../chat/panes'
import { useElsewhere } from '../chat/remoteFile'
import { useChat } from '../chat/useChat'
import { useSessions } from '../sessions/useSessions'
import { Menu } from '../ui/Menu'
import { ipcMessage } from '../ui/ipcMessage'
import { useTwoClick } from '../ui/twoClick'
import { FileIcon } from './fileIcon'
import {
  canMove, type ChangeRow, changeGroups, diffLines, flatten, formatSize, formatTime, type Listing, joinPath, letterWord, MAX_ROOTS, parentOf,
  pushRoot, readRoots, referenceFor, remap, renameEnd, tailPath, treeKey, type TreeKey, type TreeRow, within
} from './projectLogic'
import { turnBase } from './projectTurn'
import { openFile, openTerminal, openWeb, useTabs } from './useTabs'
import { hostOf, useHost } from '../ui/host'
import { copyText, fileItems, useRowMenu } from '../ui/rowMenu'

const ROOTS_KEY = 'hermes-workstation:v1:project-roots'
const VIEW_KEY = 'hermes-workstation:v1:project-view'
const SCOPE_KEY = 'hermes-workstation:v1:project-scope'
// Desktop's own request for the agent to ship the work, put in the message field for the user to send (never sent blind).
const SHIP_PROMPT = 'Review the current changes, commit them with a clear conventional-commit message, push the branch, and open a pull request.'
const ICON = { size: 14, strokeWidth: 1.5, className: 'shrink-0' } as const
// A row dragged inside the tree carries its own path under this type; `text/plain` carries the @file: / @folder: reference for the message field.
const MOVE_TYPE = 'application/x-workstation-project-path'

const store = {
  get: (key: string): string | null => { try { return localStorage.getItem(key) } catch { return null } },
  set: (key: string, value: string) => { try { localStorage.setItem(key, value) } catch { /* a blocked store only loses the preference */ } }
}
const toast = (text: string) => window.dispatchEvent(new CustomEvent('hw:toast', { detail: { text } }))

type View = 'files' | 'changes'

export function ProjectTab({ active }: { active: boolean }) {
  const folder = useSessions(s => s.rows.find(r => r.session_id === s.selected)?.cwd) ?? null
  // A conversation on another machine names a folder over there, not the one at that path here.
  const cwd = useElsewhere(s => s.name) ? null : folder
  const [picked, setPicked] = useState<string | null>(null)
  const [view, setView] = useState<View>(() => (store.get(VIEW_KEY) === 'changes' ? 'changes' : 'files'))
  const [recent, setRecent] = useState(() => readRoots(store.get(ROOTS_KEY)))
  const [tick, setTick] = useState(0)
  const chatTabs = useTabs(s => s.tabs.filter(t => t.kind === 'chat').map(t => t.id).join(','))
  const root = picked ?? cwd
  const refresh = () => setTick(t => t + 1)

  // Another conversation brings its own folder; a folder picked here is for the conversation it was picked in.
  useEffect(() => setPicked(null), [cwd])
  useEffect(() => {
    if (!root) return
    const next = pushRoot(readRoots(store.get(ROOTS_KEY)), root)
    store.set(ROOTS_KEY, JSON.stringify(next))
    setRecent(next)
  }, [root])
  // Read again when a turn ends in ANY conversation (the right column's or a pane's: files Hermes wrote there change the list) and
  // when the window comes back: nothing polls. A hidden tab reads when it is shown. Panes come and go, so this follows the tabs.
  useEffect(() => {
    const stops = liveStores().map(s => s.subscribe((state, prev) => { if (prev.turn.busy && !state.turn.busy) setTick(t => t + 1) }))
    return () => { for (const stop of stops) stop() }
  }, [chatTabs, active])
  const host = useHost()
  useEffect(() => { host.addEventListener('focus', refresh); return () => host.removeEventListener('focus', refresh) }, [host])

  const pick = () => { void window.files.pickDirectory().then(dir => { if (dir) setPicked(dir) }).catch(() => {}) }
  const show = (v: View) => { setView(v); store.set(VIEW_KEY, v) }

  return (
    <div className="flex h-full min-h-0 flex-col bg-bg" data-project-tab>
      <div className="flex h-9 shrink-0 items-center gap-1 bg-sb pr-2 shadow-[inset_0_-1px_0_var(--ln-soft)]">
        <div className="flex h-full items-center" role="tablist" aria-label="Project views">
          <button type="button" role="tab" aria-selected={view === 'files'} className="tab gap-1.5" onClick={() => show('files')}><Folder size={13} strokeWidth={1.5} className="shrink-0" /><span>Files</span></button>
          <button type="button" role="tab" aria-selected={view === 'changes'} className="tab gap-1.5" onClick={() => show('changes')}><GitBranch size={13} strokeWidth={1.5} className="shrink-0" /><span>Changes</span></button>
        </div>
        <span className="ml-2 flex min-w-0 flex-1 items-center gap-1.5 text-xs text-tx3" title={root ?? 'This conversation has no working folder'}>
          <FolderOpen size={12} strokeWidth={1.5} className="shrink-0" />
          <span className="num min-w-0 truncate">{root ? tailPath(root) : 'No folder'}</span>
        </span>
        <button type="button" className="icon-btn" aria-label="Change folder" title="Pick another folder to show in this tab. Hermes keeps working in the conversation's folder." onClick={pick}><FolderOpen {...ICON} /></button>
        <Menu bare icon={<History {...ICON} />} title="Recent folders" tip={recent.length ? 'Show a folder you looked at before' : 'No folders to go back to yet: show one first'} align="right" width={420} disabled={!recent.length}>
          {close => (
            <div>
              {recent.slice(0, MAX_ROOTS).map(dir => (
                <button key={dir} type="button" role="menuitem" className="menu-item" aria-current={dir === root} title={dir} onClick={() => { close(); setPicked(dir) }}>
                  <Folder {...ICON} className="shrink-0 text-tx3" /><span className="num min-w-0 flex-1 truncate">{tailPath(dir, 52)}</span>
                </button>
              ))}
            </div>
          )}
        </Menu>
        <button type="button" className="icon-btn" aria-label="Refresh" title="Read this folder's files and changes again" onClick={refresh}><RotateCw {...ICON} /></button>
      </div>
      {root ? (
        <>
          <div hidden={view !== 'files'} className="min-h-0 flex-1 flex-col data-[on=true]:flex" data-on={view === 'files'}><FilesView key={root} root={root} live={active && view === 'files'} tick={tick} /></div>
          <div hidden={view !== 'changes'} className="min-h-0 flex-1 flex-col data-[on=true]:flex" data-on={view === 'changes'}><ChangesView key={root} root={root} live={active && view === 'changes'} tick={tick} /></div>
        </>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <FolderTree size={24} strokeWidth={1.4} className="text-tx3" />
          <p className="max-w-sm text-balance text-sm text-tx3">This conversation has no working folder yet. Pick a folder to see its files and its changes.</p>
          <button type="button" className="btn" onClick={pick}><FolderOpen {...ICON} />Change folder</button>
        </div>
      )}
    </div>
  )
}

function FilesView({ root, live, tick }: { root: string; live: boolean; tick: number }) {
  const [listings, setListings] = useState<Record<string, Listing>>({})
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
  const [filter, setFilter] = useState('')
  const [cursor, setCursor] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [dropOn, setDropOn] = useState<string | null>(null)
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null)
  const two = useTwoClick()
  const box = useRef<HTMLDivElement>(null)
  const dragging = useRef<string | null>(null)
  // The row to give the focus to once the tree has been read again (after a rename, a move or a delete).
  const want = useRef<string | null>(null)

  // A late answer for a folder that a newer read has already replaced is dropped (a refresh and the reload after a rename can cross).
  const asked = useRef(new Map<string, number>())
  const load = useCallback(async (dir: string) => {
    const mine = (asked.current.get(dir) ?? 0) + 1
    asked.current.set(dir, mine)
    const fresh = () => asked.current.get(dir) === mine
    try { const l = await window.project.list(dir); if (fresh()) setListings(s => ({ ...s, [dir]: l })) }
    catch (e) { if (fresh()) setListings(s => ({ ...s, [dir]: { entries: [], total: 0, capped: false, error: ipcMessage(e) } })) }
  }, [])
  // The root and every folder that is open are read again whenever the tab is shown, refreshed or the window returns.
  const openRef = useRef(open)
  openRef.current = open
  useEffect(() => { if (live) for (const dir of [root, ...openRef.current]) void load(dir) }, [live, root, tick, load])

  const rows = useMemo(() => flatten(root, listings, open, filter), [root, listings, open, filter])
  const first = rows.find(r => r.kind === 'entry')?.path ?? null
  const toggle = (path: string, to: boolean) => {
    setOpen(s => { const n = new Set(s); if (to) n.add(path); else n.delete(path); return n })
    if (to && !listings[path]) void load(path)
  }
  // Nothing is shown before main says it worked: the folders a change touched are read again, success or not.
  const edit = async (action: () => Promise<unknown>, dirs: string[], then?: () => void) => {
    setNote(null)
    try { await action(); then?.() } catch (e) { setNote({ text: ipcMessage(e), bad: true }) }
    await Promise.all([...new Set(dirs)].map(load))
  }
  useEffect(() => {
    const path = want.current
    if (!path) return
    const doc = hostOf(box.current).document, at = doc.activeElement
    const el = box.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)
    if (!el) return
    want.current = null
    // Only when the focus is still in the tree: never take it from a field the user has moved to.
    if (!at || at === doc.body || box.current?.contains(at)) el.focus()
  }, [rows, renaming])

  const rename = (row: TreeRow, name: string | null) => {
    setRenaming(null)
    want.current = row.path
    if (!name || name === row.name) return
    const parent = parentOf(row.path, root)
    const to = joinPath(parent, name)
    const moved = [...open].filter(p => within(p, row.path)).map(p => remap(p, row.path, to))
    void edit(() => window.project.rename(root, row.path, name), [parent, ...moved], () => {
      setOpen(s => new Set([...s].map(p => remap(p, row.path, to))))
      setCursor(to); want.current = to
    })
  }
  const recycle = (row: TreeRow) => {
    const list = rows.filter(r => r.kind === 'entry')
    const at = list.findIndex(r => r.path === row.path)
    const next = (list[at + 1] && !within(list[at + 1].path, row.path) ? list[at + 1] : list[at - 1])?.path ?? null
    void edit(() => window.project.trash(root, row.path), [parentOf(row.path, root)], () => {
      setOpen(s => new Set([...s].filter(p => !within(p, row.path))))
      setCursor(next); want.current = next
    })
  }
  const askRecycle = (row: TreeRow) => { if (two.confirm(`recycle:${row.path}`)) recycle(row) }

  const over = (e: React.DragEvent, dir: string) => {
    const from = dragging.current
    if (!from) return
    e.stopPropagation()
    if (!canMove(from, dir, root)) { setDropOn(null); return }
    e.preventDefault(); e.dataTransfer.dropEffect = 'move'
    setDropOn(dir)
  }
  const drop = (e: React.DragEvent, dir: string) => {
    const from = dragging.current
    if (!from) return
    e.preventDefault(); e.stopPropagation()
    dragging.current = null; setDropOn(null)
    if (!canMove(from, dir, root)) return
    const to = joinPath(dir, from.slice(Math.max(from.lastIndexOf('/'), from.lastIndexOf('\\')) + 1))
    const moved = [...open].filter(p => within(p, from)).map(p => remap(p, from, to))
    void edit(() => window.project.move(root, from, dir), [parentOf(from, root), dir, ...moved], () => {
      setOpen(s => { const n = new Set([...s].map(p => remap(p, from, to))); if (dir !== root) n.add(dir); return n })
      setCursor(to); want.current = to
    })
  }

  const keys = (e: React.KeyboardEvent) => {
    // Keys of a button inside a row are the button's; only the row itself walks the tree.
    if (!(e.target as HTMLElement).hasAttribute('data-row')) return
    if (e.key === 'F2' || e.key === 'Delete') {
      const row = rows.find(r => r.kind === 'entry' && r.path === (cursor ?? first))
      if (!row) return
      e.preventDefault()
      if (e.key === 'F2') setRenaming(row.path); else askRecycle(row)
      return
    }
    if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'Home', 'End'].includes(e.key)) return
    const act = treeKey(rows, cursor ?? first, e.key as TreeKey)
    if (!act) return
    e.preventDefault()
    if (act.cursor) { setCursor(act.cursor); box.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(act.cursor)}"]`)?.focus() }
    if (act.open) toggle(act.open, true)
    if (act.close) toggle(act.close, false)
    if (act.file) openFile(act.file)
  }

  const rootList = listings[root]
  const actions = useRowMenu()
  const onMenu = (e: React.MouseEvent, row: TreeRow) => { setCursor(row.path); actions.open(e, row.name, referenceFor(row.path, row.dir), [...fileItems(row.path, row.dir), row.dir && { icon: SquareTerminal, label: 'Terminal here', on: () => openTerminal(row.path) }, 'line', { icon: Pencil, label: 'Rename', hint: 'F2', on: () => setRenaming(row.path) }, { icon: Trash2, label: 'Move to Recycle Bin', hint: 'Del', sure: 'Click again to recycle it', on: () => recycle(row) }]) }
  return (
    <>
      <div className="shrink-0 px-3 py-2">
        <label className="relative block">
          <Search size={13} strokeWidth={1.5} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-tx3" />
          <input className="input !py-1 !pl-8 text-sm" aria-label="Filter files" title="Narrow the list to names that match. It searches only the folders you have opened." placeholder="Filter the loaded files" value={filter} onChange={e => setFilter(e.target.value)} />
        </label>
      </div>
      <div ref={box} role="tree" aria-label="Files" className="proj-tree min-h-0 flex-1 overflow-y-auto pb-2" data-drop={dropOn === root} onKeyDown={keys}
        onDragOver={e => over(e, root)} onDrop={e => drop(e, root)} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropOn(null) }}>
        {!rootList ? <p className="px-3 py-2 text-xs text-tx3">Reading the folder…</p> : null}
        {rootList && !rootList.error && !rootList.entries.length ? <p className="px-3 py-2 text-xs text-tx3">This folder is empty.</p> : null}
        {rows.map(row => row.kind === 'note' ? (
          <p key={row.path} className="py-0.5 pr-3 text-xs text-tx3" style={{ paddingLeft: 38 + row.depth * 14 }}>{row.text}</p>
        ) : (
          <div key={row.path} role="treeitem" data-row data-path={row.path} data-cur={(cursor ?? first) === row.path} data-dim={row.dim} aria-level={row.depth + 1}
            data-edit={renaming === row.path} data-armed={two.armed === `recycle:${row.path}`} data-drop={row.dir && dropOn === row.path}
            aria-expanded={row.dir ? row.open : undefined} aria-selected={(cursor ?? first) === row.path} tabIndex={(cursor ?? first) === row.path ? 0 : -1}
            className="proj-row" style={{ paddingLeft: 8 + row.depth * 14 }} title={row.path}
            draggable={renaming !== row.path}
            onDragStart={e => {
              dragging.current = row.path
              e.dataTransfer.effectAllowed = 'copyMove'
              e.dataTransfer.setData('text/plain', referenceFor(row.path, row.dir))
              e.dataTransfer.setData(MOVE_TYPE, row.path)
            }}
            onDragEnd={() => { dragging.current = null; setDropOn(null) }}
            onDragOver={e => over(e, row.dir ? row.path : parentOf(row.path, root))} onDrop={e => drop(e, row.dir ? row.path : parentOf(row.path, root))}
            onFocus={e => { if (e.target === e.currentTarget) setCursor(row.path) }}
            onContextMenu={e => { if (renaming !== row.path) onMenu(e, row) }}
            onClick={() => { setCursor(row.path); if (row.dir) toggle(row.path, !row.open); else openFile(row.path) }}>
            {row.dir ? <ChevronRight size={12} strokeWidth={1.5} className={`shrink-0 text-tx3 transition-transform ${row.open ? 'rotate-90' : ''}`} /> : <span className="w-3 shrink-0" />}
            {row.dir ? (row.open ? <FolderOpen {...ICON} className="shrink-0 text-tx3" /> : <Folder {...ICON} className="shrink-0 text-tx3" />) : <FileIcon path={row.path} size={14} />}
            {renaming === row.path ? <RenameField name={row.name} dir={row.dir} onDone={name => rename(row, name)} /> : <span className="proj-name">{row.name}</span>}
            <span className="proj-meta num"><span>{row.dir ? '' : formatSize(row.size)}</span><span className="w-16 text-right">{formatTime(row.mtimeMs)}</span></span>
            <span className="proj-acts" onClick={e => e.stopPropagation()}>
              <button type="button" className="icon-btn !h-6 !w-6" aria-label={`Add ${row.name} to chat`} title={`Put a reference to this ${row.dir ? 'folder' : 'file'} in the message field. It is not sent.`}
                onClick={() => window.dispatchEvent(new CustomEvent('hw:compose', { detail: referenceFor(row.path, row.dir) }))}><MessageSquarePlus {...ICON} /></button>
              <button type="button" className="icon-btn !h-6 !w-6" aria-label={`Reveal ${row.name} in Explorer`} title={`Show this ${row.dir ? 'folder' : 'file'} in Explorer`}
                onClick={() => { void window.files.reveal(row.path).catch(() => {}) }}><FolderSearch {...ICON} /></button>
              <button type="button" className="icon-btn !h-6 !w-6" aria-label={`Copy the path of ${row.name}`} title={`Copy this ${row.dir ? 'folder' : 'file'}'s path`}
                onClick={() => { void window.shell.copy(row.path).then(ok => { if (ok) toast('Path copied') }) }}><Copy {...ICON} /></button>
              <button type="button" className="icon-btn !h-6 !w-6" aria-label={`Rename ${row.name}`} title={`Rename this ${row.dir ? 'folder' : 'file'} (F2)`} onClick={() => setRenaming(row.path)}><Pencil {...ICON} /></button>
              <button type="button" className={`icon-btn !h-6 ${two.armed === `recycle:${row.path}` ? '!w-auto max-w-56 gap-1 bg-rks px-1.5 text-rk' : '!w-6'}`}
                aria-label={two.armed === `recycle:${row.path}` ? `Confirm: recycle ${row.name}` : `Recycle ${row.name}`} title={two.armed === `recycle:${row.path}` ? 'Click again to move it to the Recycle Bin. You can put it back from there.' : `Move this ${row.dir ? 'folder and what it holds' : 'file'} to the Recycle Bin, where you can put it back. Takes a second click. (Delete)`} onClick={() => askRecycle(row)}>
                <Trash2 {...ICON} />{two.armed === `recycle:${row.path}` ? <span className="min-w-0 truncate text-xs">Recycle {row.name}?</span> : null}
              </button>
            </span>
          </div>
        ))}
      </div>
      {actions.menu}
      {note ? <p role={note.bad ? 'alert' : 'status'} className={`max-h-24 shrink-0 overflow-y-auto whitespace-pre-wrap break-words px-3 py-1 text-xs ${note.bad ? 'text-rk' : 'text-tx3'}`}>{note.text}</p> : null}
    </>
  )
}

/** The name of a row as a field: a file's name without its extension is selected. Enter renames, Escape or leaving it keeps the name. */
function RenameField({ name, dir, onDone }: { name: string; dir: boolean; onDone: (name: string | null) => void }) {
  const field = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => { field.current?.focus(); field.current?.setSelectionRange(0, renameEnd(name, dir)) }, [name, dir])
  const finish = (value: string | null) => { if (!done.current) { done.current = true; onDone(value) } }
  return (
    <input ref={field} className="input !h-5 min-w-0 flex-1 !py-0" style={{ font: 'inherit' }} defaultValue={name} spellCheck={false} aria-label={`New name for ${name}`} title="Type the new name. Enter renames it, Esc keeps the old name."
      onClick={e => e.stopPropagation()} onBlur={() => finish(null)}
      onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); finish(e.currentTarget.value) } else if (e.key === 'Escape') { e.preventDefault(); finish(null) } }} />
  )
}

const SCOPES: Array<{ id: ProjectScope; label: string; hint: string }> = [
  { id: 'uncommitted', label: 'Uncommitted', hint: 'Show what is staged, changed or new in the working tree' },
  { id: 'lastTurn', label: 'Last turn', hint: 'Show everything that changed since the latest turn began, committed or not' },
  { id: 'branch', label: 'Branch', hint: 'Show the commits on this branch since it left its base branch' }
]
const letterClass = (letter: string) => (letter === 'A' || letter === 'U' ? 'text-ps' : letter === 'D' || letter === '!' ? 'text-rk' : 'text-tx2')

// Unsent commit messages by folder: the Changes view is remounted on every change of folder.
const useDrafts = create<Record<string, string>>(() => ({}))

function ChangesView({ root, live, tick }: { root: string; live: boolean; tick: number }) {
  const [scope, setScope] = useState<ProjectScope>(() => { const s = store.get(SCOPE_KEY); return s === 'lastTurn' || s === 'branch' ? s : 'uncommitted' })
  const [shown, setShown] = useState<{ scope: ProjectScope; result: ProjectChanges } | null>(null)
  const [open, setOpen] = useState<Record<string, boolean>>({})
  const [extra, setExtra] = useState<Record<string, { text: string; note: string }>>({})
  const message = useDrafts(s => s[root] ?? '')
  const setMessage = (text: string) => useDrafts.setState({ [root]: text })
  const typed = () => useDrafts.getState()[root] ?? '' // the box as it is now, also after a remount
  const [working, setWorking] = useState(false)
  const [writing, setWriting] = useState(false)
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null)
  const [noPr, setNoPr] = useState(false)
  const two = useTwoClick()
  const seq = useRef(0)
  const writeSeq = useRef(0)
  const asked = useRef(new Set<string>())

  const read = useCallback(async () => {
    const token = (seq.current += 1)
    let result: ProjectChanges
    try { result = await window.project.status(root, scope, scope === 'lastTurn' ? turnBase(root) : undefined) } catch (e) { result = { repo: false, error: ipcMessage(e), none: false } }
    if (token !== seq.current) return
    asked.current.clear()
    setExtra({})
    setShown({ scope, result })
  }, [root, scope])
  useEffect(() => { if (live) void read() }, [live, read, tick])

  const repo = shown?.result.repo ? shown.result : null
  const groups = useMemo(() => (repo && shown ? changeGroups(repo.entries, shown.scope, repo.staged, repo.changes) : []), [repo, shown])
  useEffect(() => { setNoPr(false) }, [repo?.branch])
  // An untracked file has no diff in git's list: read its all-added diff when its row is opened.
  useEffect(() => {
    for (const g of groups) for (const r of g.rows) {
      if (r.group !== 'untracked' || !open[r.key] || asked.current.has(r.path) || r.path.endsWith('/')) continue
      asked.current.add(r.path)
      window.project.untrackedDiff(root, r.path).then(out => setExtra(s => ({ ...s, [r.path]: out })), e => setExtra(s => ({ ...s, [r.path]: { text: '', note: ipcMessage(e) } })))
    }
  }, [groups, open, root])

  const pickScope = (s: ProjectScope) => { setScope(s); store.set(SCOPE_KEY, s) }
  const run = async (done: string, fn: () => Promise<unknown>, after?: () => void) => {
    setWorking(true); setNote(null)
    try { const out = await fn(); setNote({ text: typeof out === 'string' && out ? out : done, bad: false }); after?.() } catch (e) { setNote({ text: ipcMessage(e), bad: true }) }
    setWorking(false)
    void read()
  }

  const staged = groups.find(g => g.id === 'staged')?.rows.length ?? 0
  const editable = Boolean(repo && !repo.locked && shown?.scope === 'uncommitted')
  const reason = staged === 0 ? 'Nothing is staged yet: stage a file first.' : !message.trim() ? 'Write a commit message.' : ''
  const commit = () => { if (!reason && !working) void run('Committed', () => window.project.commit(root, message), () => { if (typed() === message) setMessage('') }) }
  // Hermes's model writes it from the staged diff (main builds the diff); the box is filled, never committed. Cancel stops waiting: the answer is dropped.
  const write = () => {
    if (message.trim() && !two.confirm('write-message')) return
    const token = (writeSeq.current += 1)
    setWriting(true); setNote(null)
    window.project.message(root, message, useChat.getState().sessionId ?? null).then(
      text => { if (token === writeSeq.current && typed() === message) setMessage(text) },
      e => { if (token === writeSeq.current) setNote({ text: ipcMessage(e), bad: true }) }
    ).finally(() => { if (token === writeSeq.current) setWriting(false) })
  }
  const stopWriting = () => { writeSeq.current += 1; setWriting(false) }
  const canPush = Boolean(repo && repo.branch && repo.head && (repo.ahead > 0 || !repo.upstream))
  const pushWhy = !repo ? '' : !repo.branch ? 'Push needs a branch: this checkout is detached.' : !repo.head ? 'Commit something first.' : repo.ahead === 0 && repo.upstream ? 'Nothing to push: the branch is up to date.' : ''
  const absolute = (path: string) => joinPath(repo?.root ?? root, path.replace(/\/$/, '').replace(/\//g, (repo?.root ?? root).includes('\\') ? '\\' : '/'))

  const pullRequest = () => void run('', async () => {
    const found = await window.project.pr(root, false)
    if (found.url) { openWeb(found.url); return 'Opened the pull request in a browser tab.' }
    setNoPr(true)
    return 'This branch has no pull request yet.'
  })
  const createPullRequest = () => {
    if (!two.confirm('pr-create')) return
    void run('', async () => {
      const made = await window.project.pr(root, true)
      setNoPr(false)
      if (made.url) { openWeb(made.url); return 'Pull request created and opened in a browser tab.' }
      return 'Pull request created.'
    })
  }

  const discardAll = (group: 'changes' | 'untracked', paths: string[]) => {
    const id = `discard-all:${group}`
    const armed = two.armed === id
    const n = paths.length
    return (
      <button type="button" className={`btn btn-quiet !h-6 !px-1.5 text-xs ${armed ? 'bg-rks text-rk' : ''}`} disabled={working}
        title={armed ? `Click again to ${group === 'untracked' ? 'delete these new files and folders' : 'throw these changes away'}. It cannot be brought back.` : `${group === 'untracked' ? 'Delete every new file and folder listed here' : 'Throw away the changes in every file listed here'}. This cannot be undone, and staged files are not touched. Takes a second click.`}
        onClick={() => { if (two.confirm(id)) void run('', async () => { const done = await window.project.discardAll(root, group, paths); return `Discarded ${done} ${done === 1 ? 'file' : 'files'}.` }) }}>
        {armed ? `Discard ${n} ${n === 1 ? 'file' : 'files'}?` : 'Discard all'}
      </button>
    )
  }

  const actions = useRowMenu()
  const onMenu = (e: React.MouseEvent, r: ChangeRow) => {
    const path = absolute(r.path), dir = r.path.endsWith('/')
    actions.open(e, r.name, referenceFor(path, dir), [
      editable && r.group === 'staged' && { icon: Minus, label: 'Unstage', off: working, on: () => run('Unstaged', () => window.project.unstage(root, r.path)) },
      editable && r.group !== 'staged' && { icon: Plus, label: 'Stage', off: working, on: () => run('Staged', () => window.project.stage(root, r.path)) },
      editable && r.group !== 'staged' && { icon: Undo2, label: 'Discard changes', off: working, sure: 'Click again: cannot be undone', on: () => run('Discarded', () => window.project.discard(root, r.path)) },
      editable && 'line',
      ...(r.letter === 'D' ? [{ icon: Copy, label: 'Copy path', on: () => copyText(path, 'Path copied') }] : fileItems(path, dir)),
      Boolean(r.section) && { icon: FileText, label: 'Copy the changes', on: () => copyText(diffLines(r.section!).lines.map(l => l.text).join('\n')) }
    ])
  }
  const row = (r: ChangeRow) => {
    const isOpen = Boolean(open[r.key])
    const armed = two.armed === `discard:${r.key}`
    const sec = r.group === 'untracked' ? extra[r.path] : undefined
    const diff = r.section ? diffLines(r.section) : null
    return (
      <div key={r.key}>
        <div className="proj-row" data-open={isOpen} data-armed={armed} onContextMenu={e => onMenu(e, r)}>
          <button type="button" className="proj-main" aria-expanded={isOpen} title={`${letterWord(r.letter)}: ${r.from ? `${r.from} → ` : ''}${r.path}`} onClick={() => setOpen(s => ({ ...s, [r.key]: !isOpen }))}>
            <ChevronRight size={12} strokeWidth={1.5} className={`shrink-0 text-tx3 transition-transform ${isOpen ? 'rotate-90' : ''}`} />
            <span className={`num w-3 shrink-0 text-center ${letterClass(r.letter)}`}>{r.letter}</span>
            <span className="proj-name !flex-none max-w-[65%]">{r.name}</span>
            <span className="proj-name text-xs text-tx3">{r.from ? `← ${r.from}` : r.where}</span>
          </button>
          <span className="proj-meta num">
            {r.binary ? <span>binary</span> : r.added !== null || r.removed !== null ? <><span className="text-ps">+{r.added ?? 0}</span><span className="text-rk">−{r.removed ?? 0}</span></> : null}
          </span>
          <span className="proj-acts">
            {r.letter !== 'D' && !r.path.endsWith('/') ? <button type="button" className="icon-btn !h-6 !w-6" aria-label={`Open ${r.name} in the canvas`} title="Open this file in a canvas tab" onClick={() => openFile(absolute(r.path))}><FileText {...ICON} /></button> : null}
            {editable && r.group === 'staged' ? <button type="button" className="icon-btn !h-6 !w-6" disabled={working} aria-label={`Unstage ${r.name}`} title="Take this file out of the next commit. Its changes stay in the file." onClick={() => void run('Unstaged', () => window.project.unstage(root, r.path))}><Minus {...ICON} /></button> : null}
            {editable && r.group !== 'staged' ? <button type="button" className="icon-btn !h-6 !w-6" disabled={working} aria-label={`Stage ${r.name}`} title="Add this file to the next commit" onClick={() => void run('Staged', () => window.project.stage(root, r.path))}><Plus {...ICON} /></button> : null}
            {editable && r.group !== 'staged' ? (
              <button type="button" className={`icon-btn !h-6 ${armed ? '!w-auto gap-1 bg-rks px-1.5 text-rk' : '!w-6'}`} disabled={working}
                aria-label={armed ? `Confirm: discard ${r.name}` : `Discard changes to ${r.name}`}
                title={armed ? `Click again to ${r.group === 'untracked' ? 'delete this new file' : 'throw these changes away'}. It cannot be brought back.` : r.group === 'untracked' ? 'Delete this new file. This cannot be undone. Takes a second click.' : 'Throw away the changes in this file. This cannot be undone. Takes a second click.'}
                onClick={() => { if (two.confirm(`discard:${r.key}`)) void run('Discarded', () => window.project.discard(root, r.path)) }}>
                <Undo2 {...ICON} />{armed ? <span className="text-xs">Discard?</span> : null}
              </button>
            ) : null}
          </span>
        </div>
        {isOpen ? (
          <div className="proj-diff" role="region" aria-label={`Changes in ${r.name}`}>
            {(diff?.lines.length ? diff.lines : sec ? diffLines(sec.text).lines : []).map((l, i) => <div key={i} data-k={l.kind}>{l.text || ' '}</div>)}
            {diff?.more ? <div data-k="hunk">{diff.more} more lines are not shown</div> : null}
            {!diff?.lines.length && !(sec && diffLines(sec.text).lines.length)
              ? <div data-k="hunk">{r.binary ? 'A binary file: there are no lines to show.' : r.group === 'untracked' ? (r.path.endsWith('/') ? 'A new folder. Stage it to see its files one by one.' : sec ? sec.note || 'Nothing to show for this file.' : 'Reading…') : r.conflict ? 'Both sides changed this file: resolve it in the file.' : 'No line changes: a rename, a mode change or an empty file.'}</div> : null}
          </div>
        ) : null}
      </div>
    )
  }

  let body: React.ReactNode
  if (!shown) body = <p className="px-3 py-2 text-xs text-tx3">Reading the changes…</p>
  else if (!shown.result.repo) body = <p className="px-3 py-2 text-xs text-tx3">{shown.result.none ? 'This folder is not in a git repository, so there are no changes to show.' : shown.result.error}</p>
  else if (!groups.length) body = <p className="px-3 py-2 text-xs text-tx3">{repo?.note || (shown.scope === 'uncommitted' ? 'No changes: the working tree is clean.' : 'No changes to show here.')}</p>
  else body = groups.map(g => (
    <section key={g.id} aria-label={g.title}>
      <div className="flex items-center gap-2 px-3 pb-0.5 pt-2 text-xs text-tx3">
        <span>{g.title}</span><span className="num">{g.rows.length}</span><span className="flex-1" />
        {editable && g.id === 'staged' ? <button type="button" className="btn btn-quiet !h-6 !px-1.5 text-xs" disabled={working} title="Take every staged file out of the next commit. Their changes stay in the files." onClick={() => void run('Unstaged everything', () => window.project.unstage(root, null))}>Unstage all</button> : null}
        {editable && g.id === 'changes' ? <button type="button" className="btn btn-quiet !h-6 !px-1.5 text-xs" disabled={working} title="Add every changed and new file to the next commit" onClick={() => void run('Staged everything', () => window.project.stage(root, null))}>Stage all</button> : null}
        {editable && (g.id === 'changes' || g.id === 'untracked') && g.rows.some(r => !r.conflict) ? discardAll(g.id, g.rows.filter(r => !r.conflict).map(r => r.path)) : null}
      </div>
      {g.rows.map(row)}
    </section>
  ))

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-xs text-tx3">
        {repo ? (
          <>
            <span className="flex min-w-0 items-center gap-1.5 text-tx2" title="The branch checked out in this folder"><GitBranch size={12} strokeWidth={1.5} className="shrink-0" /><span className="truncate">{repo.branch ?? 'detached HEAD'}</span></span>
            {repo.ahead ? <span className="num flex items-center gap-0.5" title={`${repo.ahead} ${repo.ahead === 1 ? 'commit is' : 'commits are'} not pushed to ${repo.upstream ?? 'its upstream'} yet`}><ArrowUp size={12} strokeWidth={1.5} />{repo.ahead}</span> : null}
            {repo.behind ? <span className="num flex items-center gap-0.5" title={`${repo.behind} ${repo.behind === 1 ? 'commit is' : 'commits are'} on ${repo.upstream ?? 'its upstream'} and not in this folder`}><ArrowDown size={12} strokeWidth={1.5} />{repo.behind}</span> : null}
          </>
        ) : null}
        <span className="flex-1" />
        <div className="segmented" role="group" aria-label="What to compare">
          {SCOPES.map(s => <button key={s.id} type="button" aria-pressed={scope === s.id} title={s.hint} onClick={() => pickScope(s.id)}>{s.label}</button>)}
        </div>
      </div>
      {repo?.locked ? <p className="px-3 pb-1 text-xs text-tx3">This repository is inside Hermes's own folder, or holds it, so it is read only here.</p> : null}
      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {actions.menu}
        {body}
        {repo?.note && groups.length ? <p role="alert" className="px-3 py-1 text-xs text-rk">{repo.note}</p> : null}
        {repo?.more ? <p className="px-3 py-1 text-xs text-tx3">{repo.more} more files are not listed.</p> : null}
        {repo?.cut ? <p className="px-3 py-1 text-xs text-tx3">A diff over 400 KB was cut: files after the cut show no line counts.</p> : null}
      </div>
      {note ? <p role={note.bad ? 'alert' : 'status'} className={`max-h-24 shrink-0 overflow-y-auto whitespace-pre-wrap break-words px-3 py-1 text-xs ${note.bad ? 'text-rk' : 'text-tx3'}`}>{note.text}</p> : null}
      {repo && shown?.scope !== 'uncommitted' ? <p className="shrink-0 px-3 py-2 text-xs text-tx3 shadow-[inset_0_1px_0_var(--ln-soft)]">Read-only view: staging, discarding and committing apply to Uncommitted.</p> : null}
      {editable ? (
        <div className="shrink-0 space-y-2 p-3 shadow-[inset_0_1px_0_var(--ln-soft)]">
          <textarea className="input text-sm" rows={2} disabled={writing} aria-label="Commit message" placeholder="Commit message (Ctrl+Enter commits)" value={message} onChange={e => setMessage(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commit() } }} />
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn" disabled={Boolean(reason) || working || writing} title={reason || 'Commit the staged files with the message above. It stays on this computer until you push. (Ctrl+Enter)'} onClick={commit}><GitCommitHorizontal {...ICON} />Commit</button>
            {writing ? (
              <>
                <button type="button" className="btn btn-quiet" disabled title="Hermes is writing the message"><Loader {...ICON} className="shrink-0 animate-spin" />Writing…</button>
                <button type="button" className="btn btn-quiet" title="Stop waiting for the message. Hermes may still finish it, but it is not used." onClick={stopWriting}><X {...ICON} />Cancel</button>
              </>
            ) : (
              <button type="button" className={`btn ${two.armed === 'write-message' ? 'bg-rks text-rk' : 'btn-quiet'}`} disabled={staged === 0 || working}
                title={staged === 0 ? 'Nothing is staged yet: stage a file first' : two.armed === 'write-message' ? 'Click again to replace the text you typed with a new message. Nothing is committed.' : `Write a commit message from the staged changes. The diff is sent to Hermes's model, and nothing is committed.${message.trim() ? ' It replaces what you typed, so it takes a second click.' : ''}`} onClick={write}>
                <Sparkles {...ICON} />{two.armed === 'write-message' ? 'Replace the text?' : 'Write message'}
              </button>
            )}
            <button type="button" className="btn btn-quiet" disabled={!canPush || working} title={pushWhy || (repo?.upstream ? `Send your commits to ${repo.upstream}` : 'Send this branch to origin and track it there. It is new on the remote.')} onClick={() => void run('Pushed', () => window.project.push(root))}><Upload {...ICON} />Push{repo?.ahead ? ` ${repo.ahead}` : ''}</button>
            {noPr ? (
              <button type="button" className={`btn ${two.armed === 'pr-create' ? 'bg-rks text-rk' : 'btn-quiet'}`} disabled={working} title={two.armed === 'pr-create' ? 'Click again to push this branch and create the pull request on GitHub.' : 'Push this branch and create a pull request on GitHub from its commits. Needs the GitHub CLI. Takes a second click.'} onClick={createPullRequest}><GitPullRequest {...ICON} />{two.armed === 'pr-create' ? 'Push and create?' : 'Create pull request'}</button>
            ) : (
              <button type="button" className="btn btn-quiet" disabled={working || !repo?.branch} title={repo?.branch ? "Open this branch's pull request in a browser tab, if it has one. Needs the GitHub CLI." : 'A detached checkout has no branch, so there is no pull request to open'} onClick={pullRequest}><GitPullRequest {...ICON} />Pull request</button>
            )}
            <button type="button" className="btn btn-quiet" title="Put a request in the message field for Hermes to commit, push and open a pull request. It is not sent." onClick={() => window.dispatchEvent(new CustomEvent('hw:compose', { detail: SHIP_PROMPT }))}><MessageSquarePlus {...ICON} />Ask Hermes</button>
            <span className="min-w-0 flex-1 text-xs text-tx3">{reason}</span>
          </div>
        </div>
      ) : null}
    </>
  )
}
