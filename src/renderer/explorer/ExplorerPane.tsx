import { AppWindow, ArrowDown, ArrowLeft, ArrowRight, ArrowRightToLine, ArrowUp, ChevronRight, ClipboardPaste, Cloud, Columns2, Columns3, Copy, Folder, FolderSearch, HardDrive, House, LayoutGrid, Link2, List, ListX, LockKeyhole, PanelTop, Pin, PinOff, Plus, RotateCcw, Search, SquareTerminal, Star, X, ZoomIn } from 'lucide-react'
import { type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ATTR, baseName, compileQuery, crumbs, type FxEntry, type FxSort, isSecret, kindOf, MAX_FOUND, parentOf, samePath, sizeText, sortEntries, typeLabel, unpack } from '../../shared/explorer'
import { matches } from '../../shared/picker'
import { AskRow, ContextMenu, menuAt, type MenuAt, MenuLine, MenuRow } from '../ui/ContextMenu'
import { holdPages } from '../ui/frame'
import { bringHome, useHost } from '../ui/host'
import { Menu } from '../ui/Menu'
import { useTwoClick } from '../ui/twoClick'
import { fileTypeMeta } from '../viewport/fileIcon'
import { referenceFor } from '../viewport/projectLogic'
import { openFile, openTerminal } from '../viewport/useTabs'
import { EntryMenu, FolderMenu, SizeControls } from './EntryMenu'
import { forgetAsked } from './asked'
import { FolderArt, usePeekCard } from './FolderArt'
import { EntryIcon, TONE } from './icons'
import { PlaceMenu } from './Places'
import { Thumb } from './Thumb'
import { activeTab, addTab, closeTab, copyFiles, createHere, type FxLive, type FxPane, type FxTab, type FxView, type FxWindow, go, liveOf, load, moveFolderTab, openExplorer, openOutside, openSearch, openWorkspace, pasteFiles, patchLive, patchTab, patchWindow, pick, placeName, renameFile, reopenTab, saveSearch, setQuery, setSizes, showTab, SIZES, step, stepSizes, tearTab, TILE, toast, togglePanes, togglePin, transfer, trashFiles, undoLast, up, useExplorer, visible } from './useExplorer'

const ICON = { size: 15, strokeWidth: 1.5 } as const
const dim = (e: FxEntry) => (e.attr & (ATTR.hidden | ATTR.system) ? 'opacity-55' : '')

const today = new Date().toDateString()
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }), day = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
export const when = (ms: number) => { const d = new Date(ms); return d.toDateString() === today ? `Today ${clock.format(d)}` : `${day.format(d)} ${clock.format(d)}` }

// ---- only what is on screen is drawn ----

/** A scrolling box and the part of it in view. The element is held as state, so a list that is drawn later (after Home) or
 *  drawn anew (by another view) is watched as well. */
function useBox() {
  const box = useRef<HTMLDivElement | null>(null)
  const [el, setEl] = useState<HTMLDivElement | null>(null)
  const ref = useCallback((node: HTMLDivElement | null) => { box.current = node; setEl(node) }, [])
  const host = useHost()
  const [view, setView] = useState({ top: 0, h: 800, w: 800 })
  useLayoutEffect(() => {
    if (!el) return
    const read = () => setView(v => (v.top === el.scrollTop && v.h === el.clientHeight && v.w === el.clientWidth ? v : { top: el.scrollTop, h: el.clientHeight, w: el.clientWidth }))
    read()
    el.addEventListener('scroll', read, { passive: true })
    const watch = new host.ResizeObserver(read)
    watch.observe(el)
    return () => { el.removeEventListener('scroll', read); watch.disconnect() }
  }, [el, host])
  return { box, ref, view }
}
const inView = (view: { top: number; h: number }, count: number, row: number) => ({ from: Math.max(0, Math.min(count, Math.floor(view.top / row) - 8)), to: Math.min(count, Math.ceil((view.top + view.h) / row) + 8) })

// ---- dragging: Windows' own drag, so a file lands in a folder here, in the message field or in any other program ----

const holdsFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files')
/** Ctrl copies, Shift moves; without a key a file moves within its drive and is copied to another, as in Windows. */
export function dropKind(e: Pick<DragEvent, 'ctrlKey' | 'shiftKey'>, from: string, dir: string): 'copy' | 'move' {
  return e.ctrlKey ? 'copy' : e.shiftKey || from[0]?.toLowerCase() === dir[0]?.toLowerCase() ? 'move' : 'copy'
}
export function useDrop(dir: string) {
  const [over, setOver] = useState(false)
  return {
    over,
    drop: !dir ? {} : {
      onDragOver: (e: DragEvent) => { if (!holdsFiles(e)) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; setOver(true) },
      onDragLeave: () => setOver(false),
      onDrop: (e: DragEvent) => {
        if (!holdsFiles(e)) return
        e.preventDefault(); e.stopPropagation(); setOver(false)
        const paths = [...e.dataTransfer.files].map(f => window.shell.pathForFile(f)).filter(Boolean)
        if (paths.length) void transfer(dropKind(e, paths[0], dir), paths, dir)
      }
    }
  }
}

interface RowProps { tab: FxTab; e: FxEntry; sel: boolean; cur: boolean; renaming: boolean; onPress(e: MouseEvent, entry: FxEntry): void; onOpen(entry: FxEntry, side: boolean): void; onMenu(e: MouseEvent, entry: FxEntry): void; onDrag(entry: FxEntry): void }

function NameField({ tab, e }: { tab: FxTab; e: FxEntry }) {
  const box = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => { const el = box.current; if (!el) return; el.focus(); const dot = e.dir ? -1 : e.name.lastIndexOf('.'); el.setSelectionRange(0, dot > 0 ? dot : e.name.length) }, [e.path, e.dir, e.name]) // not the entry itself: a listing read again would select what the user is typing
  const end = (save: boolean) => { if (done.current) return; done.current = true; if (save) void renameFile(tab.id, e.path, box.current?.value.trim() ?? ''); else patchLive(tab.id, { rename: null }) }
  return (
    <input ref={box} defaultValue={e.name} aria-label={`New name for ${e.name}`} spellCheck={false} className="h-6 min-w-0 flex-1 rounded-sm bg-well px-1.5 text-sm text-tx outline-none ring-1 ring-ac"
      onClick={ev => ev.stopPropagation()} onDoubleClick={ev => ev.stopPropagation()} onMouseDown={ev => ev.stopPropagation()} onBlur={() => end(true)}
      onKeyDown={ev => { ev.stopPropagation(); if (ev.key === 'Enter') end(true); else if (ev.key === 'Escape') end(false) }} />
  )
}
const useRow = ({ tab, e, sel, onPress, onOpen, onMenu, onDrag }: RowProps) => {
  const { over, drop } = useDrop(e.dir ? e.path : '')
  const { hover, card } = usePeekCard(e)
  return {
    over, card,
    props: {
      ...hover, role: 'option', 'aria-selected': sel, 'data-fx-path': e.path, id: `fx-${tab.id}-${e.path}`, draggable: true, ...drop,
      onMouseDown: (ev: MouseEvent) => { if (ev.button === 1) ev.preventDefault() },
      onClick: (ev: MouseEvent) => onPress(ev, e), onDoubleClick: () => onOpen(e, false), onContextMenu: (ev: MouseEvent) => onMenu(ev, e),
      onAuxClick: (ev: MouseEvent) => { if (ev.button === 1) onOpen(e, true) },
      onDragStart: (ev: DragEvent) => { ev.preventDefault(); onDrag(e) }
    } as const
  }
}
const mark = (sel: boolean, cur: boolean, over: boolean) => (over ? 'bg-ac/25 shadow-[inset_0_0_0_1px_var(--ac)]' : sel ? 'is-sel' : cur ? 'shadow-[inset_0_0_0_1px_var(--ln2)]' : 'hover:bg-sf3')

function DetailRow(p: RowProps & { width: number; height: number; under: string; text: number; icon: number }) {
  const { e, sel, cur, renaming, width, height, under, text, icon } = p
  const { over, card, props } = useRow(p)
  const where = under && e.path.length > under.length + e.name.length + 2 ? e.path.slice(under.length + (under.endsWith('\\') ? 0 : 1), -e.name.length - 1) : ''
  return (
    <div {...props} style={{ height, fontSize: text }} className={`flex cursor-default select-none items-center gap-2 rounded px-2 text-tx ${mark(sel, cur, over)} ${dim(e)}`}>
      {icon >= 24 && !e.dir ? <span className="flex shrink-0 items-center justify-center overflow-hidden rounded-sm" style={{ width: icon, height: icon }}><Thumb e={e} px={96} icon={icon} /></span> : <EntryIcon e={e} size={icon} />}
      {card}
      {renaming ? <NameField tab={p.tab} e={e} /> : <span className="flex min-w-0 flex-1 items-baseline gap-2"><span className="truncate" title={e.name.length > 40 ? e.name : undefined}>{e.name}</span>{where ? <span className="min-w-0 flex-1 truncate text-xs text-tx3">{where}</span> : null}</span>}
      {e.attr & ATTR.cloud ? <Cloud size={12} strokeWidth={1.5} className="shrink-0 text-tx3" aria-label="Only in the cloud" /> : null}
      {e.attr & ATTR.link ? <Link2 size={12} strokeWidth={1.5} className="shrink-0 text-tx3" aria-label="Link" /> : null}
      {width > 430 ? <span className="num w-[150px] shrink-0 truncate text-xs text-tx2">{when(e.mtime)}</span> : null}
      {width > 600 ? <span className="w-[120px] shrink-0 truncate text-xs text-tx3">{typeLabel(e)}</span> : null}
      <span className="num w-[68px] shrink-0 text-right text-xs text-tx2">{e.dir ? '' : sizeText(e.size)}</span>
    </div>
  )
}
/** A picture names itself. Everything else says in a corner what it is: a long name is cut before its ending. */
const badged = (e: FxEntry) => !e.dir && e.ext && e.ext.length <= 6 && !['image', 'app'].includes(kindOf(e))
function Tile(p: RowProps & { size: number; text: number }) {
  const { e, sel, cur, renaming, size, text } = p
  const { over, card, props } = useRow(p)
  const w = size - 12, h = Math.round(size * 0.74)
  return (
    <div {...props} style={{ width: size }} className={`flex shrink-0 cursor-default select-none flex-col gap-1.5 rounded p-1.5 ${mark(sel, cur, over)} ${dim(e)}`}>
      <div className={`relative flex items-center justify-center overflow-hidden rounded-sm ${e.dir ? '' : 'bg-sunk'}`} style={{ height: h }}>
        {e.dir ? <FolderArt e={e} w={w} h={h} /> : <Thumb e={e} px={size > 180 ? 512 : 256} icon={Math.round(h * 0.56)} w={w} h={h} />}
        {badged(e) && size >= 112 ? <span aria-hidden="true" className={`absolute bottom-1 left-1 rounded-sm bg-bg/90 px-1 font-mono text-xs leading-4 flex items-center gap-1 ${TONE[fileTypeMeta(e.path).tone]}`}>{isSecret(e.path) ? <LockKeyhole size={11} strokeWidth={1.8} /> : null}{e.ext.toUpperCase()}</span> : null}
        {e.attr & ATTR.cloud ? <span className="absolute bottom-1 right-1 rounded-sm bg-bg/90 p-0.5 text-tx2"><Cloud size={13} strokeWidth={1.5} aria-label="Only in the cloud" /></span> : null}
      </div>
      {card}
      {renaming ? <NameField tab={p.tab} e={e} /> : <span className="line-clamp-2 shrink-0 text-center text-tx [overflow-wrap:anywhere]" style={{ fontSize: text, lineHeight: `${Math.round(text * 1.4)}px`, height: Math.round(text * 1.4) * 2 }} title={e.dir ? undefined : e.name}>{e.ext ? <>{e.name.slice(0, -e.ext.length - 1)}<wbr />.{e.name.slice(-e.ext.length)}</> : e.name}</span>}
    </div>
  )
}

/** One folder of the columns view that is not the last: it only leads on. */
function Column({ path, next, hidden, onGo }: { path: string; next: string; hidden: boolean; onGo(path: string, select?: string): void }) {
  const [rows, setRows] = useState<FxEntry[]>([])
  const { box, ref, view } = useBox()
  const { text, icon } = useExplorer(s => s.sizes), rowH = Math.max(28, icon + 8, Math.round(text * 1.5) + 8)
  const { from, to } = inView(view, rows.length, rowH)
  useEffect(() => { let on = true; void window.fx!.list(path).then(p => { if (on) setRows(sortEntries(unpack(path, p), 'name', false).filter(e => hidden || !(e.attr & (ATTR.hidden | ATTR.system)))) }, () => { if (on) setRows([]) }); return () => { on = false } }, [path, hidden])
  useEffect(() => { const at = rows.findIndex(e => samePath(e.path, next)); const el = box.current; if (el && at >= 0 && (at * rowH < el.scrollTop || at * rowH > el.scrollTop + el.clientHeight - rowH)) el.scrollTop = at * rowH - el.clientHeight / 2 }, [box, rows, next, rowH])
  return (
    <div ref={ref} className="h-full w-[210px] shrink-0 overflow-y-auto border-r border-ln-soft p-1" aria-label={baseName(path)}>
      <div style={{ height: rows.length * rowH, paddingTop: from * rowH }}>
        {rows.slice(from, to).map(e => (
          <button key={e.path} type="button" tabIndex={-1} style={{ height: rowH, fontSize: text }} className={`flex w-full items-center gap-2 rounded px-2 text-left text-tx ${samePath(e.path, next) ? 'bg-sf3' : 'hover:bg-sf3'} ${dim(e)}`} onClick={() => (e.dir ? onGo(e.path) : onGo(path, e.path))}>
            <EntryIcon e={e} size={icon - 1} /><span className="min-w-0 flex-1 truncate">{e.name}</span>{e.dir ? <ChevronRight size={12} className="shrink-0 text-tx3" /> : null}
          </button>
        ))}
      </div>
    </div>
  )
}

// ---- Home: drives, folders, workspaces ----

function Home({ w, tab }: { w: FxWindow; tab: FxTab }) {
  const places = useExplorer(s => s.places), workspaces = useExplorer(s => s.workspaces), smart = useExplorer(s => s.smart), pins = useExplorer(s => s.pins)
  const card = 'flex items-center gap-3 rounded bg-sf p-3 text-left shadow-card hover:bg-sf3'
  const [menu, setMenu] = useState<{ at: MenuAt; path: string } | null>(null)
  const folders = [...(places?.home.map(h => h.path) ?? []), ...pins.filter(p => !places?.home.some(h => samePath(h.path, p)) && !places?.drives.some(d => samePath(d.root, p)))]
  const group = (title: string, rows: ReactNode) => <section><h3 className="mb-2 text-xs font-medium text-tx3">{title}</h3><div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))' }}>{rows}</div></section>
  return (
    <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4" data-fx-home>
      {places ? group('Drives', places.drives.map(d => {
        const used = d.total ? 1 - d.free / d.total : 0
        return (
          <button key={d.root} type="button" className={card} onClick={() => go(tab.id, d.root)} onContextMenu={e => setMenu({ at: menuAt(e), path: d.root })}>
            <HardDrive size={20} strokeWidth={1.5} className="shrink-0 text-tx2" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm text-tx">{d.label} ({d.root.slice(0, 2)})</span>
              {d.total ? <><span className="my-1.5 block h-1 overflow-hidden rounded-full bg-sf4"><span className={`block h-full ${used > 0.92 ? 'bg-rk' : 'bg-ac'}`} style={{ width: `${used * 100}%` }} /></span><span className="num block text-xs text-tx3">{sizeText(d.free)} free of {sizeText(d.total)}</span></> : null}
            </span>
          </button>
        )
      })) : null}
      {group('Folders', folders.map(path => <button key={path} type="button" className={card} title={path} onClick={() => go(tab.id, path)} onContextMenu={e => setMenu({ at: menuAt(e), path })}><EntryIcon e={{ dir: true, path }} size={18} /><span className="truncate text-sm text-tx">{placeName(path)}</span></button>))}
      {workspaces.length && !w.pick ? group('Workspaces', workspaces.map(ws => <button key={ws.id} type="button" className={card} onClick={() => openWorkspace(w.id, ws.id)}><PanelTop size={18} strokeWidth={1.5} className="shrink-0 text-tx2" /><span className="truncate text-sm text-tx">{ws.name}</span></button>)) : null}
      {smart.length ? group('Saved searches', smart.map(x => <button key={x.id} type="button" className={card} title={`${x.query} in ${x.path}`} onClick={() => openSearch(tab.id, x)}><FolderSearch size={18} strokeWidth={1.5} className="shrink-0 text-tx2" /><span className="truncate text-sm text-tx">{x.name}</span></button>)) : null}
      {menu ? <PlaceMenu at={menu.at} path={menu.path} name={placeName(menu.path)} paneId={w.focus} onClose={() => setMenu(null)} /> : null}
    </div>
  )
}

// ---- the bar: where you are, and the search ----

function Crumb({ name, path, onGo, onNear }: { name: string; path: string; onGo(): void; onNear(e: MouseEvent): void }) {
  const { over, drop } = useDrop(path)
  return <button type="button" className={`max-w-[180px] shrink-0 truncate rounded-sm px-1.5 py-0.5 text-sm text-tx2 hover:bg-sf3 hover:text-tx ${over ? 'bg-ac/25' : ''}`} title={`${path}\nRight-click for the folders beside it`} onClick={onGo} onContextMenu={onNear} {...drop}>{name}</button>
}
function Bar({ tab, live, side, onSide }: { tab: FxTab; live: FxLive; side: boolean; onSide(): void }) {
  const [typing, setTyping] = useState<string | null>(null)
  const [near, setNear] = useState<{ at: MenuAt; path: string; list: FxEntry[] } | null>(null)
  const beside = (ev: MouseEvent, path: string) => {
    const at = menuAt(ev), parent = parentOf(path)
    if (parent) void window.fx!.list(parent).then(p => {
      const all = sortEntries(unpack(parent, p).filter(e => e.dir && (samePath(e.path, path) || !(e.attr & (ATTR.hidden | ATTR.system)))), 'name', false)
      const from = Math.max(0, Math.min(all.findIndex(e => samePath(e.path, path)) - 15, all.length - 40)) // forty around this one
      setNear({ at, path, list: all.slice(from, from + 40) })
    }, () => {})
  }
  const steps = crumbs(tab.path)
  const row = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { if (row.current) row.current.scrollLeft = row.current.scrollWidth }, [tab.path, typing])
  const nav = (label: string, tip: string, Icon: typeof ArrowLeft, on: boolean, act: () => void) => <button type="button" className="icon-btn !h-7 !w-7 shrink-0 disabled:opacity-35" aria-label={label} title={tip} disabled={!on} onClick={act}><Icon {...ICON} /></button>
  const view = (v: FxView, label: string, Icon: typeof List) => <button key={v} type="button" className="icon-btn !h-7 !w-7" aria-label={label} title={label} aria-pressed={tab.view === v} onClick={() => patchTab(tab.id, { view: v })}><Icon {...ICON} /></button>
  return (
    <div className="flex h-10 shrink-0 items-center gap-1 border-b border-ln-soft px-2">
      {side ? null : nav('Show the sidebar', 'Show places, pins and saved searches', ChevronRight, true, onSide)}
      {nav('Back', 'Back (Alt+Left)', ArrowLeft, live.back.length > 0, () => step(tab.id, 'back'))}
      {nav('Forward', 'Forward (Alt+Right)', ArrowRight, live.fwd.length > 0, () => step(tab.id, 'fwd'))}
      {nav('Up', 'Up one folder (Alt+Up)', ArrowUp, Boolean(tab.path), () => up(tab.id))}
      {typing !== null ? (
        <input autoFocus value={typing} aria-label="Path" spellCheck={false} data-fx-address className="h-7 min-w-0 flex-[3] rounded bg-well px-2 font-mono text-xs text-tx outline-none ring-1 ring-ac" onChange={e => setTyping(e.target.value)} onFocus={e => e.target.select()} onBlur={() => setTyping(null)}
          onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') setTyping(null); if (e.key === 'Enter') { go(tab.id, typing); setTyping(null) } }} />
      ) : (
        <div className="flex h-7 min-w-0 flex-[3] items-center rounded bg-well px-1">
        <button type="button" className="shrink-0 rounded-sm px-1.5 py-0.5 text-sm text-tx2 hover:bg-sf3 hover:text-tx" data-fx-go-home onClick={() => go(tab.id, '')}>Home</button>
        <div ref={row} data-fx-crumbs className="flex h-7 min-w-0 flex-1 cursor-text items-center overflow-x-auto [scrollbar-width:none]" title="Click the empty part to type a path (Ctrl+L)" onClick={e => { if (e.target === e.currentTarget) setTyping(tab.path) }}>
          {steps.map(s => <span key={s.path} className="flex shrink-0 items-center"><ChevronRight size={12} className="text-tx3" aria-hidden="true" /><Crumb name={s.name} path={s.path} onGo={() => go(tab.id, s.path)} onNear={ev => beside(ev, s.path)} /></span>)}
          <span className="pointer-events-none h-full min-w-7 flex-1 shrink-0" /> {/* a long path still leaves a place to click and type */}
        </div>
        </div>
      )}
      {tab.path ? (
        <label className="flex h-7 min-w-[120px] max-w-[320px] flex-[2] items-center gap-1.5 rounded bg-well px-2 focus-within:ring-1 focus-within:ring-ln2">
          <Search size={13} strokeWidth={1.6} className="shrink-0 text-tx3" />
          <input value={tab.query} data-fx-search aria-label="Search" spellCheck={false} placeholder={tab.deep ? 'Search all subfolders' : `Search ${baseName(tab.path)}`} className="min-w-0 flex-1 bg-transparent text-sm text-tx outline-none placeholder:text-n1"
            title="Words, *.pdf, type:image, size:>10mb, modified:7d, older:6mo, -word. Enter searches all subfolders (Ctrl+F)" onChange={e => setQuery(tab.id, e.target.value)}
            onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter' && !tab.deep && tab.query.trim()) setQuery(tab.id, tab.query, true); if (e.key === 'Escape') { if (tab.query || tab.deep) setQuery(tab.id, '', false); else e.currentTarget.blur() } }} />
          <button type="button" className={`shrink-0 rounded-sm px-1 text-xs ${tab.deep ? 'bg-ac/20 text-act' : 'text-tx3 hover:text-tx'}`} aria-pressed={tab.deep} title="Show everything in this folder and all folders below it, as one flat list" onClick={() => setQuery(tab.id, tab.query, !tab.deep)}>All below</button>
        </label>
      ) : <span className="flex-[2]" />}
      {tab.path ? <span className="flex shrink-0">{view('details', 'Details', List)}{view('grid', 'Thumbnails', LayoutGrid)}{tab.deep ? null : view('columns', 'Columns', Columns3)}</span> : null}
      {near ? <ContextMenu at={near.at} label={`Folders beside ${baseName(near.path)}`} onClose={() => setNear(null)}><AskRow text={referenceFor(near.path, true)} onClose={() => setNear(null)} /><MenuLine />{near.list.map(e => <MenuRow key={e.path} icon={Folder} label={e.name} current={samePath(e.path, near.path)} onPick={() => { setNear(null); go(tab.id, e.path) }} />)}</ContextMenu> : null}
    </div>
  )
}

const HEADS: Array<[FxSort, string, string, number]> = [['mtime', 'Modified', 'w-[150px]', 430], ['type', 'Type', 'w-[120px]', 600], ['size', 'Size', 'w-[68px] justify-end', 0]]

/** One folder tab. Files let go on it go into its folder; held over it for a moment they open it, to be put into a folder further in. */
const FOLDER_TAB = 'application/x-hw-folder-tab'
let draggedTab = '' // read on every move over a strip; the drag itself only tells its type until it is let go
/** The drag ends here: a tab that goes to another window is drawn anew there, and its own `dragend` never comes. */
const dropFolderTab = (paneId: string, over?: string, after?: boolean) => { const id = draggedTab; draggedTab = ''; holdPages(false); moveFolderTab(id, paneId, over, after) }
const isFolderTab = (e: DragEvent) => Boolean(draggedTab) && e.dataTransfer.types.includes(FOLDER_TAB)
function FolderTab({ w, pane, t, on, focused, onMenu }: { w: FxWindow; pane: FxPane; t: FxTab; on: boolean; focused: boolean; onMenu(e: MouseEvent): void }) {
  const { over, drop } = useDrop(t.path)
  useEffect(() => { if (!over || on) return; const timer = setTimeout(() => showTab(pane.id, t.id), 700); return () => clearTimeout(timer) }, [over, on, pane.id, t.id])
  const name = t.path ? placeName(t.path) : 'Home', Icon = t.deep ? FolderSearch : t.path ? Folder : House
  const host = useHost()
  const [slot, setSlot] = useState<'before' | 'after' | null>(null)
  const half = (e: DragEvent) => { const b = e.currentTarget.getBoundingClientRect(); return e.clientX > b.x + b.width / 2 ? 'after' : 'before' }
  return (
    <div role="tab" data-fx-tab={t.id} aria-selected={on} className={`group relative flex min-w-[90px] max-w-[190px] cursor-default items-center gap-1.5 px-2.5 text-sm ${over ? 'bg-ac/25 text-tx' : on ? `bg-bg text-tx ${focused ? 'shadow-[inset_0_-2px_0_var(--ac)]' : 'shadow-[inset_0_-2px_0_var(--ln2)]'}` : 'text-tx2 hover:bg-sf3'}`} title={`${t.path || 'Home'}\nDrag to move it, or out for a window of its own`}
      onClick={() => showTab(pane.id, t.id)} onAuxClick={ev => { if (ev.button === 1) closeTab(w.id, pane.id, t.id) }} onContextMenu={onMenu} {...drop}
      draggable onDragStart={e => { draggedTab = t.id; e.dataTransfer.setData(FOLDER_TAB, t.id); e.dataTransfer.effectAllowed = 'move'; holdPages(true) }}
      onDragOver={e => { if (!isFolderTab(e)) { drop.onDragOver?.(e); return } e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'; setSlot(draggedTab === t.id ? null : half(e)) }}
      onDragLeave={() => { setSlot(null); drop.onDragLeave?.() }}
      onDrop={e => { setSlot(null); if (!isFolderTab(e)) { drop.onDrop?.(e); return } e.preventDefault(); e.stopPropagation(); dropFolderTab(pane.id, t.id, half(e) === 'after') }}
      onDragEnd={e => {
        draggedTab = ''; holdPages(false)
        if (e.dataTransfer.dropEffect !== 'none') return // it landed on a strip
        const { clientX: x, clientY: y } = e
        if (x < 0 || y < 0 || x > host.innerWidth || y > host.innerHeight) tearTab(t.id, 'outside')
        else { const b = e.currentTarget.closest('[data-fx-window]')?.getBoundingClientRect(); if (b && (x < b.x || y < b.y || x > b.right || y > b.bottom)) tearTab(t.id, { x, y }) }
      }}>
      {slot ? <span aria-hidden="true" className={`pointer-events-none absolute inset-y-1 w-0.5 rounded-full bg-ac ${slot === 'before' ? '-left-px' : '-right-px'}`} /> : null}
      <Icon size={13} strokeWidth={1.5} className="shrink-0 text-tx3" />
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <button type="button" className="shrink-0 rounded-sm text-tx3 opacity-0 hover:text-tx focus-visible:opacity-100 group-hover:opacity-100" aria-label={`Close ${name}`} onClick={ev => { ev.stopPropagation(); closeTab(w.id, pane.id, t.id) }}><X size={12} /></button>
    </div>
  )
}

/** Right click on a folder tab. */
function TabMenu({ w, pane, t, at, onClose }: { w: FxWindow; pane: FxPane; t: FxTab; at: MenuAt; onClose(): void }) {
  const pinned = useExplorer(s => s.pins.some(p => samePath(p, t.path)))
  const act = (fn: () => void) => () => { onClose(); fn() }
  const i = pane.tabs.findIndex(x => x.id === t.id), others = pane.tabs.filter(x => x.id !== t.id), right = pane.tabs.slice(i + 1), beside = w.panes.find(p => p.id !== pane.id)
  const shut = (list: FxTab[]) => act(() => { showTab(pane.id, t.id); for (const x of list) closeTab(w.id, pane.id, x.id) })
  return (
    <ContextMenu at={at} label={`Tab ${t.path ? placeName(t.path) : 'Home'}`} onClose={onClose}>
      {t.path ? <><AskRow text={referenceFor(t.path, true)} onClose={onClose} /><MenuLine /></> : null}
      <MenuRow icon={PanelTop} label="Duplicate tab" onPick={act(() => addTab(pane.id, t.path))} />
      {w.pick ? null : pane.tabs.length > 1 || beside ? <MenuRow icon={AppWindow} label="Move to new window" onPick={act(() => tearTab(t.id, { x: at.x + 120, y: at.y + 90 }))} /> : <MenuRow icon={AppWindow} label="Open in new window" onPick={act(() => void openExplorer(t.path))} />}
      <MenuRow icon={Columns2} label="Open in the other pane" onPick={act(() => {
        if (beside) { addTab(beside.id, t.path); return }
        togglePanes(w.id)
        const made = useExplorer.getState().windows.find(x => x.id === w.id)?.panes.find(p => p.id !== pane.id)
        if (made) go(made.active, t.path, undefined, 'keep') // it opens on the folder in front
      })} />
      <MenuRow icon={RotateCcw} label="Reopen tab" hint="Ctrl+Shift+T" onPick={act(() => reopenTab(pane.id))} />
      {t.path ? (
        <>
          <MenuLine />
          <MenuRow icon={ClipboardPaste} label="Paste into folder" onPick={act(() => void pasteFiles(t.path))} />
          <MenuRow icon={pinned ? PinOff : Pin} label={pinned ? 'Unpin' : 'Pin to sidebar'} onPick={act(() => togglePin(t.path))} />
          <MenuRow icon={Copy} label="Copy path" onPick={act(() => void window.shell.copy(t.path))} />
          <MenuRow icon={SquareTerminal} label="Terminal here" onPick={act(() => { void openTerminal(t.path); bringHome() })} />
        </>
      ) : null}
      <MenuLine />
      <MenuRow icon={X} label="Close tab" hint="Ctrl+W" onPick={act(() => closeTab(w.id, pane.id, t.id))} />
      {others.length ? <MenuRow icon={ListX} label="Close other tabs" onPick={shut(others)} /> : null}
      {right.length ? <MenuRow icon={ArrowRightToLine} label="Close tabs to the right" onPick={shut(right)} /> : null}
    </ContextMenu>
  )
}

/** `onChoose`: in a file picker (`w.pick`) a file is chosen, not opened. */
export function ExplorerPane({ w, pane, only, onChoose }: { w: FxWindow; pane: FxPane; only: boolean; onChoose?(e?: FxEntry): void }) {
  const tab = activeTab(pane)
  const live = useExplorer(s => s.live[tab.id]) ?? liveOf(tab.id)
  const rows = useMemo(() => visible(live, tab, w.hidden).filter(e => e.dir || !w.pick || (!e.name.endsWith('.hwdownload') && (!w.only || matches(e.name, w.only)))), [live.entries, tab.query, tab.deep, tab.by, tab.desc, w.hidden, w.only]) // eslint-disable-line react-hooks/exhaustive-deps -- a selection must not sort twenty thousand rows again
  const { box, ref, view } = useBox()
  const width = view.w
  const [menu, setMenu] = useState<{ at: MenuAt; e: FxEntry | null; picked: FxEntry[] } | null>(null) // `picked`: what it was opened on. Hermes or a late rename may change the selection under it.
  const [tabMenu, setTabMenu] = useState<{ at: MenuAt; id: string } | null>(null)
  useEffect(() => setMenu(null), [tab.id, tab.path])
  const two = useTwoClick()
  const typed = useRef({ text: '', at: 0 })
  const focused = w.focus === pane.id
  const grid = tab.view === 'grid', columns = tab.view === 'columns' && !tab.deep
  const { text, icon } = useExplorer(s => s.sizes)
  const rowH = Math.max(w.compact || columns ? 28 : 36, icon + 8, Math.round(text * 1.5) + 8), tileH = Math.round(w.tile * 0.74) + 18 + Math.round(text * 1.4) * 2
  const per = grid ? Math.max(1, Math.floor((width - 12) / (w.tile + 6))) : 1
  const size = grid ? tileH : rowH
  const spare = per > 1 ? 6 + Math.max(0, Math.floor((width - 12 - per * w.tile - (per - 1) * 6) / (per - 1))) : 6
  const gap = per > 3 ? spare : Math.min(28, spare) // the room left at the end of a row goes between its tiles
  const { from, to } = inView(view, Math.ceil(rows.length / per), size)
  const { over, drop } = useDrop(tab.path)
  // Ctrl and the wheel, as in Windows: the thumbnails in their view, the text and icons elsewhere. By hand, because React listens passively and the page would zoom too.
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null)
  const hold = useCallback((el: HTMLDivElement | null) => { ref(el); setListEl(el) }, [ref])
  useEffect(() => {
    if (!listEl) return
    const onWheel = (ev: WheelEvent) => { if (!ev.ctrlKey || !ev.deltaY) return; ev.preventDefault(); ev.stopPropagation(); const by = ev.deltaY < 0 ? 1 : -1; if (grid) patchWindow(w.id, { tile: Math.max(TILE.min, Math.min(TILE.max, w.tile + by * 16)) }); else stepSizes(by) }
    listEl.addEventListener('wheel', onWheel, { passive: false })
    return () => listEl.removeEventListener('wheel', onWheel)
  }, [listEl, grid, w.id, w.tile])
  let bad = ''
  try { compileQuery(tab.query) } catch (e) { bad = (e as Error).message }

  const reveal = (at: number) => { const el = box.current, y = Math.floor(at / per) * size; if (el && at >= 0) { if (y < el.scrollTop) el.scrollTop = y; else if (y + size > el.scrollTop + el.clientHeight) el.scrollTop = y + size - el.clientHeight + 8 } }
  // A folder opened, a file made or a file found: its row comes into sight. Another folder starts at its top.
  useEffect(() => { const at = live.cur ? rows.findIndex(e => e.path === live.cur) : -1; if (at >= 0) reveal(at); else if (box.current) box.current.scrollTop = 0 }, [live.path, live.rename, live.seek]) // eslint-disable-line react-hooks/exhaustive-deps

  const one = Boolean(w.pick && !w.pick.multi) // a picker asked for one item
  const open = (e: FxEntry, side: boolean) => {
    if (e.dir) { if (side) addTab(pane.id, e.path, false); else go(tab.id, e.path); return }
    if (w.pick) { onChoose?.(e); return }
    if (side) openOutside(e.path); else { openFile(e.path); bringHome() }
  }
  const press = (ev: MouseEvent, e: FxEntry) => {
    box.current?.focus({ preventScroll: true })
    pick(tab.id, e.path, one ? 'one' : ev.shiftKey ? 'range' : ev.ctrlKey ? 'toggle' : 'one', rows)
    if (columns && e.dir && !ev.shiftKey && !ev.ctrlKey) go(tab.id, e.path)
  }
  const openMenu = (ev: MouseEvent, e: FxEntry | null) => { const at = menuAt(ev); if (e && !live.sel.has(e.path)) pick(tab.id, e.path, 'one', rows); if (!e) patchLive(tab.id, { sel: new Set() }); setMenu({ at, e, picked: e ? chosen() : [] }) }
  // Read when it is used: the keys act on what is selected and shown then.
  const chosen = () => { const { sel } = liveOf(tab.id); return rows.filter(e => sel.has(e.path)) }
  const paths = () => chosen().map(e => e.path)

  const onKey = (ev: KeyboardEvent) => {
    const at = rows.findIndex(e => e.path === live.cur), key = ev.key, ctrl = ev.ctrlKey || ev.metaKey
    const move = (to: number) => { const e = rows[Math.max(0, Math.min(rows.length - 1, to))]; if (e) { pick(tab.id, e.path, ev.shiftKey && !one ? 'range' : 'one', rows); reveal(rows.indexOf(e)) } }
    const page = Math.max(1, Math.floor((box.current?.clientHeight ?? 400) / size) - 1) * per
    const acts: Record<string, () => void> = ctrl ? {
      a: () => { if (!one) patchLive(tab.id, { sel: new Set(rows.map(e => e.path)) }) }, c: () => void copyFiles(paths(), false), x: () => void copyFiles(paths(), true), v: () => void pasteFiles(tab.path), z: () => void undoLast(),
      t: () => (ev.shiftKey ? reopenTab(pane.id) : addTab(pane.id, tab.path)), w: () => closeTab(w.id, pane.id, tab.id), n: () => (ev.shiftKey ? void createHere(tab.id, 'folder') : void openExplorer(tab.path)), r: () => { forgetAsked(); void load(tab.id, true) },
      '=': () => stepSizes(1), '+': () => stepSizes(1), '-': () => stepSizes(-1), 0: () => setSizes({ text: SIZES.text.usual, icon: SIZES.icon.usual }),
      f: () => focusIn('[data-fx-search]'), l: () => (box.current?.closest('[data-fx-pane]')?.querySelector<HTMLElement>('[data-fx-crumbs]')?.click())
    } : ev.altKey ? { ArrowLeft: () => step(tab.id, 'back'), ArrowRight: () => step(tab.id, 'fwd'), ArrowUp: () => up(tab.id) } : {
      ArrowDown: () => move(at < 0 ? 0 : at + per), ArrowUp: () => move(at < 0 ? 0 : at - per), PageDown: () => move(at + page), PageUp: () => move(at - page), Home: () => move(0), End: () => move(rows.length - 1),
      ...(grid ? { ArrowRight: () => move(at + 1), ArrowLeft: () => move(at - 1) } : columns ? { ArrowRight: () => { if (rows[at]?.dir) go(tab.id, rows[at].path) }, ArrowLeft: () => up(tab.id) } : {}),
      Enter: () => { if (w.pick && chosen().some(e => !e.dir)) { if (!ev.repeat) onChoose?.() } else for (const e of chosen().slice(0, 10)) open(e, false) }, Backspace: () => step(tab.id, 'back'), F2: () => { if (live.cur) patchLive(tab.id, { rename: live.cur }) }, F5: () => { forgetAsked(); void load(tab.id, true) },
      Delete: () => { const all = paths(); if (all.length && !ev.repeat && two.confirm(all.join('|'))) void trashFiles(all) }, ' ': () => patchWindow(w.id, { preview: !w.preview })
    }
    const act = acts[ctrl ? key.toLowerCase() : key]
    if (act) { ev.preventDefault(); ev.stopPropagation(); act(); return }
    if (key.length === 1 && !ctrl && !ev.altKey) { // typing a name goes to it
      ev.stopPropagation()
      const now = Date.now()
      typed.current = { text: now - typed.current.at < 800 ? typed.current.text + key.toLowerCase() : key.toLowerCase(), at: now }
      const { text } = typed.current, start = text.length > 1 ? Math.max(0, at) : at + 1
      const hit = [...rows.slice(start), ...rows.slice(0, start)].find(e => e.name.toLowerCase().startsWith(text))
      if (hit) { pick(tab.id, hit.path, 'one', rows); reveal(rows.indexOf(hit)) }
    }
  }
  const focusIn = (what: string) => box.current?.closest('[data-fx-pane]')?.querySelector<HTMLElement>(what)?.focus()

  const picked = rows.filter(e => live.sel.has(e.path))
  const sum = picked.reduce((a, e) => a + e.size, 0)
  const shared = (e: FxEntry): Omit<RowProps, 'e'> => ({ tab, sel: live.sel.has(e.path), cur: live.cur === e.path, renaming: live.rename === e.path, onPress: press, onOpen: open, onMenu: openMenu, onDrag: x => { const all = paths(); window.fx!.drag(all.includes(x.path) ? all : [x.path]) } })
  const list = (
    <div ref={hold} tabIndex={0} role="listbox" aria-multiselectable="true" aria-label={tab.path ? `Files in ${baseName(tab.path)}` : 'Files'} aria-activedescendant={live.cur ? `fx-${tab.id}-${live.cur}` : undefined} data-fx-list
      className={`relative min-h-0 min-w-0 flex-1 overflow-y-auto px-1.5 py-1 outline-none ${over ? 'bg-ac/10' : ''}`} onKeyDown={onKey} onContextMenu={e => openMenu(e, null)} {...drop}
      onClick={e => { if (e.target === e.currentTarget || (e.target as HTMLElement).dataset.fxSpace) patchLive(tab.id, { sel: new Set(), cur: null }) }}>
      <div data-fx-space="1" style={{ height: Math.ceil(rows.length / per) * size, paddingTop: from * size }}>
        {grid
          ? Array.from({ length: Math.max(0, to - from) }, (_, i) => <div key={from + i} data-fx-space="1" className="flex" style={{ height: tileH, columnGap: gap }}>{rows.slice((from + i) * per, (from + i + 1) * per).map(e => <Tile key={e.path} e={e} size={w.tile} text={text} {...shared(e)} />)}</div>)
          : rows.slice(from, to).map(e => <DetailRow key={e.path} e={e} width={columns ? 0 : width} height={rowH} under={tab.deep ? tab.path : ''} text={text} icon={icon} {...shared(e)} />)}
      </div>
      {!rows.length && !live.busy ? (
        <div className="absolute inset-x-0 top-14 px-6 text-center text-sm text-tx3">
          {live.error ? <p className="text-rk">{live.error}</p> : bad ? <p>{bad}</p> : tab.query ? <><p>Nothing here matches "{tab.query}".</p>{tab.deep ? null : <button type="button" className="btn mt-3" onClick={() => setQuery(tab.id, tab.query, true)}>Search all subfolders</button>}</> : <p>This folder is empty.</p>}
        </div>
      ) : null}
    </div>
  )

  const menuTab = tabMenu && pane.tabs.find(t => t.id === tabMenu.id)
  return (
    <section data-fx-pane className={`flex min-w-0 flex-1 flex-col ${only ? '' : focused ? 'bg-bg' : 'bg-bg2'}`} onMouseDownCapture={() => { if (!focused) patchWindow(w.id, { focus: pane.id }) }} onFocusCapture={() => { if (!focused) patchWindow(w.id, { focus: pane.id }) }}>
      <div className="flex h-8 shrink-0 items-stretch overflow-x-auto border-b border-ln-soft bg-sb" role="tablist" aria-label="Folders"
        onDragOver={ev => { if (isFolderTab(ev)) { ev.preventDefault(); ev.dataTransfer.dropEffect = 'move' } }} onDrop={ev => { if (isFolderTab(ev)) { ev.preventDefault(); dropFolderTab(pane.id) } }}>
        {pane.tabs.map(t => <FolderTab key={t.id} w={w} pane={pane} t={t} on={t.id === tab.id} focused={focused} onMenu={ev => { ev.preventDefault(); ev.stopPropagation(); setTabMenu({ at: menuAt(ev), id: t.id }) }} />)}
        <button type="button" className="icon-btn my-auto ml-1 !h-6 !w-6 shrink-0" aria-label="New folder tab" title="New tab (Ctrl+T)" onClick={() => addTab(pane.id, tab.path)}><Plus size={13} strokeWidth={1.6} /></button>
      </div>
      <Bar tab={tab} live={live} side={w.side} onSide={() => patchWindow(w.id, { side: true })} />
      {!tab.path ? <Home w={w} tab={tab} /> : (
        <>
          {!grid && !columns ? (
            <div className="flex h-7 shrink-0 items-center gap-2 border-b border-ln-soft px-3.5 text-xs text-tx3">
              {([['name', 'Name', 'min-w-0 flex-1', 0], ...HEADS] as typeof HEADS).filter(([, , , min]) => width > min).map(([by, label, cls]) => (
                <button key={by} type="button" className={`flex shrink-0 items-center gap-1 hover:text-tx ${cls} ${tab.by === by ? 'text-tx2' : ''}`} aria-label={`Sort by ${label.toLowerCase()}`} onClick={() => patchTab(tab.id, tab.by === by ? { desc: !tab.desc } : { by, desc: by === 'mtime' || by === 'size' })}>
                  {label}{tab.by === by ? tab.desc ? <ArrowDown size={11} /> : <ArrowUp size={11} /> : null}
                </button>
              ))}
            </div>
          ) : null}
          {columns ? <ColumnsRow tab={tab} hidden={w.hidden}>{list}</ColumnsRow> : list}
        </>
      )}
      <footer className="flex h-7 shrink-0 items-center gap-3 border-t border-ln-soft px-3 text-xs text-tx3">
        <span className="num shrink-0">{tab.path ? `${rows.length.toLocaleString()} ${rows.length === 1 ? 'item' : 'items'}` : ''}</span>
        {picked.length ? <span className="num shrink-0 text-tx2">{picked.length} selected{sum ? `, ${sizeText(sum)}` : ''}</span> : null}
        {picked.length && !menu && two.armed === picked.map(x => x.path).join('|') ? <span className="shrink-0 text-rk" role="status">Press Delete again to recycle</span> : null}
        {live.found ? <span className="num min-w-0 truncate">{live.busy ? `Searching, ${live.found.scanned.toLocaleString()} looked at` : [`${live.found.scanned.toLocaleString()} looked at`, live.found.capped ? `stopped at ${MAX_FOUND.toLocaleString()}` : '', live.found.skipped ? `${live.found.skipped} code folders (node_modules, .git) left out` : '', live.found.denied ? `${live.found.denied} locked folders` : ''].filter(Boolean).join(', ')}</span> : null}
        <span className="flex-1" />
        {tab.deep && tab.query.trim() && !bad ? <button type="button" className="flex shrink-0 items-center gap-1 hover:text-tx" title="Keep this search in the sidebar. It runs again each time you open it." onClick={() => { saveSearch(tab, tab.query); toast('Search saved to the sidebar') }}><Star size={12} strokeWidth={1.5} />Save search</button> : null}
        {grid ? <input type="range" min={TILE.min} max={TILE.max} step={16} value={w.tile} aria-label="Thumbnail size" title="Thumbnail size" className="w-24 accent-[var(--ac)]" onChange={ev => patchWindow(w.id, { tile: Number(ev.target.value) })} /> : null}
        <Menu bare up width={236} title="Text and icon size" tip="Text and icon size (Ctrl+wheel over the list)" icon={<ZoomIn size={13} strokeWidth={1.5} />}>{() => <SizeControls />}</Menu>
      </footer>

      {menu ? (menu.e
        ? <EntryMenu at={menu.at} w={w} pane={pane} tab={tab} e={menu.e} held={menu.picked} onOpenPick={() => onChoose?.(menu.e!)} onClose={() => setMenu(null)} />
        : <FolderMenu at={menu.at} w={w} tab={tab} all={() => rows.map(x => x.path)} onClose={() => setMenu(null)} />) : null}
      {tabMenu && menuTab ? <TabMenu w={w} pane={pane} t={menuTab} at={tabMenu.at} onClose={() => setTabMenu(null)} /> : null}
    </section>
  )
}

/** The columns view: every folder on the way, and the open one last with all its own rows. */
function ColumnsRow({ tab, hidden, children }: { tab: FxTab; hidden: boolean; children: ReactNode }) {
  const steps = crumbs(tab.path), row = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { if (row.current) row.current.scrollLeft = row.current.scrollWidth }, [tab.path])
  return (
    <div ref={row} className="flex min-h-0 flex-1 overflow-x-auto">
      {steps.slice(0, -1).map((s, i) => <Column key={s.path} path={s.path} next={steps[i + 1].path} hidden={hidden} onGo={(path, select) => go(tab.id, path, select)} />)}
      <div className="flex h-full min-w-[240px] flex-1">{children}</div>
    </div>
  )
}
